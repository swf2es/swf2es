// Sound, AS1 and AS2's, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/globals/sound.rs has it: MIT OR Apache-2.0, Copyright (c)
// 2018-2022 Ruffle LLC and Ruffle contributors. A Sound keeps its target
// as given and finds the clip again each time it is used: its transform is
// the clip's, which every sound under the clip plays by; with no target it
// is the global one, over every sound. The sounds it starts are the
// timeline's kind, held to the same 32 and stopped with them. One that
// loadSound has loaded for (loaded-sound.ts) is that sound's from then on:
// it starts and stops it alone, under a transform of its own, whatever
// becomes of its clip.
import { avm1 } from "@swf2es/runtime";
import type { DisplayObject } from "../../display/display.js";
import type { SoundCharacter } from "../../display/timeline.js";
import type { Id3 } from "../../media/id3.js";
import {
  type SoundHost,
  soundsOf,
  startScriptSound,
  stopSoundsOf,
  stopTimelineSound,
  type TimelineSound,
  updateMixes,
} from "../../media/sounds.js";
import { LoadedSound, type SoundLoadHost } from "../loaded-sound.js";
import type { Avm1SoundTransform } from "../sound-transform.js";

type Obj = avm1.Avm1Object;

/** What Sound reads of the movie. */
export interface SoundClassHost extends SoundLoadHost {
  readonly sounds: SoundHost;
  /**
   * The display object at a target path: one that begins `_levelN` from that level, one that
   * begins `_root` in a movie an AS3 Loader holds from its root, whatever `_root` the code
   * sees, any other from the code's target; a child or a variable at each name after the
   * first. Null for nothing, an empty path among it.
   */
  atPath(path: string, version: number): DisplayObject | null;
  /**
   * Whether `value` is a movie's root that a load filled, in a movie an AS3 Loader holds: Flash
   * names it by its path in the AS3 display list, `_level0.instance1…`, which only a loaded
   * movie's code can follow (adl).
   */
  namedByAs3Path(value: avm1.Value): boolean;
  /** Whether the code running now is the main movie's, which has no `_level0` to follow. */
  mainCode(): boolean;
  /**
   * The DefineSound ExportAssets named `name`, any case, in the library of `owner`'s movie, or,
   * for the global Sound's null, the code's; null for none.
   */
  exportedSound(name: string, owner: DisplayObject | null): SoundCharacter | null;
  /** `d`'s transform, the global one for null. */
  soundTransform(d: DisplayObject | null): Avm1SoundTransform;
  /** `d`'s transform, the global one for null, set: the sounds playing follow it. */
  setSoundTransform(d: DisplayObject | null, transform: Avm1SoundTransform): void;
  /** The global Sound's stop: every sound the movie plays under. */
  stopAll(): void;
  /** `o.onSoundComplete()`, as the frame's actions run. */
  complete(o: Obj): void;
  /** `o[name](...args)`, as a callback between frames runs it. */
  callback(o: Obj, name: string, args: avm1.Value[]): void;
}

interface State {
  /** The target as a path, a clip's too; undefined or null for the global sound. */
  target: string | null | undefined;
  /** Whether the target was a loaded root named by its AS3 path, as namedByAs3Path tells. */
  as3Path: boolean;
  checkPolicyFile: boolean;
  character: SoundCharacter | null;
  /** The ms attachSound found, rounded. */
  duration: number | undefined;
  /** What it last loaded, from then on what it plays and tells of, even one that failed. */
  loaded: LoadedSound | null;
  /** The sound it last started. */
  playing: TimelineSound | null;
  /** Where start began, in ms, for the position while it plays; for a stream, what goes before its own place. */
  offset: number;
  /** The position once it stopped or ended. */
  position: number;
}

const FIXED = avm1.DONT_ENUM | avm1.DONT_DELETE | avm1.READ_ONLY;

/**
 * A volume or pan as Windows' Flash Player 32 and AIR take it: a 32-bit
 * integer, wrapped, NaN 0. Ruffle's corpus (`sound`) expects another
 * player's, which saturates, NaN to -2^31: a game that sets its sounds'
 * volume from a setting not yet loaded, undefined, gets 0 from Flash.
 */
function int32(n: number): number {
  return n | 0;
}

