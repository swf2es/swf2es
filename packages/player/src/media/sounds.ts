// The sounds the player plays: the timeline's own, which no script sees
// (StartSound, a clip's stream, a button's), and the channels a script's
// Sound opens, all held to Flash's 32 at once, mixed under the mixer's
// transform, and finished with the frame. playerglobal's Sound and
// SoundMixer are their AS3 side; AVM1's Sound starts its sounds as the
// timeline does, through a SoundHost of its own.
import type { SoundInfo, StartSound } from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import type { DisplayObject, MovieClip } from "../display/display.js";
import type { Library, SoundCharacter, SoundStream, TimelineSounds } from "../display/timeline.js";
import { dispatchEvent } from "../scripting/events.js";
import type { Scripting } from "../scripting.js";
import {
  type AudioHost,
  type DecodedSound,
  type PlayingSound,
  type PlayShape,
  type SoundMix,
  streamSound,
} from "./audio.js";
import type { DynamicChannel } from "./dynamic-sound.js";
import type { Mp3Frames } from "./mp3.js";

type AsObject = avm2.AsObject;

/** What the timeline's sounds play by: an AS3 movie's Scripting, or AVM1's movie. */
export interface SoundHost {
  readonly audio: AudioHost | null;
  /** The player's clock, in ms. */
  readonly now: number;
  /** The SWF frames played: what the timeline took off this frame plays its streams no more. */
  readonly frames: number;
  /**
   * Whether the main SWF is in its first frame, where Flash has started no
   * stream yet: they start as it goes on to its second (Flash Player 32).
   */
  readonly opening: boolean;
  /** Frames a second as they play now: the stage's rate, or that of the stream that paces them (pacer). */
  readonly playRate: number;
  /** A sound decoded for the device, once; null where there is no device. */
  soundClip(character: SoundCharacter): Promise<DecodedSound> | null;
  /** A display object's own transform, where a script gave it one. */
  ownMix(o: DisplayObject): SoundMix | undefined;
  /** The transform over every sound. */
  readonly mixer: SoundMix;
  /** The channels a script opened that hold a sound, outside the timeline's. */
  scriptSounds(): number;
  updateMicrophones?(): void;
  /** The clip of the loaded AVM1 movie that `owner` is in and `character` is of; null for none. */
  movieOf?(owner: DisplayObject, character: SoundCharacter): DisplayObject | null;
}

export interface SoundState {
  character: SoundCharacter | null;
  bytes: Uint8Array | null;
  url: string | null;
  loaded: number;
  total: number;
  length: number;
  used: boolean;
  generation: number;
  abort: AbortController | null;
  clip: Promise<DecodedSound> | null;
  /** The MP3 frames of loadCompressedDataFromByteArray's bytes, read so far. */
  frames: Mp3Frames | null;
  /** Whether `bytes` came from loadCompressedDataFromByteArray, which adds to them. */
  compressed: boolean;
  /** loadPCMFromByteArray's samples, at 44.1 kHz. */
  pcm: Float32Array[] | null;
  /** Where extract goes on from, in the sound's own samples. */
  extracted: number;
}

export interface ChannelState {
  dynamic?: DynamicChannel;
  sound: SoundState;
  started: number;
  start: number;
  loops: number;
  mix: SoundMix;
  playing: PlayingSound | null;
  stopped: boolean;
  /** Where a stopped channel's position stays. */
  stoppedAt: number;
}

export const channels = new WeakMap<Scripting, Set<AsObject>>();

/** SoundMixer's transform, applied over every channel's own. */
const mixerMixes = new WeakMap<Scripting, SoundMix>();

export const mixOf = (o: AsObject | null): SoundMix => ({
  volume: o?.$soundVolume ?? 1,
  leftToLeft: o?.$soundLeftToLeft ?? 1,
  leftToRight: o?.$soundLeftToRight ?? 0,
  rightToLeft: o?.$soundRightToLeft ?? 0,
  rightToRight: o?.$soundRightToRight ?? 1,
});

/**
 * What a channel sends to the device: its own transform and the mixer's,
 * combined as Ruffle's SoundTransform::concat computes them. Only
 * transforms that both cross channels depend on the order, which no trace
 * can show; Ruffle's is kept.
 */
export function outputMix(local: SoundMix, global: SoundMix): SoundMix {
  return {
    volume: Math.abs(local.volume * global.volume),
    leftToLeft: local.leftToLeft * global.leftToLeft + local.rightToLeft * global.leftToRight,
    leftToRight: local.leftToRight * global.leftToLeft + local.rightToRight * global.leftToRight,
    rightToLeft: local.leftToLeft * global.rightToLeft + local.rightToLeft * global.rightToRight,
    rightToRight: local.leftToRight * global.rightToLeft + local.rightToRight * global.rightToRight,
  };
}

