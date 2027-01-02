// A NetStream that plays a file, as Flash Player 32 does (measured with its
// projector; docs/architecture/bitmaps.md, "NetStream"), for both virtual
// machines: they get its events by name and its script data as AMF0, or
// what the file's index says in its place, and make their own objects of
// them.
//
// Two machines go side by side through the packets the feed keeps. The
// reader takes them ahead of the time played, a second or two of them, and
// tells when it is at the file's end (Buffer.Flush); playback has the time,
// shows and calls what is due by it, and tells when it starts, runs dry or
// ends. Both go on in look(), which the player calls between its frames:
// nothing is told inside a script but what Flash tells in the call itself.
//
// Of the bytes a script gives in place of a file (append) the reader takes
// all there is at once, as scripts read right after how much is ahead. They
// have no start and no end but what the script says: nothing is told of
// either, and it may go on after the end.
import type {
  ClientValue,
  InfoPacket,
  MediaPacket,
  ScriptPacket,
  SoundCodec,
  SoundPacket,
  VideoCodec,
  VideoPacket,
} from "@swf2es/format";
import { prepareMp3 } from "@swf2es/native/mp3";
import type { FetchProgress, FetchResult } from "../../hosts.js";
import type { SoundMix } from "../audio.js";
import type { MediaCodecs } from "../codecs.js";
import type { SoundHost } from "../sounds.js";
import type { VideoSource } from "../video.js";
import { decodesAac } from "./aac.js";
import { AppendedFeed, type SeekPoint } from "./appended-feed.js";
import { Download } from "./download.js";
import type { Feed, Place } from "./feed.js";
import { decodesH264 } from "./late-pictures.js";
import { keepsPicture, Pictures, playsVideo, prepareVideo } from "./pictures.js";
import { handlerOf, sizeOf } from "./script-tag.js";
import { playsSound, StreamSound } from "./sound.js";

/** What a stream asks of its player. */
export interface StreamHost {
  readonly sounds: SoundHost;
  /** What decodes H.264 and AAC; null for nothing. */
  readonly codecs: MediaCodecs | null;
  /** The player's clock, in ms. */
  now(): number;
  /** Whether that is a real clock, which the sound's device may lead; else each look repeats exactly. */
  readonly live: boolean;
  /** What `url` gives, an error's body too. */
  fetch(url: string, signal: AbortSignal, progress: FetchProgress): Promise<FetchResult>;
  /** What the player waits for before a frame where it is stepped by hand. */
  track(task: Promise<void>): void;
  /** The version of the SWF the player plays, which decides how long a picture stays (keepsPicture). */
  readonly swfVersion: number;
  /** `stream` has something to do from now on: to be looked at until it rests. */
  wake(stream: NetStream): void;
  warn(message: string): void;
}

/** What hears a stream's events, each in its turn. */
export interface StreamListener {
  /** The version of the SWF by which Flash tells events: the root's for AS3, for older scripts that of their own. */
  readonly version: number;
  /** A NetStatus: `code` without its "NetStream.", and what its info has besides code and level. */
  status(code: string, level: "status" | "error", more: Readonly<Record<string, unknown>>): void;
  /** A script tag is due: `data` calls the client's `handler`. */
  script(handler: string, data: Uint8Array, time: number): void;
  /** The same of what an MP4 tells of its own: `handler` gets `value`. */
  info(handler: string, value: ClientValue, time: number): void;
  /** The file has played to its end: onPlayStatus, for a client of AS3. */
  complete(): void;
}

/**
 * Where a stream is: "idle" before it plays anything and once closed,
 * "opening" until its file is known to be one, and "dead" where nothing
 * more comes until a seek or another file.
 */
type State = "idle" | "opening" | "buffering" | "playing" | "ended" | "dead";

/** What a script says of the bytes it gives: a file begins with the next, or they go on from another tag, or there are no more. */
export type AppendAction = "resetBegin" | "resetSeek" | "endSequence";

/** The time of nothing read. */
const NONE = Number.NEGATIVE_INFINITY;

/**
 * What a stream is told by its version, AS3's and older scripts' alike. From
 * 10 on a server's error ends the stream as a file's end does; up to 10 one
 * more Buffer.Flush comes before Play.Stop; and from 12 on a seek's start,
 * a file's pauses and Play.Complete are told.
 */
const ERROR_STOPS = 10;
const ONE_FLUSH = 11;
const ALL_TOLD = 12;

/** The least bufferTime, and what it is where none was set, in ms. */
const LEAST_BUFFER = 100;

/** How often Flash looks at a stream, in ms, and how much it reads then, in ms of the file. */
const LOOK = 20;
const READ = 150;

/** With how little ahead a stream whose file still comes stops to buffer, in ms: less than any bufferTime. */
const DRY = 60;

/** How long a wait for the next picture is passed over, in ms: 5 s are waited for, 10 are not. */
const LONGEST_WAIT = 10_000;

/** How long the pictures go on after the sound's end where that little is left of them, in ms. */
const SOUND_TAIL = 1000;

/** With how much more a file ends as one without sound does, in ms. */
const LONG_TAIL = 2000;

/** How long after Play.Stop a file of sound alone tells the rest, in ms. */
const SOUND_END = 1000;