/** loops as Rust's `as u16` casts it, at least 1. */
function loopsOf(n: number): number {
  return Math.max(1, Number.isNaN(n) ? 0 : Math.trunc(Math.max(0, Math.min(0xffff, n))));
}

/**
 * The pan as Flash gives it back from the left and right volumes (Ruffle's
 * `sound` test): it is neither's plain difference.
 */
function panOf(t: Avm1SoundTransform): number {
  return t.leftToLeft !== 100 ? 100 - Math.abs(t.leftToLeft) : Math.abs(t.rightToRight) - 100;
}

/** Each Sound's state, whichever set of builtins made it. */
const states = new WeakMap<Obj, State>();

/** `_global.Sound`. */
export function soundClass(realm: avm1.Realm, host: SoundClassHost): Obj {
  const h = host.sounds;
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self, args, v) => {
      // The target is made a path now, a clip's where its reference reaches ("" for a removed
      // clip's), another object's toString called once (the corpus's sound_owner_reference):
      // a clip renamed is found by its path, as a variable or a child. A movie's root that a
      // load filled is named by its AS3 path in a hosted movie, which the main movie's code
      // cannot follow and any loaded movie's can.
      const given = args.length > 0 ? args[0] : undefined;
      const target = given === undefined || given === null ? given : avm1.stringOf(given, v);
      states.set(self, {
        target,
        as3Path: host.namedByAs3Path(given),
        checkPolicyFile: false,
        character: null,
        duration: undefined,
        loaded: null,
        playing: null,
        offset: 0,
        position: 0,
      });
      avm1.trackHolders(self, realm.shared);
      return self;
    },
    () => undefined,
  );

  const global = (state: State) => state.target === undefined || state.target === null;
  // The clip a targeted Sound works on, null where the target names none.
  const owner = (state: State, v: number) => {
    if (global(state) || (state.as3Path && host.mainCode())) {
      return null;
    }

    return host.atPath(state.target as string, v);
  };
  const valid = (state: State, v: number) => global(state) || owner(state, v) !== null;
  // The transform it reads and sets: its clip's, or the global one; undefined for no clip. That
  // of what it loaded is the object's own.
  const transformOf = (state: State, v: number): Avm1SoundTransform | undefined => {
    if (state.loaded !== null) {
      return state.loaded.transform;
    }

    if (global(state)) {
      return host.soundTransform(null);
    }

    const d = owner(state, v);
    return d === null ? undefined : host.soundTransform(d);
  };
  const setTransform = (state: State, v: number, f: (t: Avm1SoundTransform) => void) => {
    if (state.loaded !== null) {
      state.loaded.transform = { ...state.loaded.transform };
      f(state.loaded.transform);
      updateMixes(h);
      return;
    }

    const g = global(state);
    const d = g ? null : owner(state, v);
    if (g || d !== null) {
      const t = { ...host.soundTransform(d) };
      f(t);
      host.setSoundTransform(d, t);
    }
  };
  // Where it plays: from its offset, each loop after the first from the offset again, as the
  // device loops it; where it was stopped, by whatever stopped it; the end once it ended.
  const positionOf = (state: State): number => {
    const playing = state.playing;
    if (playing === null || playing.endedAt !== null) {
      return state.position;
    }

    if (playing.arriving !== null) {
      const total = state.loaded?.duration ?? 0;
      const at = state.offset + playing.arriving.at;
      return Math.round(total > 0 ? Math.min(total, at) : at);
    }

    // What it attached plays on past a load, by its own length.
    const length = (playing.own === null ? state.duration : state.loaded?.duration) ?? 0;
    const elapsed = Math.max(0, (playing.stoppedAt ?? h.now) - playing.started);
    const loop = length - state.offset;
    return Math.round(state.offset + (loop > 0 && elapsed >= loop ? elapsed % loop : elapsed));
  };
  const method = (
    name: string,
    f: (state: State, args: avm1.Value[], v: number, self: Obj) => avm1.Value,
    flags = 0,
  ) =>
    proto.define(
      name,
      realm.method((self, args, v) => {
        const state = states.get(self);
        return state === undefined ? undefined : f(state, args, v, self);
      }),
      FIXED | flags,
    );
  const duration = (state: State, _: avm1.Value[], v: number) => {
    if (state.loaded !== null) {
      return Math.round(state.loaded.duration);
    }

    return valid(state, v) ? state.duration : undefined;
  };
  const position = (state: State, _: avm1.Value[], v: number) =>
    state.loaded !== null || (state.character !== null && valid(state, v))
      ? positionOf(state)
      : undefined;

  /** A new object each time, with no prototype, so that it traces as undefined, as Flash's does. */
  const id3 = (state: State, _: avm1.Value[], v: number) => {
    const tag: Id3 | null | undefined = state.loaded?.id3;
    if (!tag) {
      return undefined;
    }

    const o = new avm1.Avm1Object();
    for (const [name, value] of tag) {
      o.define(name, typeof value === "string" ? value : realm.newArray(value, v), 0);
    }

    return o;
  };
  // Sound.prototype has these from the movie's first sound attached or loaded, seen by for..in,
  // and once alone: one a script deletes does not come back (Flash Player 32).
  let propertiesAdded = false;
  const addProperties = () => {
    if (propertiesAdded) {
      return;
    }

    propertiesAdded = true;
    for (const [name, get] of [
      ["id3", id3],
      ["duration", duration],
      ["position", position],
    ] as const) {
      proto.define(name, undefined, 0).get = realm.method((self, args, v) => {
        const state = states.get(self);
        return state === undefined ? undefined : get(state, args, v);
      });
    }
  };

  method("getPan", (state, _, v) => {
    const t = transformOf(state, v);
    return t === undefined ? undefined : panOf(t);
  });
  // Surprisingly, lr is right to left and rl left to right (Ruffle).
  method("getTransform", (state, _, v) => {
    const t = transformOf(state, v);
    if (t === undefined) {
      return undefined;
    }

    const o = realm.newObject(v);
    avm1.set(o, "ll", t.leftToLeft, v);
    avm1.set(o, "lr", t.rightToLeft, v);
    avm1.set(o, "rr", t.rightToRight, v);
    avm1.set(o, "rl", t.leftToRight, v);
    return o;
  });
  method("getVolume", (state, _, v) => transformOf(state, v)?.volume);
  method("setPan", (state, args, v) => {
    const pan = int32(avm1.toNumber(args.length > 0 ? args[0] : 0, v));
    setTransform(state, v, (t) => {
      t.leftToLeft = pan >= 0 ? 100 - pan : 100;
      t.rightToRight = pan >= 0 ? 100 : 100 + pan;
      t.leftToRight = 0;
      t.rightToLeft = 0;
    });
    return undefined;
  });
  // Only the keys the object has of its own change, each wrapped to 32 bits.
  method("setTransform", (state, args, v) => {
    const o = args[0];
    setTransform(state, v, (t) => {
      if (!(o instanceof avm1.Avm1Object)) {
        return;
      }

      const own = (key: string) =>
        o.own(key, v) ? avm1.toNumber(avm1.get(o, key, v), v) | 0 : undefined;
      t.leftToLeft = own("ll") ?? t.leftToLeft;
      t.leftToRight = own("rl") ?? t.leftToRight;
      t.rightToLeft = own("lr") ?? t.rightToLeft;
      t.rightToRight = own("rr") ?? t.rightToRight;
    });
    return undefined;
  });
  method("setVolume", (state, args, v) => {
    const volume = int32(avm1.toNumber(args.length > 0 ? args[0] : 0, v));
    setTransform(state, v, (t) => {
      t.volume = volume;
    });
    return undefined;
  });
  // A name stops every sound of that export, whoever started it; none, what it loaded, or else
  // the sounds under its clip, or, for the global Sound, all of them.
  method("stop", (state, args, v) => {
    if (args.length > 0) {
      const name = avm1.stringOf(args[0], v);
      const d = owner(state, v);
      const character = global(state) || d !== null ? host.exportedSound(name, d) : null;
      if (character !== null) {
        stopSoundsOf(h, character);
      }

      return undefined;
    }

    if (state.loaded !== null) {
      state.loaded.stop();
    } else if (global(state)) {
      host.stopAll();
    } else {
      const d = owner(state, v);
      if (d !== null) {
        for (const sound of soundsOf(h, d)) {
          stopTimelineSound(h, sound);
        }
      }
    }

    return undefined;
  });
  // In the library of its clip's movie, whichever movie's code asks (adl).
  method("attachSound", (state, args, v) => {
    const d = owner(state, v);
    if (!global(state) && d === null) {
      return undefined;
    }

    const character = host.exportedSound(avm1.stringOf(args[0], v), d);
    if (character === null) {
      return undefined;
    }

    const definition = character.definition;
    addProperties();
    state.character = character;
    state.duration = Math.round((definition.sampleCount * 1000) / definition.sampleRate);
    // What it loaded is still what it plays (adl; Flash Player 32 has an event sound play nothing).
    if (state.loaded === null) {
      state.position = 0;
    }

    return undefined;
  });
  // `state`'s sound `play` starts, its end told to what it is given: that sound's `offset` kept.
  const begin = (
    state: State,
    self: Obj,
    offset: number,
    play: (onEnd: () => void) => TimelineSound | null,
  ) => {
    const sound = play(() => {
      if (state.playing === sound) {
        const length = sound?.own === null ? state.duration : state.loaded?.duration;
        state.position = Math.round(length ?? 0);
      }

      host.complete(self);
    });
    if (sound !== null) {
      state.playing = sound;
      state.offset = offset;
    }
  };
  // From `offset` seconds in, `loops` times.
  method("start", (state, args, v, self) => {
    const { loaded, character } = state;
    if (loaded === null && (character === null || !valid(state, v))) {
      return undefined;
    }

    const offset = avm1.toNumber(args.length > 0 ? args[0] : 0, v) * 1000;
    const loops = loopsOf(avm1.toNumber(args.length > 1 ? args[1] : 1, v));
    const start = Number.isNaN(offset) ? 0 : Math.max(0, offset);
    if (loaded !== null) {
      begin(state, self, loaded.streaming ? 0 : start, (onEnd) =>
        loaded.start(start, loops, v, onEnd),
      );
    } else if (character !== null) {
      begin(state, self, start, (onEnd) =>
        startScriptSound(h, owner(state, v), character, start, loops, v, onEnd),
      );
    }

    return undefined;
  });
  method("getDuration", duration, avm1.VERSION_6);
  method("setDuration", () => undefined, avm1.VERSION_6);
  method("getPosition", position, avm1.VERSION_6);
  method("setPosition", () => undefined, avm1.VERSION_6);
  // The MP3 at a URL, in place of what it loaded before; one that streams plays as it comes.
  method(
    "loadSound",
    (state, args, v, self) => {
      if (args.length === 0 || !valid(state, v)) {
        return undefined;
      }

      const url = avm1.stringOf(args[0], v);
      const streaming = args.length > 1 && avm1.toBoolean(args[1], v);
      addProperties();
      // The position stays where the sound before was, and a stream's goes on from there until a
      // start, though it plays from its beginning (Flash Player 32 and adl).
      state.position = positionOf(state);
      const before = state.loaded;
      if (before !== null) {
        const cut = before.loading;
        before.drop();
        if (state.playing !== null && state.playing.own !== null) {
          state.playing = null;
        }

        // At once, inside loadSound. A load it asks for gives way to this one, unheard.
        if (cut) {
          realm.callHandler(self, "onLoad", [false], v);
          state.loaded?.drop();
        }
      }

      const loaded = new LoadedSound(host, url, streaming, {
        id3: () => host.callback(self, "onID3", [true]),
        loaded: (success) => host.callback(self, "onLoad", [success]),
      });
      state.loaded = loaded;
      if (streaming) {
        begin(state, self, state.position, (onEnd) => loaded.stream(0, false, onEnd));
      }

      return undefined;
    },
    avm1.VERSION_6,
  );
  method("getBytesLoaded", (state) => state.loaded?.bytesLoaded, avm1.VERSION_6);
  method("getBytesTotal", (state) => state.loaded?.bytesTotal, avm1.VERSION_6);
  // Kept as a script sets it: the browser's own rules say what may be loaded and read.
  const policy = proto.define("checkPolicyFile", undefined, avm1.DONT_ENUM | avm1.DONT_DELETE);
  policy.get = realm.method((self) => states.get(self)?.checkPolicyFile);
  policy.set = realm.method((self, args, v) => {
    const state = states.get(self);
    if (state !== undefined) {
      state.checkPolicyFile = avm1.toBoolean(args[0], v);
    }

    return undefined;
  });
  return constr;
}