export const mixerMix = (s: Scripting): SoundMix => mixerMixes.get(s) ?? mixOf(null);

/**
 * Has `audio` open its device as `library` arrives, if the library has a
 * sound or a stream to play: before its first frame, not at its first sound
 * mid-play. A movie without either opens no device for it.
 */
export function warmAudioFor(audio: AudioHost | null, library: Library): void {
  if (!audio?.warm) {
    return;
  }

  if (library.root.stream) {
    audio.warm();
    return;
  }

  for (const character of library.characters.values()) {
    if (character.type === "sound" || (character.type === "sprite" && character.timeline.stream)) {
      audio.warm();
      return;
    }
  }
}

const hosts = new WeakMap<Scripting, SoundHost>();

/** An AS3 movie's SoundHost: its device, clock and symbols, its sprites' and SoundMixer's transforms. */
export function soundHostOf(s: Scripting): SoundHost {
  let host = hosts.get(s);
  if (!host) {
    host = {
      get audio() {
        return s.audio;
      },
      get now() {
        return s.timers.now;
      },
      get frames() {
        return s.frames;
      },
      get opening() {
        return s.opening;
      },
      get playRate() {
        return s.pacedRate ?? s.frameRate;
      },
      soundClip: (character) => s.symbols.soundClip(character),
      ownMix: (o) => o.object?.$soundMix,
      get mixer() {
        return mixerMix(s);
      },
      scriptSounds() {
        let n = 0;
        for (const channel of channels.get(s) ?? []) {
          const state = channel.$channel as ChannelState;
          if (!state.stopped && (state.dynamic || state.sound.length > 0)) {
            n++;
          }
        }

        // The AVM1 movies it loaded hold channels of the same 32.
        for (const h of s.avm1Movies.soundHosts()) {
          n += ownSounds(h);
        }

        return n;
      },
    };
    hosts.set(s, host);
  }

  return host;
}

export const positionOf = (s: Scripting, state: ChannelState): number =>
  state.stopped
    ? state.stoppedAt
    : (state.dynamic?.position() ??
      Math.min(state.sound.length, state.start + Math.max(0, s.timers.now - state.started)));

export function stopChannel(s: Scripting, state: ChannelState): void {
  state.stoppedAt = positionOf(s, state);
  state.stopped = true;
  state.playing?.stop();
}

/** SoundMixer.stopAll, as a script calls it: every sound stops, but the streams Flash has yet to start. */
export function stopMixer(s: Scripting): void {
  stopAllSounds(s, !s.opening);
}

/**
 * Every sound of the player stops: each channel stays where it was, and
 * none completes; the timeline's stop too, and with `streams` its streams
 * (stopTimelineSounds).
 */
export function stopAllSounds(s: Scripting, streams = true): void {
  const active = channels.get(s);
  for (const channel of active ?? []) {
    stopChannel(s, channel.$channel as ChannelState);
  }

  active?.clear();
  stopTimelineSounds(soundHostOf(s), streams);
  for (const h of s.avm1Movies.soundHosts()) {
    stopTimelineSounds(h, streams);
  }
}

/**
 * What an AVM1 movie an AS3 Loader loaded plays under: the one mixer of
 * the player, as Flash Player 32 has it (measured in adl). Its global
 * Sound's transform is SoundMixer.soundTransform, its global stop is
 * SoundMixer.stopAll, and its sounds share the 32 channels with AS3's
 * and the other movies'.
 */
export interface SharedMixer {
  /** The global transform, in the hundredths SoundMixer keeps. */
  mix: SoundMix;
  /** Every sound stops: AS3's channels, the timeline's and each movie's. */
  stopAll(): void;
  /** The sounds holding a channel outside `h`. */
  otherSounds(h: SoundHost): number;
}

export function sharedMixerOf(s: Scripting): SharedMixer {
  return {
    get mix() {
      return mixerMix(s);
    },
    set mix(mix: SoundMix) {
      setMixerMix(s, mix);
    },
    stopAll: () => stopMixer(s),
    otherSounds: (h) => liveSounds(s) - ownSounds(h),
  };
}

/** SoundMixer's transform set, for every channel and sound playing and those to come. */
export function setMixerMix(s: Scripting, mix: SoundMix): void {
  mixerMixes.set(s, mix);
  for (const channel of channels.get(s) ?? []) {
    const state = channel.$channel as ChannelState;
    state.playing?.setMix(outputMix(state.mix, mix));
  }

  updateTimelineMixes(s);
}