/** What scripts read of a file's codecs: FLV's numbers, and others where there is none. */
const VIDEO_NUMBERS: Readonly<Partial<Record<VideoCodec, number>>> = {
  sorenson: 2,
  screen: 3,
  vp6: 4,
  vp6Alpha: 5,
  screen2: 6,
  h264: 7,
};
const SOUND_NUMBERS: Readonly<Partial<Record<SoundCodec, number>>> = {
  adpcm: 1,
  mp3: 2,
  pcm: 3,
  nellymoser: 6,
  alaw: 7,
  mulaw: 8,
  aac: 10,
  speex: 11,
};
const NO_VIDEO = 2048;
const NO_SOUND = 128;

/** What a gap means to a user, by the packets' names of codecs. */
const CODEC_NAMES: Readonly<Record<string, string>> = {
  h264: "H.264",
  screen: "Screen Video",
  screen2: "Screen Video 2",
  aac: "AAC",
  speex: "Speex",
  alaw: "G.711",
  mulaw: "G.711",
};

/** Why a page has no decoder for a codec that browsers decode. */
const NO_CODECS = "there is no WebCodecs here, as in a page that is not served over https";

/** What Seek.Complete's info says besides. */
const COMPLETE = { description: "Seek Complete -1" };

/** How far ahead of the time played the reader goes, by bufferTime, both in ms. */
const readAhead = (buffer: number): number =>
  buffer <= LEAST_BUFFER ? 2350 : Math.min(2 * buffer - 60, buffer + 2300);

export class NetStream {
  /** What the last file's pictures and sound are in, told after it was closed too; null for none. */
  private video: VideoCodec | null = null;
  private audio: SoundCodec | null = null;

  private state: State = "idle";
  private paused = false;
  private download: Download | null = null;
  /** What a script gives, which is read on over every play(null), and whether that is what plays. */
  private appended: AppendedFeed | null = null;
  private appending = false;
  /**
   * Whether another look is due, whatever this one found: some of it came
   * since, as from a handler, or a player stepped by hand waits for the
   * first picture before that.
   */
  private again = false;
  /** The decoders that are still loading. */
  private preparing = 0;
  private readonly pictures = new Pictures((resized) => this.pictured(resized));
  private sound: StreamSound | null = null;
  /** The time played, in ms, and the old file's, told until the new one's first picture. */
  private played = 0;
  private playedBefore: number | null = null;
  private looked = 0;
  /** bufferTime in ms, 0 before it is set or the first file plays. */
  private buffer = 0;

  /** The next packet to be read, and whether Buffer.Flush was told of the last. */
  private next = 0;
  private flushed = false;
  /** The times of the last frame and the last sound read; NONE since the last seek. */
  private frameRead = NONE;
  private soundRead = NONE;
  /** What was read for the client and is not due. */
  private readonly scripts: (ScriptPacket | InfoPacket)[] = [];
  /** Whether onMetaData comes after Buffer.Full: where all of the file was there as it started, until a seek. */
  private fullFirst = false;
  /** After a seek too far: whether the next packet, whenever that is of, tells the time, and whether the next key frame ends the seek. */
  private adrift = false;
  private lost = false;
  /** Whether Seek.Complete is told with the first picture, which has not come or is still being decoded. */
  private seeking = false;
  /** What AAC's decoder has to know for the sound read next. */
  private soundSetup: Uint8Array | null = null;
  /** How long the pictures have played on since the sound ended, in ms. */
  private soundOut = 0;
  /** Whether nothing was read since a script's last reset, and whether what was has sound and no pictures. */
  private parted = false;
  private alone = false;
  /** Whether there was sound since play(), or since a script's bytes went on after their end: a seek changes nothing of it. */
  private sounded = false;
  /** Whether a frame was read that nothing here decodes. */
  private unplayable = false;
  /** The codec of the last sound read. */
  private soundCodecRead: SoundCodec | null = null;
  /** The codecs met since play(), and those of them that it was told are not decoded. */
  private readonly met = new Set<VideoCodec | SoundCodec>();
  private readonly told = new Set<string>();

  /** A seek asked for, in ms. */
  private target: number | null = null;
  /** Those of a stream of bytes that are still to be told, in seconds: the script does them itself. */
  private readonly seeks: number[] = [];
  /** Whether the file has begun to play: a seek before that starts it there, with less to tell. */
  private begun = false;
  /** Whether the start of a file that was all there is being told, which ends with onMetaData. */
  private starting = false;
  /** What is still to be told of the end, and from when on. */
  private rest: { from: number; events: (() => void)[] } | null = null;

  /** When each picture of the last second was shown, by the player's clock; and the rate told. */
  private readonly shownAt: number[] = [];
  private firstShown = Number.NaN;
  private rate = 0;

  /** What this look has to tell, in order. */
  private queue: (() => void)[] = [];

  /** `mix`: the transform of its sound, a script's to set. */
  constructor(
    private readonly host: StreamHost,
    private readonly listener: StreamListener,
    private readonly mix: () => SoundMix,
  ) {}

  /** What a Video attached to it shows. */
  get source(): VideoSource {
    return this.pictures.source;
  }

