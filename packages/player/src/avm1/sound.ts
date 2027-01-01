// An AVM1 movie's sound, what Sound and the timeline's sounds play by: the
// transforms Sound gives clips and the movie, each sound decoded once for
// the device, and the Sounds whose sound ended, whose onSoundComplete runs
// after the frame's actions.
// Sound's state follows Ruffle's (https://github.com/ruffle-rs/ruffle): MIT
// OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { avm1 } from "@swf2es/runtime";
import { type DisplayObject, MovieClip } from "../display/display.js";
import type { Library, SoundCharacter } from "../display/timeline.js";
import type { FetchResult } from "../hosts.js";
import { prepareArriving } from "../media/arriving-sound.js";
import type { AudioHost, DecodedSound } from "../media/audio.js";
import {
  type SharedMixer,
  type SoundHost,
  stopTimelineSounds,
  updateMixes,
} from "../media/sounds.js";
import type { Pieces } from "../pieces.js";
import type { Avm1 } from "./avm1.js";
import { targetOf } from "./clip-native.js";
import type { SoundClassHost } from "./globals/Sound.js";
import { NO_ARGS } from "./queue.js";
import {
  type Avm1SoundTransform,
  FULL,
  mixOfTransform,
  transformOfMix,
} from "./sound-transform.js";

/** Whether `sound` is of `library`'s SWF: its own, or one it imported, or one of a SWF it imported from. */
function ownsSound(library: Library, sound: SoundCharacter): boolean {
  if (library.characters.get(sound.id) === sound) {
    return true;
  }

  for (const from of library.origins?.values() ?? []) {
    if (from.characters.get(sound.id) === sound) {
      return true;
    }
  }

  return false;
}

/** The movie's sounds, as Sound and the timeline's sounds see them. */
export class Avm1Sounds implements SoundClassHost {
  /** What the timeline's sounds, and Sound's, play by. */
  readonly sounds: SoundHost;
  /** The frames played, which the timeline's sounds count by. */
  frames = 0;
  /** Each sound decoded once for the device. */
  private readonly decodes = new WeakMap<SoundCharacter, Promise<DecodedSound>>();
  /** The transforms Sound gave clips, and the global one. */
  private readonly soundTransforms = new WeakMap<DisplayObject, Avm1SoundTransform>();
  private globalSoundTransform: Avm1SoundTransform = FULL;
  /** The Sounds whose sound ended, for their onSoundComplete after the frame's actions. */
  private completed: avm1.Avm1Object[] = [];

  constructor(
    private readonly movie: Avm1,
    readonly audio: AudioHost | null,
    /** The AS3 player's mixer, for a movie a Loader loaded: the global transform and stop are its. */
    private readonly shared: SharedMixer | null = null,
  ) {
    const media = this;
    this.sounds = {
      get audio() {
        return media.audio;
      },
      get now() {
        return movie.timers.now();
      },
      get frames() {
        return media.frames;
      },
      get opening() {
        return !media.loaded && media.frames === 0;
      },
      get playRate() {
        return movie.playRate;
      },
      soundClip: (character) => this.soundClip(character),
      ownMix: (d) => {
        const t = this.soundTransforms.get(d);
        return t === undefined ? undefined : mixOfTransform(t);
      },
      get mixer() {
        return media.shared === null
          ? mixOfTransform(media.globalSoundTransform)
          : media.shared.mix;
      },
      updateMicrophones: () => movie.capture.updateMixes(),
      scriptSounds: () => (this.shared === null ? 0 : this.shared.otherSounds(this.sounds)),
      movieOf: (owner, character) => this.movieOf(owner, character),
    };
  }

  /**
   * The loaded movie that `character`, playing on `owner`, goes with, by the
   * clip it fills: the nearest at or above `owner` whose own library has it.
   * Flash stops such a sound, none completing, as that movie is removed or
   * unloaded, though the movie removed or replaced `owner` before, until
   * when the sound plays on (Flash Player 32). A sound of another movie
   * plays on then too, as the parent's Sound on the clip a load fills does
   * in adl.
   */
  private movieOf(owner: DisplayObject, character: SoundCharacter): DisplayObject | null {
    for (let o: DisplayObject | null = owner; o !== null; o = o.parent) {
      const library = o instanceof MovieClip ? this.movie.contents.of(o)?.library : undefined;
      if (library && ownsSound(library, character)) {
        return o;
      }
    }

    return null;
  }

  atPath(path: string, version: number): DisplayObject | null {
    if (path === "") {
      return null;
    }

    // `_levelN` from that level; the rest as any target path is, a variable too.
    const movie = this.movie;
    const dot = path.indexOf(".");
    const level = movie.levels.atPath(dot < 0 ? path : path.slice(0, dot));
    if (level === null) {
      return movie.resolve(path, version);
    }

    return dot < 0 ? level : targetOf(movie, level, path.slice(dot + 1), version);
  }