/**
 * Every sound the timeline, or AVM1's Sound, started stops, none
 * completing. A clip's stream stays silent, whatever blocks its clip plays
 * on to, until the clip stops, jumps or loops, and paces the player no more
 * (Flash Player 32). A script that stops all in the main SWF's first frame
 * leaves the streams, with `streams` false: Flash has yet to start them.
 */
export function stopTimelineSounds(h: SoundHost, streams = true): void {
  for (const sound of [...(timelineSounds.get(h) ?? [])]) {
    if (!sound.stream) {
      stopTimelineSound(h, sound);
    } else if (streams) {
      silence(h, sound);
    }
  }

  if (!streams) {
    return;
  }

  const active = streamSounds.get(h);
  for (const sound of active ?? []) {
    if (sound.stream) {
      sound.stream.state = "silenced";
    }
  }

  active?.clear();
}

/** What plays a sound as it comes and keeps its own time: ArrivingSound, or a NetStream's sound. */
export interface Arriving extends PlayingSound {
  /** Where it is in the sound, in ms. */
  readonly at: number;
  /** Each frame: whether it has played to its end. */
  pump(): boolean;
}

/** A sound the timeline started: an event sound, a button's, a clip's stream, or AVM1 Sound's. */
export interface TimelineSound {
  /** The display object it plays under, whose transforms it takes; null for AVM1's global Sound. */
  owner: DisplayObject | null;
  /** The transform it takes in place of its owner's, as a sound AVM1's Sound loaded does; null for none. */
  own: (() => SoundMix) | null;
  /** The sound it plays; null for one that plays as it comes from the network. */
  character: SoundCharacter | null;
  /** The loaded AVM1 movie it goes with, whatever became of its owner; null for none (SoundHost.movieOf). */
  movie: DisplayObject | null;
  /** Whether it is held to the few channels of a SWF before version 8 (MAX_OLD_SOUNDS). */
  old: boolean;
  /** What plays a sound as it comes, and says when it has ended; null for one timed by `duration`. */
  arriving: Arriving | null;
  /** The clip whose stream it is; null for an event sound. */
  clip: MovieClip | null;
  started: number;
  /** How long it plays, all loops, by the player's clock. */
  duration: number;
  playing: PlayingSound | null;
  stopped: boolean;
  /** Whether its decode is still to come. */
  decoding: boolean;
  /**
   * When the player's clock ran its length, or null while it plays: over,
   * it no longer counts for SyncNoMultiple, but the
   * device may still play it, later than the clock has it where the page
   * held the device, and a stop still reaches it until the device is done
   * with it (`PlayingSound.ended`), or, for a host that cannot tell, until
   * TAIL has passed and it is stopped for good.
   */
  endedAt: number | null;
  /** What hears that its time has run, with the frame: AVM1's onSoundComplete. */
  onEnd: (() => void) | null;
  /** When it was stopped, by the clock, for AVM1 Sound's position; null while it plays. */
  stoppedAt: number | null;
  /** How a clip's stream goes with its timeline; null for event sounds. */
  stream: StreamTimeline | null;
}

/** A clip's stream, as the clip that plays it has it from its first block until it stops, jumps or goes. */
export interface StreamTimeline {
  /** The frames a second its blocks were laid out at (streamRate). */
  readonly rate: number;
  /** The timeline's time since it started, in ms, each frame as long as its block. */
  elapsedMs: number;
  /** The frame after its final block. */
  readonly endFrame: number;
  /**
   * `over`: its blocks have run out, and the clip's next starts another,
   * but it paces the player on. `silenced`, by stopAll: it does neither.
   */
  state: "playing" | "over" | "silenced";
  /** The frame its clip last played, by SoundHost.frames. */
  lastFrame: number;
  /** Its place among the streams started, of every host: the last of a player's paces it. */
  readonly order: number;
}

const timelineSounds = new WeakMap<SoundHost, Set<TimelineSound>>();
/** The clips' streams, those over among them while their clips play on, which these do not hold; none silenced. */
const streamSounds = new WeakMap<SoundHost, Set<TimelineSound>>();

/** How long a sound over by the clock may still sound on the device before it is stopped. */
const TAIL = 100;

/**
 * The sounds that may play at once, timeline and script alike: Flash's 32
 * channels, Ruffle's AudioManager::MAX_SOUNDS. A timeline sound past them
 * does not start, nor queue on a device that is not yet running.
 */
export const MAX_SOUNDS = 32;

/**
 * How many of those the sounds of SWFs before version 8 may hold among
 * themselves, as many as Flash Players before 8 had in all: the
 * timelines', their streams too, and AVM1 Sound's, but no loadSound's that
 * streams. Those of later SWFs do not count (Flash Player 32).
 */
const MAX_OLD_SOUNDS = 8;