  /** Play the file at `url`, "" for one there cannot be; or for null the bytes a script gives (append). */
  play(url: string | null): void {
    this.playedBefore ??= this.played;
    // Nothing more is told of the one before.
    this.queue = [];
    this.leave();
    this.pictures.clear(keepsPicture(this.host.swfVersion));
    this.firstShown = Number.NaN;
    this.video = null;
    this.audio = null;
    this.paused = false;
    this.buffer ||= LEAST_BUFFER;
    this.begun = false;
    this.starting = false;
    if (url === null) {
      this.appended ??= new AppendedFeed();
      this.appended.reset(false);
      this.appending = true;
      this.empty(this.appended, false);
      this.looked = this.host.now();
      this.host.wake(this);
      return;
    }

    this.state = "opening";
    this.restart({ index: 0, time: 0 });
    const download = new Download(url, () => this.came(download));
    this.download = download;
    // An empty name is asked of nobody: it would be the SWF's own directory.
    const fetch = url === "" ? () => Promise.reject(new Error("no name")) : this.host.fetch;
    this.host.track(download.start(fetch));
    this.looked = this.host.now();
    this.host.wake(this);
  }

  /**
   * `piece`, the bytes of an FLV a script gives, which are the stream's from
   * then on, after those it gave before. What the script is told of them in
   * the call, in order; null where none are taken, as before play(null) and
   * while a file plays. A closed stream reads on, and keeps nothing.
   */
  append(piece: Uint8Array): SeekPoint[] | null {
    const { appended, download } = this;
    if (!appended || download) {
      return null;
    }

    const dead = appended.end === "closed";
    const points = appended.add(piece);
    if (!dead && appended.end === "closed") {
      this.host.warn(
        "swf2es: NetStream.appendBytes was given bytes that are no FLV: as in Flash, the stream takes no more, whatever is given next",
      );
    }

    if (!this.appending) {
      appended.clear(false);
    } else if (appended.packet(this.next)) {
      this.wake();
      this.again = true;
      if (this.state === "ended") {
        this.goOn(appended);
      } else if (this.flushed) {
        this.flushed = false;
        appended.reopen();
      }

      for (let packet = appended.packet(this.next); packet; packet = appended.packet(this.next)) {
        this.next++;
        this.take(packet, appended);
      }

      this.pictures.more();
    }

    return points;
  }

  /** What a script says of the bytes it gives: whether that is heard, as append() is. */
  appendAction(action: AppendAction): boolean {
    const { appended, download } = this;
    if (!appended || download) {
      return false;
    }

    if (action === "endSequence") {
      if (this.appending) {
        this.wake();
        appended.finish();
        this.pictures.more();
      }
    } else {
      appended.reset(action === "resetBegin");
      this.parted = true;
      this.sound?.part(appended.last);
    }

    return true;
  }

  /** Nothing plays any more; the last picture stays. */
  close(): void {
    if (this.holding) {
      // Looked at once more, for the player to forget it.
      this.wake();
    }

    this.leave();
    this.pictures.close();
    this.restart({ index: 0, time: 0 });
    this.state = "idle";
    this.playedBefore = null;
    this.shownAt.length = 0;
    this.rate = 0;
  }

  /** close(), and the last picture goes as well. */
  dispose(): void {
    this.close();
    this.pictures.clear(false);
  }

  /** Closed with nothing more told, not of the file's codecs either: its SWF or its player is gone, or AVM1's close(). */
  end(): void {
    this.close();
    this.queue = [];
    this.video = null;
    this.audio = null;
  }

  pause(): void {
    if (this.state !== "idle") {
      this.paused = true;
      this.sound?.pause();
      this.start("Pause.Notify", "Pausing", this.appending);
    }
  }

  resume(): void {
    if (this.state === "idle") {
      return;
    }

    this.wake();
    this.paused = false;
    if (this.state === "playing") {
      this.sound?.play();
    }

    this.start("Unpause.Notify", "Unpausing", this.appending);
  }

  /** What is told in the call that starts it, to a SWF that hears of it: of the pauses of bytes a script gives each does. */
  private start(code: string, description: string, always = false): void {
    if (always || this.listener.version >= ALL_TOLD) {
      this.listener.status(code, "status", { description });
    }
  }

  togglePause(): void {
    if (this.paused) {
      this.resume();
    } else {
      this.pause();
    }
  }

  /** Go on from the key frame at or after `seconds`, at the next look. */
  seek(seconds: number): void {
    const { state, feed } = this;
    if (state === "idle" || (state === "dead" && feed?.state !== "plays")) {
      return;
    }

    const target = Math.round(seconds * 1000);
    if (this.appending) {
      this.wake();
      this.seeks.push(seconds);
      if (target >= 0) {
        this.queue = [];
        this.rest = null;
        this.playedBefore ??= this.played;
        this.empty(this.appended as AppendedFeed, true);
        this.startSeek(target);
      }

      return;
    }

    if (!(target >= 0)) {
      this.listener.status("Seek.Failed", "status", {});
      return;
    }

    this.wake();
    // What is still to be told is of where it was.
    if (this.queue.length > 0 && this.starting) {
      // By a handler of its start: as one before that.
      this.starting = false;
      this.begun = false;
    }

    this.queue = [];
    this.rest = null;
    this.target = target;
    this.sound?.pause();
    this.startSeek(target);
  }

