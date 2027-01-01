// The NetStreams of an AVM1 movie, over the core in media/stream: what is
// told to a script, what they sound and show on, and how long they live, as
// Flash Player 32 has it for ActionScript 1 and 2 (docs/avm1.md,
// "Streams"). The class is in globals/NetStream.ts.
import type { ClientValue } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import { type DisplayObject, MovieClip, type VideoObject } from "../display/display.js";
import type { SoundMix } from "../media/audio.js";
import { ownersMix, updateMixes } from "../media/sounds.js";
import type { NetStream, StreamListener } from "../media/stream/stream.js";
import { Streams } from "../media/stream/streams.js";
import { put, Reader } from "./amf.js";
import type { Avm1 } from "./avm1.js";
import type { Builtins } from "./builtins.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** The clip a stream sounds on, which that does not keep: null for the root. */
interface Place {
  clip: WeakRef<MovieClip> | null;
}

/** What a stream's object has of it, and the only thing that has the connection. */
interface State {
  readonly stream: NetStream;
  /** Its NetConnection, null once scripts had that no more. */
  connection: Obj | null;
  /** Whether that plays files, as only connect(null)'s does. */
  readonly plays: boolean;
  readonly place: Place;
  checkPolicyFile: boolean;
}

/**
 * How often the connections are asked whether scripts still have them, in
 * ms. Not at every look: an object read from its WeakRef is held to the end
 * of the job, and a collection that spans the looks would never have it.
 */
const ASKED = 250;

export class Avm1Streams {
  private readonly all: Streams;
  private readonly states = new WeakMap<Obj, State>();
  private readonly byStream = new WeakMap<NetStream, WeakRef<State>>();
  /** Where the stream attached to each clip sounds. */
  private readonly clips = new WeakMap<MovieClip, Place>();
  /** The NetConnections made, null before the first: most movies have none. */
  private connections: WeakSet<Obj> | null = null;
  /** When the connections are asked for next. */
  private asks = 0;
  /** Whether this look told a script anything. */
  private told = false;

  constructor(private readonly movie: Avm1) {
    this.all = new Streams({
      get swfVersion() {
        return movie.version;
      },
      get sounds() {
        return movie.sounds;
      },
      get codecs() {
        return movie.codecs;
      },
      get live() {
        return movie.timers.realTime !== null;
      },
      now: () => movie.timers.now(),
      fetch: (url, signal, progress) => movie.net.stream(url, signal, progress),
      track: (task) => movie.net.track(task),
      warn: (message) => movie.warn(message),
      failed: (error) => movie.onUncaught(error),
    });
  }

  /** How many play, or have a decoder open. */
  get size(): number {
    return this.all.size;
  }

  /** What `o`, a NetStream made on a connection, has; undefined for any other object. */
  stateOf(o: Value): State | undefined {
    return o instanceof avm1.Avm1Object ? this.states.get(o) : undefined;
  }

  /** `self`, a NetStream of `set`, made on `connection`: whether it is a stream there. */
  make(self: Obj, connection: Value, set: Builtins): boolean {
    const { movie } = this;
    if (!(connection instanceof avm1.Avm1Object) || !movie.remoting.streams(connection)) {
      return false;
    }

    // The player plays a stream while a script has its object: nothing the stream has may
    // lead to that.
    const place: Place = { clip: null };
    const listener = this.listener(new WeakRef(self), set, movie.currentSwf().version);
    const stream = this.all.make(self, null, listener, () => this.mix(place));
    const plays = movie.remoting.connection(connection)?.kind === "local";
    const state: State = { stream, connection, plays, place, checkPolicyFile: false };
    this.states.set(self, state);
    this.byStream.set(stream, new WeakRef(state));
    return true;
  }

  /**
   * NetStream.play: the last reference to a connection closes what plays
   * then, so that a stream which played nothing as it went plays without it
   * (Flash Player 32).
   */
  play(state: State, url: string): void {
    if (state.stream.idle && state.connection && avm1.dropped(state.connection)) {
      state.connection = null;
    }

    state.stream.play(url);
  }