/** Whether another sound may play, one of a SWF before version 8 if `old`. */
function channelFree(h: SoundHost, old: boolean): boolean {
  return liveSoundsOf(h) < MAX_SOUNDS && (!old || ownSounds(h, true) < MAX_OLD_SOUNDS);
}

/** Whether `library` is of a SWF before version 8. */
const isOld = (library: Library): boolean => (library.version ?? 8) < 8;

/** Whether the device has, or will have, a timeline sound playing. */
function onDevice(sound: TimelineSound): boolean {
  if (sound.stream) {
    return sound.decoding || (!!sound.playing && sound.playing.ended !== true);
  }

  return (
    sound.endedAt === null || sound.decoding || (!!sound.playing && sound.playing.ended !== true)
  );
}

/**
 * The sounds that hold a channel: a script's whose sound is there to play
 * (one still loading holds none until it can start), and the timeline's
 * the device has or will have.
 */
export function liveSounds(s: Scripting): number {
  return liveSoundsOf(soundHostOf(s));
}

function liveSoundsOf(h: SoundHost): number {
  return h.scriptSounds() + ownSounds(h);
}

/** The timeline's sounds, and AVM1 Sound's, that `h` has on the device: only SWFs' before version 8 if `old`. */
function ownSounds(h: SoundHost, old = false): number {
  let n = 0;
  for (const sound of timelineSounds.get(h) ?? []) {
    if ((!old || sound.old) && onDevice(sound)) {
      n++;
    }
  }

  return n;
}

/** SOUNDINFO's points and envelope are in samples at 44.1 kHz, whatever the sound's rate. */
const ENVELOPE_RATE = 44.1;

/**
 * What a timeline sound sends to the device: the transforms of its owner
 * and each ancestor, then the mixer's, concatenated as Ruffle's
 * transform_for_sound does. A sprite's is its soundTransform; a button's
 * is the mixer's, so it has none of its own.
 */
export function timelineMix(h: SoundHost, owner: DisplayObject | null): SoundMix {
  return outputMix(ownersMix(h, owner), h.mixer);
}

/** The transform of `owner` and the clips it is in, all but the mixer's. */
export function ownersMix(h: SoundHost, owner: DisplayObject | null): SoundMix {
  let mix = mixOf(null);
  for (let o: DisplayObject | null = owner; o; o = o.parent) {
    const own = h.ownMix(o);
    if (own) {
      mix = outputMix(mix, own);
    }
  }

  return mix;
}

const mixOfSound = (h: SoundHost, sound: TimelineSound): SoundMix =>
  sound.own === null ? timelineMix(h, sound.owner) : outputMix(sound.own(), h.mixer);

/** A sprite's transform or the mixer's changed: every timeline sound's mix follows. */
export function updateTimelineMixes(s: Scripting): void {
  updateMixes(soundHostOf(s));
  for (const h of s.avm1Movies.soundHosts()) {
    updateMixes(h);
  }
}

export function updateMixes(h: SoundHost): void {
  h.updateMicrophones?.();
  for (const sound of timelineSounds.get(h) ?? []) {
    sound.playing?.setMix(mixOfSound(h, sound));
  }
}

/** `sound` stops on the device and holds no channel. */
function silence(h: SoundHost, sound: TimelineSound): void {
  if (sound.stopped) {
    return;
  }

  sound.stoppedAt ??= h.now;
  sound.stopped = true;
  sound.playing?.stop();
  timelineSounds.get(h)?.delete(sound);
}

export function stopTimelineSound(h: SoundHost, sound: TimelineSound): void {
  silence(h, sound);
  if (sound.stream) {
    streamSounds.get(h)?.delete(sound);
  }
  if (sound.clip?.stream === sound) {
    sound.clip.stream = null;
  }
}

const NOT_YET = {
  own: null,
  character: null,
  movie: null,
  old: false,
  arriving: null,
  clip: null,
  playing: null,
  stopped: false,
  decoding: false,
  endedAt: null,
  onEnd: null,
  stoppedAt: null,
  stream: null,
} satisfies Partial<TimelineSound>;

function addTimelineSound(h: SoundHost, sound: TimelineSound): void {
  let active = timelineSounds.get(h);
  if (!active) {
    active = new Set();
    timelineSounds.set(h, active);
  }

  active.add(sound);
}