  private startSeek(target: number): void {
    this.start("SeekStart.Notify", `Start Seeking ${target}`);
  }

  /** Nothing of `appended` is left to play: the next bytes are taken at once, or where `shut` after a reset. */
  private empty(appended: AppendedFeed, shut: boolean): void {
    appended.clear(shut);
    this.fullFirst = false;
    this.restart({ index: appended.next, time: 0 });
    this.awaits();
    if (this.sounded) {
      // A part without sound plays out after a seek, too.
      this.sound = this.newSound();
    }
  }

  /** The bytes of `appended` go on after the end was told. */
  private goOn(appended: AppendedFeed): void {
    appended.reopen();
    this.queue.push(...(this.rest?.events ?? []));
    this.rest = null;
    this.sounded = false;
    this.restart({ index: this.next, time: this.played }, true);
    this.awaits();
  }

  /** The next sound, or the next picture that shows, tells the time to go on from. */
  private awaits(): void {
    this.state = "buffering";
    this.adrift = true;
  }

  /** The time played, in seconds: whole ms, as Flash counts them. */
  get time(): number {
    return Math.round(this.playedBefore ?? this.played) / 1000;
  }

  /** How much is read ahead of it, in seconds. */
  get bufferLength(): number {
    return this.target === null ? Math.max(0, this.ahead) / 1000 : 0;
  }

  get bufferTime(): number {
    return this.buffer / 1000;
  }

  set bufferTime(seconds: number) {
    // Whole ms in 32 bits, the most of them for what is no number.
    const ms = Number.isNaN(seconds) ? 0xffffffff : Math.trunc(seconds * 1000);
    this.buffer = Math.max(LEAST_BUFFER, Math.min(ms, 0xffffffff));
  }

  get bytesLoaded(): number {
    return this.download?.loaded ?? 0;
  }

  /** 0xffffffff until the file's length is known. */
  get bytesTotal(): number {
    return this.download?.total ?? 0;
  }

  /** FLV's number for what its pictures are in, and for its sound; Flash's own for none. */
  get videoCodec(): number {
    return (this.video && VIDEO_NUMBERS[this.video]) ?? NO_VIDEO;
  }

  get soundCodec(): number {
    return (this.audio && SOUND_NUMBERS[this.audio]) ?? NO_SOUND;
  }

  /** The pictures shown a second, over the last one: 0 for the first half of it, and at the end as it was. */
  get currentFPS(): number {
    return this.rate;
  }

  get decodedFrames(): number {
    return this.pictures.shown;
  }

  /** What NetStreamInfo tells of a file: lengths in seconds, sizes in bytes. */
  get info(): {
    /** The file that plays, null for none. */
    url: string | null;
    bytesPerSecond: number;
    droppedFrames: number;
    sound: { length: number; bytes: number };
    video: { length: number; bytes: number };
  } {
    const left = ({ from, bytes }: { from: number; bytes: number }, last: number) => ({
      length: Math.max(0, last - Math.min(from, last)) / 1000 || 0,
      bytes,
    });
    return {
      url: this.download?.url ?? null,
      bytesPerSecond: this.feed?.rate(this.next) ?? 0,
      droppedFrames: this.pictures.dropped,
      sound: left(this.sound?.buffered ?? { from: Number.NaN, bytes: 0 }, this.soundRead),
      video: left(this.pictures.buffered, this.frameRead),
    };
  }

  /** Whether it has played nothing yet, or was closed. */
  get idle(): boolean {
    return this.state === "idle";
  }

  /** Whether nothing happens until it is asked for something: it need not be looked at. */
  get resting(): boolean {
    if (this.target !== null || this.rest || this.unplayable || this.state === "opening") {
      return false;
    }

    if (this.pictures.behind || this.seeking || this.seeks.length > 0 || this.again) {
      return false;
    }

    if (this.state !== "buffering" && this.state !== "playing") {
      return true;
    }

    const { feed } = this;
    if (this.appending) {
      // Until the script gives more, or says that there is none.
      const ends = feed?.end === "whole" && !this.flushed;
      const stands = this.state === "buffering" || this.paused || this.ahead <= 0;
      return stands && !ends && !this.preparing;
    }

    const last = !feed?.packet(this.next);
    if (!feed || feed.end === null) {
      return false;
    }

    const read = last || !!this.sound?.silenced;
    if (this.paused && this.state === "playing") {
      return read || this.ahead >= readAhead(this.buffer);
    }

    // The end of a file cut short, or of what was read before the mixer stopped the sound.
    return read && !this.flushed && (this.state === "buffering" || this.ahead <= 0);
  }

  /** Whether it holds what its SWF's end must free, though it rests. */
  get holding(): boolean {
    return this.pictures.decoding || !!this.sound?.decoding;
  }