  namedByAs3Path(value: avm1.Value): boolean {
    const movie = this.movie;
    const d = value instanceof avm1.Avm1Object ? value.display?.target : undefined;
    return (
      movie.hosted &&
      d instanceof MovieClip &&
      d !== movie.root &&
      Boolean(movie.contents.of(d)?.library)
    );
  }

  mainCode(): boolean {
    // swfOf(null) is the main movie's.
    return this.movie.currentSwf() === this.movie.swfOf(null);
  }

  /**
   * The sound `name` finds, any case, as attachSound does: from the owner's SWF, a clip emptied
   * by unloadMovie its parent's (adl); for the global Sound, from level 0's, whichever SWF's code
   * asks (Flash Player 32's projector), or none in a movie an AS3 Loader holds (adl), which has
   * no level for it. Flash finds the name as attachMovie does, but takes the id it finds to the
   * owner's own SWF: a sound that SWF exports or imports by name, none it imports nameless, or
   * whatever sound of its own has that id there (Flash Player 32's projector and adl).
   */
  exportedSound(name: string, owner: DisplayObject | null): SoundCharacter | null {
    const movie = this.movie;
    if (owner === null && movie.hosted) {
      return null;
    }

    let d = owner;
    while (d instanceof MovieClip && d.parent !== null && movie.contents.of(d)?.library === null) {
      d = d.parent;
    }

    const swf = movie.swfOf(d);
    const found = swf.lookup(name);
    const character = found === null ? undefined : swf.library?.characters.get(found.id);
    return character?.type === "sound" ? character : null;
  }

  soundTransform(d: DisplayObject | null): Avm1SoundTransform {
    if (d !== null) {
      return this.soundTransforms.get(d) ?? FULL;
    }

    return this.shared === null ? this.globalSoundTransform : transformOfMix(this.shared.mix);
  }

  /** Whether an AS3 Loader loaded the movie, whose sounds play under that player's mixer. */
  get loaded(): boolean {
    return this.shared !== null;
  }

  setSoundTransform(d: DisplayObject | null, transform: Avm1SoundTransform): void {
    if (d !== null) {
      this.soundTransforms.set(d, transform);
    } else if (this.shared !== null) {
      // SoundMixer's, which updates every movie's sounds and AS3's.
      this.shared.mix = mixOfTransform(transform);
      return;
    } else {
      this.globalSoundTransform = transform;
    }

    updateMixes(this.sounds);
  }

  /** The global Sound's stop: the player's every sound for a loaded movie, as SoundMixer.stopAll. */
  stopAll(): void {
    if (this.shared === null) {
      stopTimelineSounds(this.sounds, !this.sounds.opening);
    } else {
      this.shared.stopAll();
    }
  }

  get soundBufferTime(): number {
    return this.movie.soundBufferTime;
  }

  /** A sound asked for as a loaded movie is, its device and decoder made ready as it comes. */
  requestSound(
    url: string,
    signal: AbortSignal,
    pieces: Pieces,
    deliver: (result: FetchResult) => void,
  ): void {
    this.audio?.warm?.();
    prepareArriving();
    const net = this.movie.net;
    const request = { url, method: "GET" as const, headers: [], body: null };
    net.after(net.request(request, "content", signal, pieces), deliver);
  }

  callback(o: avm1.Avm1Object, name: string, args: avm1.Value[]): void {
    this.movie.callback(o, name, args);
  }

  /** A Sound's sound has ended: its onSoundComplete runs once the frame's actions have. */
  complete(o: avm1.Avm1Object): void {
    this.completed.push(o);
  }

  /**
   * Each ended Sound's onSoundComplete, in the root's activation: whether any
   * ran. One that a script stored and no property holds any more hears
   * nothing, as Flash, which counts references, has freed it by then: a
   * movie that keeps its Sounds by name may so replace one as it plays
   * (Flash Player 32).
   */
  soundsCompleted(): boolean {
    const completed = this.completed;
    this.completed = [];
    const movie = this.movie;
    const root = movie.root as MovieClip | null;
    if (completed.length === 0 || root === null) {
      return false;
    }

    const cx = movie.activationOf(root);
    for (const o of completed) {
      if (cx !== null && !movie.halted && !avm1.dropped(o)) {
        movie.callbacks.unqueued(() =>
          movie.rt.callMethod(cx, o, "onSoundComplete", NO_ARGS, movie.version),
        );
      }
    }

    return true;
  }

  soundClip(character: SoundCharacter): Promise<DecodedSound> | null {
    const audio = this.audio;
    if (audio === null) {
      return null;
    }

    let clip = this.decodes.get(character);
    if (clip === undefined) {
      clip = Promise.resolve().then(() => audio.decode(character.definition));
      this.decodes.set(character, clip);
    }

    return clip;
  }
}