function playTimelineSound(
  h: SoundHost,
  owner: DisplayObject | null,
  character: SoundCharacter,
  clip: MovieClip | null,
  start: number,
  loops: number,
  shape: PlayShape,
  duration: number,
  old: boolean,
  own: (() => SoundMix) | null = null,
): TimelineSound | null {
  // Without a device a loaded sound goes on by the clock, unheard, as one that streams does.
  const task = h.soundClip(character);
  if ((!task && own === null) || !channelFree(h, old)) {
    return null;
  }

  const sound: TimelineSound = {
    ...NOT_YET,
    owner,
    own,
    character,
    movie: owner === null ? null : (h.movieOf?.(owner, character) ?? null),
    old,
    clip,
    started: h.now,
    duration,
    decoding: task !== null,
  };
  addTimelineSound(h, sound);
  void task?.then(
    (decoded) => {
      sound.decoding = false;
      // A stream whose decode took frames starts as far in as the clock has
      // run, to keep with its timeline; an event sound plays whole, late.
      const late = Math.max(0, h.now - sound.started);
      if (!sound.stopped && (!clip || late < sound.duration)) {
        sound.playing = decoded.play(
          start,
          loops,
          mixOfSound(h, sound),
          clip ? { ...shape, atMs: late } : shape,
        );
      }
    },
    () => {
      sound.decoding = false;
    },
  );
  return sound;
}

/**
 * An event sound, as StartSound and a button start one: SyncStop stops
 * every instance of the sound the timeline started, SyncNoMultiple starts
 * none while one plays, and otherwise it plays from its in point to its
 * out point, as many loops as it says, under its envelope. AS3's channels
 * of the sound are left be: adl plays one on through a SyncStop of it.
 */
function startEventSound(
  h: SoundHost,
  owner: DisplayObject,
  character: SoundCharacter,
  info: SoundInfo,
  old: boolean,
): void {
  const active = timelineSounds.get(h);
  if (info.stop) {
    for (const sound of [...(active ?? [])]) {
      if (sound.character === character) {
        stopTimelineSound(h, sound);
      }
    }

    return;
  }

  if (
    info.noMultiple &&
    active &&
    [...active].some((sound) => sound.character === character && sound.endedAt === null)
  ) {
    return;
  }

  const definition = character.definition;
  const length = (definition.sampleCount * 1000) / definition.sampleRate;
  const start = (info.inPoint ?? 0) / ENVELOPE_RATE;
  const end = info.outPoint === null ? length : Math.min(length, info.outPoint / ENVELOPE_RATE);
  const loops = Math.max(1, info.loops);
  const shape: PlayShape = {};
  if (info.outPoint !== null) {
    shape.endMs = end;
  }

  if (info.envelope) {
    shape.envelope = info.envelope.map((point) => ({
      ms: point.sample / ENVELOPE_RATE,
      left: point.left,
      right: point.right,
    }));
  }

  playTimelineSound(
    h,
    owner,
    character,
    null,
    start,
    loops,
    shape,
    Math.max(0, end - start) * loops,
    old,
  );
}

/**
 * AVM1's Sound.start by a SWF of `version`: an event sound of `character`
 * from `offset` ms, `loops` times, under `owner`'s transforms (none for the
 * global Sound), or `own` where given, whose end `onEnd` hears with the
 * frame; null where it cannot play.
 */
export function startScriptSound(
  h: SoundHost,
  owner: DisplayObject | null,
  character: SoundCharacter,
  offset: number,
  loops: number,
  version: number,
  onEnd: () => void,
  own: (() => SoundMix) | null = null,
): TimelineSound | null {
  const definition = character.definition;
  const length = (definition.sampleCount * 1000) / definition.sampleRate;
  const start = Math.min(length, Math.max(0, offset));
  const sound = playTimelineSound(
    h,
    owner,
    character,
    null,
    start,
    loops,
    {},
    (length - start) * loops,
    version < 8,
    own,
  );
  if (sound) {
    sound.onEnd = onEnd;
  }

  return sound;
}

/**
 * A sound that plays as it comes, as a streaming Sound.loadSound's does,
 * under `own` and the global transform; null where every channel is taken.
 */
export function startArrivingSound(
  h: SoundHost,
  arriving: Arriving,
  own: () => SoundMix,
  onEnd: () => void,
): TimelineSound | null {
  if (!channelFree(h, false)) {
    return null;
  }

  const sound: TimelineSound = {
    ...NOT_YET,
    owner: null,
    own,
    arriving,
    playing: arriving,
    started: h.now,
    duration: Number.POSITIVE_INFINITY,
    onEnd,
  };
  addTimelineSound(h, sound);
  arriving.setMix(mixOfSound(h, sound));
  arriving.pump();
  return sound;
}

/**
 * The sounds playing under exactly `owner`, as AVM1's Sound.stop() of a clip
 * stops them: not its own stream, which plays on (Flash Player 32).
 */
export function soundsOf(h: SoundHost, owner: DisplayObject): TimelineSound[] {
  return [...(timelineSounds.get(h) ?? [])].filter(
    (sound) => sound.owner === owner && sound.clip === null,
  );
}