  /** The player looks at it, between frames, at `now` by its clock. */
  look(now: number): void {
    const passed = Math.max(0, now - this.looked);
    this.looked = now;
    this.again = false;
    // Nothing goes on while a decoder loads: the first picture and sound would be lost.
    if (this.preparing > 0) {
      return;
    }

    if (this.state === "opening") {
      this.open(this.download as Download);
    }

    if (this.target !== null && this.state !== "opening") {
      this.goTo(this.target);
    }

    for (const seekPoint of this.seeks.splice(0)) {
      this.status("Seek.Notify", "status", { seekPoint });
    }

    if (this.state === "buffering" || this.state === "playing") {
      this.run(passed, this.feed as Feed);
    } else if (this.pictures.behind) {
      this.show();
    } else if (this.rest && now >= this.rest.from) {
      this.queue.push(...this.rest.events);
      this.rest = null;
    }

    this.tell();
    this.starting &&= this.held;
    // From here on only a seek plays, from a key frame, for which there are new decoders, or
    // what a script gives after the end it told.
    const over = this.state === "ended" || this.state === "dead";
    if (over && this.target === null && !this.pictures.behind) {
      this.pictures.rest(this.appending && this.state === "ended");
      this.sound?.rest();
    } else if (this.paused || this.resting) {
      this.pictures.keep();
    }

    if (this.appending) {
      this.appended?.release(this.pictures.needed(this.next));
    }

    if (!this.host.live) {
      this.again ||= this.pictures.opening;
      // A frame as long as the last one again may pass, or somewhat more.
      const ready = this.pictures.ready(this.played + Math.max(LEAST_BUFFER, 2 * passed));
      if (ready) {
        this.host.track(ready);
      }
    }
  }

  /** What plays, null for nothing that is known. */
  private get feed(): Feed | null {
    return this.appending ? this.appended : (this.download?.feed ?? null);
  }

  /** Whether the start waits for the first picture, which is still being decoded. */
  private get held(): boolean {
    return this.fullFirst && this.state === "buffering" && this.pictures.opening;
  }

  /** All this look has to tell. A handler may close it, which takes nothing back, or have it play or seek, which does. */
  private tell(): void {
    const { queue } = this;
    let told = 0;
    try {
      while (told < queue.length && this.queue === queue) {
        queue[told++]();
      }
    } finally {
      // Cut once: a file may have a hundred thousand script tags due together.
      queue.splice(0, told);
    }
  }

  /** The time of the last frame or sound read, the later one, in ms. */
  private get lastRead(): number {
    return Math.max(this.frameRead, this.soundRead);
  }

  /** How much is read ahead of the time played, in ms. */
  private get ahead(): number {
    return this.lastRead === NONE ? 0 : this.lastRead - this.played;
  }

  /** Whether there is enough to play; `flushed`: the file's end was read. */
  private fills(flushed: boolean): boolean {
    return flushed || (this.lastRead !== NONE && this.ahead >= this.buffer);
  }

  private status(
    code: string,
    level: "status" | "error" = "status",
    more: Readonly<Record<string, unknown>> = {},
  ): void {
    this.queue.push(() => this.listener.status(code, level, more));
  }

  /** Play.Stop is due, in an older SWF with one more Buffer.Flush before it. */
  private stops(): void {
    if (this.listener.version < ONE_FLUSH) {
      this.status("Buffer.Flush");
    }

    this.status("Play.Stop");
  }

  /** It is to be looked at. What went by while it stood still does not count, but what it has played since its last look does. */
  private wake(): void {
    if (this.paused || this.resting) {
      this.looked = this.host.now();
    }

    this.host.wake(this);
  }

  /** What plays is let go of, but for the picture. */
  private leave(): void {
    this.dropSound();
    this.sounded = false;
    this.download?.drop();
    this.download = null;
    this.appending = false;
    this.appended?.clear(false);
    this.scripts.length = 0;
    this.target = null;
    this.seeks.length = 0;
    this.rest = null;
    this.unplayable = false;
    this.soundCodecRead = null;
    this.met.clear();
    this.told.clear();
  }

  /** Playing goes on from `place`: nothing read before counts, but for the picture where that `goesOn`. */
  private restart({ index, time }: Pick<Place, "index" | "time">, goesOn = false): void {
    this.next = index;
    this.played = time;
    this.flushed = false;
    this.frameRead = NONE;
    this.soundRead = NONE;
    this.scripts.length = 0;
    this.adrift = false;
    this.lost = false;
    this.seeking = false;
    this.soundOut = 0;
    this.parted = false;
    this.alone = false;
    this.dropSound();
    this.soundSetup = this.feed?.setupBefore("aac", index) ?? null;
    if (goesOn) {
      this.pictures.goOn(index);
    } else {
      this.pictures.restart(index);
    }
  }

  private dropSound(): void {
    this.sound?.close();
    this.sound = null;
  }

  /** A piece of `download` came, or its end: what its codecs need is loaded before it is played. */
  private came(download: Download): void {
    const { feed } = download;
    if (!feed) {
      return;
    }

    const { video, sound } = feed;
    if (video) {
      this.meetVideo(video, feed, this.next);
    }

    if (sound) {
      this.meetSound(sound);
    }

    // Not at the next look: that one waits for the first picture, and asks for nothing.
    this.pictures.more();
  }