  /** `connection` was made: from now on it is known whether scripts have it. It may take another's place. */
  connected(connection: Obj): void {
    avm1.trackHolders(connection, this.movie.rt.shared);
    this.connections ??= new WeakSet();
    this.connections.add(connection);
    this.asks = 0;
  }

  /**
   * The streams go on to now and tell their events, before a frame and
   * between two: whether there were any, whose handlers may have queued
   * actions. Without one, what a page queued waits for the frame.
   */
  look(): boolean {
    if (this.all.size === 0) {
      return false;
    }

    const now = this.movie.timers.now();
    if (now >= this.asks) {
      this.asks = now + ASKED;
      this.disconnect();
    }

    this.told = false;
    this.all.look();
    return this.told;
  }

  /**
   * Flash counts the references to a NetConnection: with the last one it
   * goes, and its streams are closed. One never stored is not told from one
   * that a running function has, and plays on.
   */
  private disconnect(): void {
    for (const stream of this.all) {
      const state = this.byStream.get(stream)?.deref();
      if (state?.connection && avm1.dropped(state.connection)) {
        state.connection = null;
        stream.end();
      }
    }
  }

  /** `d` is unloaded, and its variables with it: the connections among them are asked for at once. */
  unloaded(d: DisplayObject): void {
    const { connections } = this;
    if (connections !== null && d.avm1 !== null && avm1.letGo(d.avm1, (o) => connections.has(o))) {
      this.asks = 0;
    }
  }

  /** The movie stops: every stream ends, its fetch, its sound and its decoder with it. */
  end(): void {
    this.all.end(null);
  }

  /**
   * Video.attachVideo: a Video shows a stream until another object takes
   * its place, or a value that is none takes it off, the last picture left
   * in it. No argument, or an object that is neither a stream nor a camera,
   * changes nothing.
   */
  attachVideo(display: VideoObject, args: Value[]): void {
    const { capture } = this.movie;
    const [value] = args;
    const source = this.stateOf(value)?.stream.source ?? null;
    if (!source && this.ignores(args, capture.cameras)) {
      return;
    }

    const before = display.attached;
    if (this.movie.removed(display) || (source && before === source)) {
      return;
    }

    capture.attachVideo(display, source ? null : value);
    // A camera taken off has left its last picture there itself.
    if (source || display.attached === before) {
      this.all.attach(display, source, null);
    }
  }

  /** MovieClip.attachAudio: likewise the one sound of `clip` from outside, a stream's or a microphone's. */
  attachAudio(clip: MovieClip, args: Value[]): void {
    const { capture } = this.movie;
    const [value] = args;
    const place = this.stateOf(value)?.place;
    if (!place && this.ignores(args, capture.microphones)) {
      return;
    }

    if (this.movie.removed(clip) || (place && place === this.clips.get(clip))) {
      return;
    }

    this.detach(clip);
    capture.attachAudio(clip, place ? null : value);
    if (place) {
      const before = place.clip?.deref();
      if (before) {
        this.clips.delete(before);
      }

      place.clip = new WeakRef(clip);
      this.clips.set(clip, place);
      updateMixes(this.movie.sounds);
    }
  }

  private ignores(args: Value[], devices: ReadonlyMap<Obj, unknown>): boolean {
    const [value] = args;
    return args.length === 0 || (value instanceof avm1.Avm1Object && !devices.has(value));
  }

  /** `d` left the display list, or a load empties it: a stream attached to it sounds on the root again. */
  removed(d: DisplayObject): void {
    if (d instanceof MovieClip) {
      this.detach(d);
    }
  }

  private detach(clip: MovieClip): void {
    const place = this.clips.get(clip);
    if (place) {
      place.clip = null;
      this.clips.delete(clip);
      updateMixes(this.movie.sounds);
    }
  }