/** Every sound of `character` stops, whoever started it, as AVM1's Sound.stop(name) does. */
export function stopSoundsOf(h: SoundHost, character: SoundCharacter): void {
  for (const sound of [...(timelineSounds.get(h) ?? [])]) {
    if (sound.character === character) {
      stopTimelineSound(h, sound);
    }
  }
}

/** The DefineSound a StartSound names, by id or, for StartSound2, by the class bound to it. */
function startSoundCharacter(library: Library, start: StartSound): SoundCharacter | null {
  let id = start.id;
  if (start.className !== null) {
    const dot = start.className.lastIndexOf(".");
    const name =
      dot < 0
        ? start.className
        : `${start.className.slice(0, dot)}::${start.className.slice(dot + 1)}`;
    id = null;
    for (const [bound, className] of library.classes) {
      if (className === name) {
        id = bound;
        break;
      }
    }
  }

  const character = id === null ? undefined : library.characters.get(id);
  return character?.type === "sound" ? character : null;
}

/** A stream's blocks made one sound on its first play, shared by every clip of its timeline. */
function streamOf(stream: SoundStream): NonNullable<SoundStream["sound"]> {
  if (!stream.sound) {
    const { sound, starts, entries } = streamSound(stream.head, stream.blocks);
    stream.sound = { character: { type: "sound", id: 0, definition: sound }, starts, entries };
  }

  return stream.sound;
}

/**
 * The block on `frame` of a playing clip with no stream, or one that is
 * over, starts it from its entry, as Ruffle's sound_stream_block does, but
 * not one stopAll silenced, to the end of the run of
 * frames with blocks after it, where Ruffle's stream ends, whatever its
 * format: a gap is silence, as the frames carry no sound there, and the
 * next block starts the stream again from its own samples. An MP3 stream
 * that played on over a gap ran ahead of its timeline by the gap's length,
 * a scene's narration heard before its pictures. Its device cursor lets
 * the player advance overdue frames together, drawing only after the
 * batch.
 */
function startStream(h: SoundHost, clip: MovieClip, stream: SoundStream, frame: number): void {
  const block = stream.byFrame.get(frame);
  const before = clip.stream as TimelineSound | null;
  if (block === undefined || !clip.playing || (before && before.stream?.state !== "over")) {
    return;
  }

  // What the timeline took off plays the frame it went in, but its streams no more.
  let top: DisplayObject = clip;
  while (top.parent) {
    top = top.parent;
  }

  if (unloaded.get(top) === h.frames) {
    return;
  }

  if (before) {
    stopTimelineSound(h, before);
  }

  const { character, starts, entries } = streamOf(stream);
  let last = block + 1;
  while (stream.byFrame.get(frame + last - block) === last) {
    last++;
  }

  const rate = character.definition.sampleRate;
  const start = (entries[block] * 1000) / rate;
  const end = (starts[last] * 1000) / rate;
  const sound = playTimelineSound(
    h,
    clip,
    character,
    clip,
    start,
    1,
    { endMs: end },
    end - start,
    isOld(clip.library),
  );
  clip.stream = sound;
  if (sound) {
    sound.stream = {
      rate: streamRate(stream.head.samplesPerBlock, rate, clip.library.frameRate || 24),
      elapsedMs: 0,
      endFrame: frame + last - block,
      state: "playing",
      lastFrame: h.frames,
      // Those of the first frame Flash starts on the second, where the clip made first plays last.
      order: h.opening ? -clip.serial : ++streamsStarted,
    };
    let active = streamSounds.get(h);
    if (!active) {
      active = new Set();
      streamSounds.set(h, active);
    }

    active.add(sound);
  }
}

/** The streams clips have started, all players'. */
let streamsStarted = 0;

/**
 * The frames a second a stream's blocks were laid out at: a block a frame,
 * of its head's `samples`, whatever the blocks themselves hold (Flash Player
 * 32). Tools round that from the SWF's own rate, which is meant wherever it
 * is within a sample: a SWF on a stage of its own rate so plays at exactly
 * that. In 145,000 SWFs every stream's was. A head that says 0 samples,
 * where Flash stays on the frame for good, leaves the SWF its rate too, as
 * does one of a rate no frames keep to, which Flash gives up after a burst.
 */
function streamRate(samples: number, sampleRate: number, own: number): number {
  const rate = sampleRate / samples;
  return rate > MOST_RATE || Math.abs(samples - sampleRate / own) <= 1 ? own : rate;
}

/** The fastest a stream's head has the player play, in frames a second. */
const MOST_RATE = 1000;