  /** `codec` is what decodes the pictures of `feed` from `index` on. */
  private meetVideo(codec: VideoCodec, feed: Feed, index: number): void {
    if (this.met.has(codec)) {
      return;
    }

    this.met.add(codec);
    this.video ??= codec;
    const { codecs, live } = this.host;
    if (codec === "h264" && decodesH264(codecs)) {
      this.pictures.decodeH264(codecs, feed, index, live, (reason) =>
        this.undecoded("H.264", reason, "its pictures are not shown"),
      );
    } else if (codec === "h264") {
      this.undecoded("H.264", NO_CODECS, "its pictures are not shown");
    } else if (playsVideo(codec)) {
      this.prepare(prepareVideo());
    } else {
      this.gap(codec, "it does not play");
    }
  }

  private meetSound(codec: SoundCodec): void {
    if (this.met.has(codec)) {
      return;
    }

    this.met.add(codec);
    this.audio ??= codec;
    const { sounds, codecs } = this.host;
    if (!playsSound(codec)) {
      this.gap(codec, "its sound is not heard");
    } else if (codec === "aac" && sounds.audio && !decodesAac(codecs)) {
      this.undecoded("AAC", NO_CODECS, "its sound is not heard");
    } else if (codec === "mp3" && sounds.audio) {
      this.prepare(prepareMp3());
    }
  }

  /** Nothing goes on until `task`, which loads a decoder, is done. */
  private prepare(task: Promise<void>): void {
    this.preparing++;
    this.host.track(
      task.then(() => {
        this.preparing--;
      }),
    );
  }

  private gap(codec: string, result: string): void {
    const name = CODEC_NAMES[codec] ?? "a codec FLV does not have";
    this.host.warn(`swf2es: a NetStream's file is in ${name}, not supported yet: ${result}`);
  }

  /** Nothing here decodes `codec`, for `reason`: told once a file, though each seek has a decoder of its own. */
  private undecoded(codec: "H.264" | "AAC", reason: string, result: string): void {
    if (this.told.has(codec)) {
      return;
    }

    this.told.add(codec);
    this.host.warn(`swf2es: a NetStream's file is in ${codec}, and ${result}: ${reason}`);
  }

  private open(download: Download): void {
    const { verdict } = download;
    const stops = download.isError && this.listener.version >= ERROR_STOPS;
    // An older SWF is told of an error's short body as of any other.
    switch (verdict === "empty" && download.isError && !stops ? "missing" : verdict) {
      case "waits":
        return;
      case "plays":
        this.state = "buffering";
        this.fullFirst = download.feed?.end !== null;
        if (download.feed?.indexed) {
          // A seek asked for before there was an index goes nowhere.
          this.target = null;
        }

        this.starting = this.fullFirst && this.target === null;
        this.status("Play.Start");
        return;
      case "missing":
        this.status("Play.StreamNotFound", "error");
        break;
      case "broken":
        this.status("Play.FileStructureInvalid");
        break;
      case "unplayable":
        this.status("Play.NoSupportedTrackFound");
        break;
      case "empty":
        break;
    }

    this.state = "dead";
    this.target = null;
    this.host.warn(download.warning);
    if (stops) {
      this.stops();
      this.status("Buffer.Flush");
    }

    download.drop();
  }

  private goTo(target: number): void {
    this.target = null;
    if (this.starting) {
      // Flash has told the rest by now: here the first picture is still being decoded.
      this.starting = false;
      if (this.fills(this.flushed)) {
        this.begun = true;
        this.status("Buffer.Full");
      }

      this.callDue(this.played);
    }

    const { begun } = this;
    const feed = this.feed as Feed;
    const place = feed.seek(target);
    if (place) {
      this.status("Seek.Notify");
      this.restart(place);
      this.state = "buffering";
      this.fullFirst = false;
      this.seeking = begun && place.complete;
      this.arrive(feed);
      return;
    }

    this.status("Seek.InvalidTime", "error", { details: `${feed.lastKey / 1000}` });
    if (feed.end !== null) {
      // The seek before it may still have waited for its picture.
      this.seeking = false;
      if (this.state !== "dead") {
        this.state = "dead";
        this.stops();
        this.status("Buffer.Flush");
      }
    } else {
      this.state = "buffering";
      if (begun && !feed.indexed) {
        // On from what comes next.
        let index = this.next;
        while (feed.packet(index)) {
          index++;
        }

        this.restart({ index, time: this.played });
        this.pictures.restart(index, true);
        this.adrift = true;
        this.lost = true;
      }
    }
  }

  /** The first picture after a seek, and the seek's end with it, once it has come and is decoded. */
  private arrive(feed: Feed): void {
    const waits = () => feed.video !== null && this.pictures.waitsForKey && !this.unplayable;
    for (let packet = feed.packet(this.next); packet && waits(); packet = feed.packet(this.next)) {
      this.next++;
      this.take(packet, feed);
    }

    if (this.pictures.opening || waits()) {
      return;
    }

    this.show();
    if (this.seeking) {
      this.seeking = false;
      this.status("Seek.Complete", "status", COMPLETE);
    }
  }