  private mix(place: Place): SoundMix {
    return ownersMix(this.movie.sounds, place.clip?.deref() ?? this.movie.root);
  }

  /** What `object`, of a SWF of `version`, is told while a script has it. */
  private listener(object: WeakRef<Obj>, set: Builtins, version: number): StreamListener {
    let last = "";
    const tell = (code: string, level: string, more: Readonly<Record<string, unknown>>) => {
      const self = object.deref();
      if (self) {
        this.told = true;
        this.status(self, set, version, { code: `NetStream.${code}`, ...more, level });
      }
    };
    return {
      // The core tells what AS3 hears, more than AVM1 does but for a second Flush at the end.
      status: (code, level, more) => {
        switch (code) {
          case "SeekStart.Notify":
          case "Pause.Notify":
          case "Unpause.Notify":
            return;
          case "Play.Stop":
          case "Buffer.Flush":
            if (last === "Play.StreamNotFound") {
              return;
            }

            if (code === "Play.Stop" && last !== "Play.Failed") {
              tell("Buffer.Flush", "status", {});
            }
        }

        last = code;
        tell(code, level, more);
      },
      script: (handler, data) => {
        const self = object.deref();
        if (self) {
          this.told = true;
          this.script(self, set, version, handler, data);
        }
      },
      info: (handler, value) => {
        const self = object.deref();
        if (self) {
          this.told = true;
          this.movie.callback(self, handler, [clientValue(value, set.realm, version)]);
        }
      },
      complete() {},
    };
  }

  /** `self`'s onStatus called; an error it has no handler for goes to its connection's, else to System's. */
  private status(self: Obj, set: Builtins, version: number, info: Record<string, unknown>): void {
    const { realm } = set;
    const event = realm.newObject(version);
    for (const [name, value] of Object.entries(info)) {
      avm1.set(event, name, value as Value, version);
    }

    const told = (o: Value) => {
      let heard = false;
      if (o instanceof avm1.Avm1Object) {
        this.movie.callback(o, "onStatus", [event], (method) => {
          heard = method instanceof avm1.Avm1Function;
          return true;
        });
      }

      return heard;
    };
    if (!told(self) && info.level === "error" && !told(this.states.get(self)?.connection)) {
      told(avm1.get(realm.global, "System", version));
    }
  }

  /** `self`'s method `handler`, whatever its name, called with the values after it in a script tag's `data`. */
  private script(
    self: Obj,
    set: Builtins,
    version: number,
    handler: string,
    data: Uint8Array,
  ): void {
    const reader = new Reader(data, set.realm, version);
    const args: Value[] = [];
    try {
      reader.value();
      while (reader.at < data.length) {
        args.push(reader.value());
      }
    } catch (error) {
      // Up to one that is broken.
      if (!(error instanceof RangeError)) {
        throw error;
      }
    }

    this.movie.callback(self, handler, args);
  }
}

/**
 * What a file's index says, as AVM1's objects: pictures are 0 there, there
 * are no matrices, and an Array of names within another counts them (Flash
 * Player 32).
 */
function clientValue(
  value: ClientValue,
  realm: avm1.Realm,
  version: number,
  within = false,
): Value {
  if (typeof value !== "object") {
    return value;
  }

  if (value instanceof Uint8Array) {
    return 0;
  }

  if (!("kind" in value)) {
    const values = value.map((item) => clientValue(item, realm, version, true));
    const [first] = value;
    const none = first instanceof Uint8Array || (values.length > 0 && values[0] === undefined);
    return none ? values[0] : realm.newArray(values, version);
  }

  if (value.kind === "matrix") {
    return undefined;
  }

  const object = value.kind === "array" ? realm.newArray([], version) : realm.newObject(version);
  const fields = Object.entries(value.fields);
  for (const [name, field] of fields) {
    const made = clientValue(field, realm, version, true);
    if (made !== undefined) {
      put(object, name, made, version);
    }
  }

  if (within && value.kind === "array") {
    avm1.set(object, "length", fields.length, version);
  }

  return object;
}