/**
 * The stream that paces the player: while a clip plays one, every frame
 * lasts as long as one of its blocks, whatever the stage's rate, for every
 * clip, script and load alike, on past its last block until the clip stops,
 * jumps or goes (Flash Player 32). `best` is another host's, if any. Null
 * for none, and where nothing plays sounds, as Flash without a sound device
 * keeps to the stage's rate.
 *
 * The frames go by the host's time at that rate, not by the device's cursor,
 * so a device that opens late, waits for the page's first click or tells no
 * cursor holds nothing up; the cursor only asks for what the timeline lags
 * by (streamFrames).
 */
export function pacer(h: SoundHost, best: StreamTimeline | null = null): StreamTimeline | null {
  const streams = streamSounds.get(h);
  if (!streams || streams.size === 0) {
    return best;
  }

  let found: StreamTimeline | null = null;
  for (const sound of streams) {
    const stream = sound.stream;
    if (!stream) {
      continue;
    }

    if (!idle(h, stream)) {
      found = found === null || stream.order > found.order ? stream : found;
    } else if (stream.state === "over") {
      // Its clip is gone, or a script's that plays no more: nothing else tells of it.
      streams.delete(sound);
    }
  }

  return found === null || (best !== null && best.order > found.order) ? best : found;
}

/** The frames a clip that plays may go without advancing: one a script made sits one out. */
const IDLE_FRAMES = 2;

/** Whether the clip of `stream` no longer advances, so that no frames of it are to come. */
const idle = (h: SoundHost, stream: StreamTimeline): boolean =>
  h.frames - stream.lastFrame > IDLE_FRAMES;

/**
 * Whole frames by which a playing stream's device is ahead of its timeline,
 * the most of those that go at `rate`: one of another rate lags while
 * another paces the player, and catches up once it does itself.
 */
export function streamFrames(h: SoundHost, rate: number): number {
  const active = streamSounds.get(h);
  if (!active || active.size === 0) {
    return 0;
  }

  let frames = 0;
  const frameMs = 1000 / rate;
  for (const sound of active) {
    const stream = sound.stream;
    if (stream?.state === "playing" && stream.rate === rate && !idle(h, stream)) {
      const position = sound.playing?.positionMs;
      if (position !== undefined && Number.isFinite(position)) {
        frames = Math.max(frames, Math.floor((position - stream.elapsedMs) / frameMs + 1e-7));
      }
    }
  }

  return frames;
}

/**
 * Whether `clip` waits this frame out for its own stream: one slower than
 * the stream that paces the player has its clip alone held back to it
 * (Flash Player 32). By the player's clock, the device's cursor or not.
 */
function waitsForStream(h: SoundHost, clip: MovieClip): boolean {
  const sound = clip.stream as TimelineSound | null;
  const stream = sound?.stream;
  if (!sound || !stream || stream.state === "silenced" || stream.rate >= h.playRate) {
    return false;
  }

  stream.lastFrame = h.frames;
  return h.now - sound.started + 1e-6 < stream.elapsedMs + 1000 / stream.rate;
}

/** What the timeline took off, by the frame it did. */
const unloaded = new WeakMap<DisplayObject, number>();

/** Whether `inner` is `outer` or under it. */
function within(inner: DisplayObject | null, outer: DisplayObject): boolean {
  for (let o: DisplayObject | null = inner; o; o = o.parent) {
    if (o === outer) {
      return true;
    }
  }

  return false;
}

/**
 * Whether a sound of a timeline at or under `display` plays, by the player's
 * clock, or will once it is decoded: Flash holds a clip by its sound, and
 * with the clip all it is in, for as long as that plays (Lifecycle.afterScripts).
 */
export function soundsUnder(s: Scripting, display: DisplayObject): boolean {
  const active = timelineSounds.get(soundHostOf(s));
  if (active === undefined) {
    return false;
  }

  for (const sound of active) {
    if (
      sound.endedAt === null &&
      (sound.decoding || sound.playing !== null) &&
      within(sound.owner, display)
    ) {
      return true;
    }
  }

  return false;
}

/** unloadAndStop: the sounds of the timelines under `display` stop, its event sounds too. */
export function stopTimelineSoundsUnder(s: Scripting, display: DisplayObject): void {
  stopWhere(
    soundHostOf(s),
    (sound) => sound.owner !== null && sound.character !== null && within(sound.owner, display),
  );
}

/**
 * The sounds of the loaded AVM1 movies at or under `display` stop, none
 * completing: the timeline's, a button's and AVM1 Sound's, not the global
 * Sound's.
 */
export function stopMoviesSounds(h: SoundHost, display: DisplayObject): void {
  stopWhere(h, (sound) => sound.movie !== null && within(sound.movie, display));
}