  /** Buffering or playing, `passed` ms after the last look. */
  private run(passed: number, feed: Feed): void {
    if (this.unplayable) {
      this.status("Play.Failed");
      this.status("Play.Stop");
      this.close();
      return;
    }

    if (this.state === "playing" && !this.paused) {
      this.move(passed);
    }

    // The end of the file fills the buffer as well, a look after it was read.
    const { flushed } = this;
    if (!this.appending) {
      this.read(passed, feed);
    }

    // A decoder that answers later is waited for, as a buffer that fills.
    const { opening } = this.pictures;
    if (this.held) {
      return;
    }

    if (this.state === "buffering") {
      if (!this.fullFirst) {
        this.callDue(this.played);
      }

      if (this.seeking) {
        this.arrive(feed);
      }

      // What a script says is the end is told after Buffer.Full.
      if (this.fills(flushed || (this.appending && feed.end === "whole")) && !opening) {
        this.state = "playing";
        this.begun = true;
        this.playedBefore = null;
        this.status("Buffer.Full");
        if (!this.paused) {
          this.sound?.play();
        }
      }
    }

    if (this.appending && this.state === "playing") {
      this.flush(feed);
    }

    this.callDue(this.played);
    this.show();
    if (this.state === "playing" && !this.paused) {
      this.endOrDry(feed);
    }

    if (this.state === "buffering") {
      this.sound?.pause();
    }
  }

  /** The time moves on: by the sound while there is any, else by the player's clock. */
  private move(passed: number): void {
    const from = this.played;
    const { sound } = this;
    const heard = sound?.advance(passed) ?? Number.NaN;
    let to = heard;
    if (Number.isNaN(heard)) {
      to = from + passed;
      const next = this.pictures.next(from);
      if (next - from >= LONGEST_WAIT) {
        to = next;
      }

      if (sound && this.flushed && sound.left <= 0) {
        // Flash looks once, a second after the sound's end, whether little is left.
        const out = this.soundOut;
        this.soundOut += passed;
        if (out < SOUND_TAIL && this.soundOut >= SOUND_TAIL && this.lastRead - to < SOUND_TAIL) {
          to = this.lastRead;
        }
      }
    }

    this.played = Math.max(from, Math.min(to, this.lastRead));
    // Past a hole there may be too little read to go on.
    const jumped = this.played - from - passed > LEAST_BUFFER;
    if (jumped && !this.flushed && this.ahead < this.buffer + READ) {
      this.state = "buffering";
      this.status("Buffer.Empty");
    }
  }

  /** The reader's turn: to bufferTime at once where that is waited for, else a little further ahead. */
  private read(passed: number, feed: Feed): void {
    // The mixer's stop holds the reader as well.
    if (this.sound?.silenced) {
      return;
    }

    let packet = feed.packet(this.next);
    const takeIt = (due: MediaPacket) => {
      this.next++;
      this.take(due, feed);
      packet = feed.packet(this.next);
    };
    if (this.state === "buffering") {
      while (packet && this.ahead < this.buffer) {
        takeIt(packet);
      }
    } else {
      // Of a file with sound it is the sound that is kept ready: where that has a hole or is
      // over, all is read up to the next of it, at once.
      const ready = () => (this.sound ? this.sound.left : this.ahead);
      let step = READ * Math.max(1, passed / LOOK);
      while (packet && step > 0 && ready() < readAhead(this.buffer)) {
        const { sound } = this;
        const before = ready();
        takeIt(packet);
        // The first sound changes what is counted.
        step -= sound === this.sound ? Math.max(0, ready() - before) : 0;
      }
    }

    if (!packet && this.next > 0) {
      this.flush(feed);
    }
  }

  /** All of `feed` was read: told once it has ended. */
  private flush(feed: Feed): void {
    if (feed.end === "whole" && !this.flushed) {
      this.flushed = true;
      this.sound?.finish(!this.appending);
      this.status("Buffer.Flush");
    }
  }

  private take(packet: MediaPacket, feed: Feed): void {
    switch (packet.type) {
      case "video":
        this.meetVideo(packet.codec, feed, this.next - 1);
        this.takeFrame(packet);
        break;
      case "sound":
        this.audio ??= packet.codec;
        if (packet.codec === "mp3" || packet.codec === this.soundCodecRead) {
          // Of one in a codec of its own nothing is said: a damaged tag is as good as in any.
          this.meetSound(packet.codec);
        }

        this.soundCodecRead = packet.codec;
        this.alone ||= this.parted;
        this.parted = false;
        this.place(packet.time);
        this.soundRead = packet.time;
        if (playsSound(packet.codec)) {
          this.takeSound(packet);
        }

        break;
      case "script":
        this.scripts.push(packet);
        this.source.declared = sizeOf(packet.data) ?? this.source.declared;
        break;
      case "info":
        this.scripts.push(packet);
        this.source.declared = packet.size ?? this.source.declared;
        break;
      case "end":
        this.frameRead = packet.time;
        break;
      case "setup":
        if (packet.codec === "aac") {
          this.soundSetup = packet.description;
        }

        break;
    }
  }

  private takeFrame(packet: VideoPacket): void {
    if (!playsVideo(packet.codec)) {
      this.unplayable = true;
    } else if (this.pictures.waitsForKey && !packet.key) {
      return;
    } else {
      this.pictures.append(packet, this.next - 1);
    }

    this.parted = false;
    this.alone = false;
    this.place(packet.time);
    this.frameRead = packet.time;
    this.sound?.cover(packet.time);
    if (this.lost) {
      this.lost = false;
      this.status("Seek.Complete", "status", COMPLETE);
    }
  }

  /** A packet of `time` was read: the time to go on from, where a seek went too far. */
  private place(time: number): void {
    if (this.adrift) {
      this.adrift = false;
      this.played = time;
      // Nothing is silent before it.
      this.sound?.part(time);
    }
  }

  /** The picture due, once what is told before it is: a script called at its time finds the one before. */
  private show(): void {
    const { played } = this;
    this.queue.push(() => {
      this.pictures.show(played);
      this.measure();
    });
  }

  private newSound(): StreamSound {
    const { sounds, live, codecs } = this.host;
    return new StreamSound(sounds, live, this.mix, codecs, (reason) =>
      this.undecoded("AAC", reason, "its sound is not heard"),
    );
  }

  private takeSound(packet: SoundPacket): void {
    this.sounded = true;
    if (!this.sound) {
      this.sound = this.newSound();
      if (this.state === "playing" && !this.paused) {
        this.sound.play();
      }
    }

    this.sound.append(packet, this.soundSetup);
  }

  /** What is due for the client by `time`, in the file's order. */
  private callDue(time: number): void {
    const { scripts } = this;
    let due = 0;
    for (; due < scripts.length && scripts[due].time <= time; due++) {
      const packet = scripts[due];
      const { time: at } = packet;
      if (packet.type === "info") {
        this.queue.push(() => this.listener.info(packet.handler, packet.value(), at));
        continue;
      }

      const { data } = packet;
      const handler = handlerOf(data);
      if (handler !== null) {
        this.queue.push(() => this.listener.script(handler, data, at));
      }
    }

    scripts.splice(0, due);
  }

  private endOrDry(feed: Feed): void {
    if (this.flushed) {
      if (this.played >= this.lastRead || (this.appending && this.lacksOne)) {
        this.finish(feed);
      }

      return;
    }

    // Of a file cut inside a tag all is played, and nothing comes after Buffer.Empty; an
    // encrypted one, and one whose sound the mixer stopped, stand still and tell nothing.
    const read = !feed.packet(this.next) && (this.appending || !this.sound?.silenced);
    if (read && this.ahead <= (feed.end === null ? DRY : 0)) {
      if (feed.end === "closed") {
        // Only a seek plays from here on, with a sound of its own.
        this.sound?.leaveOff();
        this.sound = null;
      } else {
        this.state = "buffering";
        this.status("Buffer.Empty");
      }
    }
  }

  /**
   * Whether its sound or its pictures are over, where it had both: a script's
   * bytes end with the first of them, or a second after the pictures where
   * the last part has none.
   */
  private get lacksOne(): boolean {
    const { sound, frameRead } = this;
    const end = frameRead + (this.alone ? SOUND_END : 0);
    return sound !== null && frameRead !== NONE && (sound.left <= 0 || this.played >= end);
  }

  private finish(feed: Feed): void {
    this.state = "ended";
    this.seeking = false;
    const last = this.scripts[this.scripts.length - 1]?.time ?? this.played;
    this.callDue(Number.POSITIVE_INFINITY);
    const full = () => this.listener.status("Buffer.Full", "status", {});
    const empty = () => this.listener.status("Buffer.Empty", "status", {});
    if (this.appending) {
      this.finishAppended(feed, full, empty);
      return;
    }

    this.sound?.leaveOff();
    this.played = Math.max(this.played, last);
    this.stops();
    const complete = () => {
      if (this.listener.version >= ALL_TOLD) {
        this.listener.complete();
      }
    };
    if (!feed.video) {
      this.rest = { from: this.looked + SOUND_END, events: [complete, empty] };
    } else {
      this.queue.push(complete);
      const sounded = this.sound !== null && this.soundOut <= LONG_TAIL;
      this.rest = { from: this.looked, events: sounded ? [empty] : [full, empty] };
    }
  }

  /** The end of what a script gave: its time is the last there is, whatever of it was left out. */
  private finishAppended(feed: Feed, full: () => void, empty: () => void): void {
    const { sound, lastRead } = this;
    if (lastRead === NONE) {
      return;
    }

    if (sound && sound.left > LEAST_BUFFER) {
      sound.close();
    } else {
      sound?.leaveOff();
    }

    this.sound = null;
    this.played = Math.max(this.played, lastRead);
    const from = this.looked + (feed.video ? 0 : SOUND_END);
    this.rest = { from, events: sound || !feed.video ? [empty] : [full, empty] };
  }

  private pictured(resized: boolean): void {
    this.playedBefore = null;
    this.shownAt.push(this.looked);
    if (Number.isNaN(this.firstShown)) {
      this.firstShown = this.looked;
    }

    if (resized) {
      this.listener.status("Video.DimensionChange", "status", {});
    }
  }

  private measure(): void {
    if (this.paused || this.state !== "playing") {
      return;
    }

    const { shownAt, looked } = this;
    while (shownAt.length > 0 && shownAt[0] <= looked - 1000) {
      shownAt.shift();
    }

    const span = Math.min(1000, looked - this.firstShown);
    if (span >= 500) {
      this.rate = (shownAt.length * 1000) / span;
    }
  }
}