function stopWhere(h: SoundHost, stops: (sound: TimelineSound) => boolean): void {
  // Run on every removal: nothing is copied unless something stops.
  let stopping: TimelineSound[] | null = null;
  for (const sound of timelineSounds.get(h) ?? []) {
    if (stops(sound)) {
      stopping ??= [];
      stopping.push(sound);
    }
  }

  for (const sound of stopping ?? []) {
    stopTimelineSound(h, sound);
  }
}

/** What plays the timelines' sounds of every library a host loads. */
export function timelineSoundsOf(h: SoundHost): TimelineSounds {
  return {
    frame(clip, frame) {
      if (!h.audio) {
        return;
      }

      const timeline = clip.timeline;
      const sound = clip.stream as TimelineSound | null;
      const stream = sound?.stream;
      if (sound && stream) {
        stream.elapsedMs += 1000 / stream.rate;
        stream.lastFrame = h.frames;
        if (stream.state === "playing" && frame >= stream.endFrame) {
          silence(h, sound);
          stream.state = "over";
          // Its clip holds it, not it its clip.
          sound.clip = null;
          sound.owner = null;
        }
      }

      for (const start of timeline.sounds.get(frame) ?? []) {
        const character = startSoundCharacter(clip.library, start);
        if (character) {
          startEventSound(h, clip, character, start.info, isOld(clip.library));
        }
      }

      if (timeline.stream) {
        startStream(h, clip, timeline.stream, frame);
      }
    },
    waits: (clip) => waitsForStream(h, clip),
    stopStream(clip) {
      const sound = clip.stream as TimelineSound | null;
      clip.stream = null;
      if (sound) {
        stopTimelineSound(h, sound);
      }
    },
    start(owner, library, id, info) {
      const character = library.characters.get(id);
      if (h.audio && character?.type === "sound") {
        startEventSound(h, owner, character, info, isOld(library));
      }
    },
    removed(display) {
      if (!h.audio) {
        return;
      }

      unloaded.set(display, h.frames);
      for (const sound of [...(streamSounds.get(h) ?? [])]) {
        if (sound.clip && within(sound.clip, display)) {
          stopTimelineSound(h, sound);
        }
      }
    },
  };
}

/** Whether a sound has played its time: one that still comes, all of it. */
const hasRun = (h: SoundHost, sound: TimelineSound): boolean =>
  sound.arriving === null ? h.now - sound.started >= sound.duration : sound.arriving.pump();

/**
 * The timeline's sounds that have played their time are over, with the
 * frame: a NoMultiple may start one again, and AVM1 Sound's hears it, of
 * several the last started first (Flash Player 32).
 * Streams remain attached until the timeline passes their blocks: the
 * device finishing first must not restart one from a lagging frame.
 */
export function finishTimelineSounds(h: SoundHost): void {
  const ended: TimelineSound[] = [];
  for (const sound of [...(timelineSounds.get(h) ?? [])]) {
    if (sound.stream) {
      continue;
    }

    if (sound.endedAt === null && hasRun(h, sound)) {
      sound.endedAt = h.now;
      if (sound.clip?.stream === sound) {
        sound.clip.stream = null;
      }

      if (sound.onEnd) {
        ended.push(sound);
      }
    } else if (sound.endedAt !== null && !onDevice(sound)) {
      stopTimelineSound(h, sound);
    } else if (
      sound.endedAt !== null &&
      sound.playing?.ended === undefined &&
      h.now - sound.endedAt >= TAIL
    ) {
      stopTimelineSound(h, sound);
    }
  }

  for (const sound of ended.reverse()) {
    sound.onEnd?.();
  }
}

/**
 * Sound completions run with the next SWF frame, even if the device ended
 * between frames: of those due with one frame the last started first,
 * whichever ended first, though generated sounds are asked for their
 * samples in the order they started (Flash Player 32).
 */
export function finishSounds(s: Scripting): void {
  finishTimelineSounds(soundHostOf(s));
  const active = channels.get(s);
  if (!active) {
    return;
  }

  const playing = [...active];
  for (const channel of playing) {
    const state = channel.$channel as ChannelState;
    if (!state.stopped) {
      state.dynamic?.pump();
    }
  }

  for (const channel of playing.reverse()) {
    const state = channel.$channel as ChannelState;
    if (state.stopped || !active.has(channel)) {
      continue;
    }

    if (state.dynamic) {
      if (!state.dynamic.complete()) {
        continue;
      }
    } else {
      const duration = (state.sound.length - state.start) * Math.max(1, state.loops);
      if (state.sound.length <= 0 || s.timers.now - state.started < duration) {
        continue;
      }
    }

    stopChannel(s, state);
    active.delete(channel);
    dispatchEvent(s, channel, s.event("soundComplete"));
  }
}
