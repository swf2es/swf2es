// flash.net.NetStream playing files, over the core in media/stream: its
// calls passed on, its events made AS3's. A netStatus's info, the client's
// methods and what is told where one fails are as Flash Player 32 has them.
import type { SoundCodec, VideoCodec } from "@swf2es/format";
import { avm2 } from "@swf2es/runtime";
import type { As3 } from "../../../as3/types.js";
import type { SoundMix } from "../../../media/audio.js";
import { mixOf, soundHostOf, updateTimelineMixes } from "../../../media/sounds.js";
import { NetStream, type StreamListener } from "../../../media/stream/stream.js";
import { dispatchEvent, heard } from "../../../scripting/events.js";
import { fetchRequest, policyFile } from "../../../scripting/requests.js";
import type { Scripting } from "../../../scripting.js";
import { resolve } from "../../../urls.js";
import { channelMix, transformOf } from "../media/Sound.js";
import { Reader } from "./amf0.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

/** What videoCodec and audioCodec say: FLV's numbers, and others where there is none. */
const VIDEO_CODECS: Readonly<Partial<Record<VideoCodec, number>>> = {
  sorenson: 2,
  screen: 3,
  vp6: 4,
  vp6Alpha: 5,
  screen2: 6,
  h264: 7,
};
const SOUND_CODECS: Readonly<Partial<Record<SoundCodec, number>>> = {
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

/** A stream and what the class keeps beside it. */
interface State {
  readonly stream: NetStream;
  readonly connection: AsObject;
  client: AsObject;
  /** The transform of its sound: apart, for its sound to keep no more than that alive. */
  readonly sound: { mix: SoundMix };
  /** The last onMetaData's argument, which NetStreamInfo tells while the file plays. */
  metaData: Value;
  checkPolicyFile: boolean;
}

/** The stream of `o`, a NetStream; null for one whose constructor has not run. */
export const streamOf = (o: AsObject): NetStream | null =>
  (o as { $stream?: State }).$stream?.stream ?? null;

export function netStreamNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  /** What the console was told: once, however many files are in a codec. */
  const warned = new Set<string>();

  /** The state of `o`, whose constructor may be a subclass's that has not called super() yet. */
  const stateOf = (o: unknown): State => {
    const state = (o as { $stream?: State }).$stream;
    if (!state) {
      throw s.rt.error("ArgumentError", 2154);
    }

    return state;
  };

  const make = (self: AsObject, connection: AsObject): State => {
    // The player plays a stream while a script, or a Video, has its object: nothing the
    // stream has may keep that alive.
    const object = new WeakRef(self);
    const owner = s.code.runningLibrary();
    const sound = { mix: mixOf(null) };
    const stream = new NetStream(
      {
        sounds: soundHostOf(s),
        now: () => s.timers.current(),
        live: s.timers.realTime !== null,
        fetch: (url, signal, progress) => {
          const request = { url, method: "GET", headers: [], body: null };
          return s.fetch
            ? s.fetch({ ...request, purpose: "content", errorBody: true }, signal, progress)
            : Promise.reject(new Error("the host fetches nothing"));
        },
        track: (task) => s.hostEvents.track(task),
        wake: (stream) => s.streams.wake(stream, owner),
        warn: (message) => {
          if (!warned.has(message)) {
            warned.add(message);
            s.warn(message);
          }
        },
      },
      listenerOf(object),
      () => sound.mix,
    );
    s.streams.tie(stream, self);
    return {
      stream,
      connection,
      client: self,
      sound,
      metaData: null,
      checkPolicyFile: false,
    };
  };

  /** What `object` tells of its stream while it is there, the SWF that made it as the caller. */
  const listenerOf = (object: WeakRef<AsObject>): StreamListener => {
    const teller = <A extends unknown[]>(tell: (self: AsObject, ...args: A) => void) =>
      s.uncaughtErrors.asCaller((...args: A) => {
        const self = object.deref();
        if (self) {
          tell(self, ...args);
        }
      });
    return {
      status: teller((self, code, level, more) => {
        const info: Value[] = ["code", `NetStream.${code}`, "level", level];
        for (const [name, value] of Object.entries(more)) {
          info.push(name, value as Value);
        }

        const event = s.rt.classNamed("flash.events::NetStatusEvent");
        const made = s.rt.construct(event, "netStatus", false, false, s.rt.newObject(info));
        dispatchEvent(s, self, made);
      }),
      script: teller((self, handler, data, time) => {
        const args = argumentsOf(data);
        const state = stateOf(self);
        if (handler === "onMetaData") {
          state.metaData = args[0] ?? null;
        }

        callClient(self, state.client, handler, args);
        if (heard(self, "mediaTypeData")) {
          const info = s.rt.newObject(["handler", handler, "args", s.rt.array(args)]);
          const event = s.rt.classNamed("flash.events::NetDataEvent");
          const made = s.rt.construct(event, "mediaTypeData", false, false, time / 1000, info);
          dispatchEvent(s, self, made);
        }
      }),
      complete: teller((self) => {
        const info = s.rt.newObject(["code", "NetStream.Play.Complete", "level", "status"]);
        callClient(self, stateOf(self).client, "onPlayStatus", [info]);
      }),
    };
  };

  /** The values after the handler's name in a script tag's `data`, up to one that is broken. */
  const argumentsOf = (data: Uint8Array): Value[] => {
    const bytes = new avm2.Bytes(s.rt, {} as AsObject);
    bytes.wrap(data);
    const reader = new Reader(s.rt, bytes);
    const args: Value[] = [];
    try {
      reader.value();
      while (bytes.position < bytes.length) {
        args.push(reader.value());
      }
    } catch (error) {
      // One nested too deep to be read is broken too; an error of the player's own is thrown on.
      s.rt.caught(error);
    }

    return args;
  };

  /** The client's method `name`; what fails of it is an asyncError, and the stream plays on. */
  const callClient = (self: AsObject, client: AsObject, name: string, args: Value[]): void => {
    try {
      const f = s.rt.getProperty(client, s.rt.publicName(name));
      if (f === undefined) {
        // A dynamic client without it; a sealed one's lookup threw 1069.
        return;
      }

      if (!s.rt.isInstance(f, s.rt.classNamed("Function"))) {
        throw s.rt.error("TypeError", 1006, "value");
      }

      s.rt.call(f, client, ...args);
    } catch (error) {
      if (error instanceof Error) {
        s.reportUncaught(error);
        return;
      }

      const owner = s.rt.traitsOf(self).errorName;
      const failure = s.rt.error("Error", 2095, owner, name) as As3<"Error">;
      const cause = s.rt.isInstance(error, s.rt.classNamed("Error"))
        ? error
        : s.rt.construct(s.rt.classNamed("Error"), s.rt.toString(error));
      const event = s.rt.classNamed("flash.events::AsyncErrorEvent");
      const text = s.rt.prop(failure, "message");
      dispatchEvent(s, self, s.rt.construct(event, "asyncError", false, false, text, cause));
    }
  };

  class NetStreamNatives {
    declare $stream: State | undefined;
    declare $backBufferTime: number | undefined;
    declare $maxPauseBufferTime: number | undefined;
    declare $hardware: boolean | undefined;

    "flash.net:NetStream::ctor"(connection: Value): void {
      if (connection === null || connection === undefined) {
        throw s.rt.error("TypeError", 2007, "connection");
      }

      if (!(connection as { $connected?: boolean }).$connected) {
        throw s.rt.error("ArgumentError", 2126);
      }

      this.$stream = make(this as unknown as AsObject, connection as AsObject);
    }

    /**
     * The file at the first argument; the others, of a server's stream, do
     * nothing for a file. Null stops what plays, and false, true and
     * undefined are passed over, as Flash has it.
     */
    play(...args: Value[]): void {
      const state = stateOf(this);
      if (args.length === 0) {
        throw s.rt.error("ArgumentError", 2001, 0, 1);
      }

      const [name] = args;
      if (typeof name === "boolean" || name === undefined) {
        return;
      }

      state.metaData = null;
      if (name === null) {
        state.stream.play(null);
        return;
      }

      s.checkNetworking("NetStream.play");
      const file = s.rt.toString(name);
      const url = file && fetchRequest(s, file, s.url).url;
      if (url && state.checkPolicyFile) {
        policyFile(s, resolve(url, "/crossdomain.xml"));
      }

      state.stream.play(url);
    }

    close(): void {
      const state = stateOf(this);
      state.stream.close();
      state.metaData = null;
    }

    dispose(): void {
      const state = stateOf(this);
      state.stream.dispose();
      state.metaData = null;
    }

    pause(): void {
      stateOf(this).stream.pause();
    }

    resume(): void {
      stateOf(this).stream.resume();
    }

    togglePause(): void {
      stateOf(this).stream.togglePause();
    }

    seek(offset: Value): void {
      stateOf(this).stream.seek(s.rt.toNumber(offset));
    }

    // They tell a server what to send: a file comes whole, and Flash plays all of it.
    receiveAudio(_flag: Value): void {
      stateOf(this);
    }

    receiveVideo(_flag: Value): void {
      stateOf(this);
    }

    receiveVideoFPS(_fps: Value): void {
      stateOf(this);
    }

    get client(): Value {
      return stateOf(this).client;
    }

    set client(value: Value) {
      if (value === null || !["object", "function"].includes(typeof value)) {
        throw s.rt.error("TypeError", 2004);
      }

      stateOf(this).client = value as AsObject;
    }

    get soundTransform(): Value {
      return transformOf(s, stateOf(this).sound.mix);
    }

    set soundTransform(value: Value) {
      stateOf(this).sound.mix = channelMix(mixOf((value ?? null) as AsObject | null));
      updateTimelineMixes(s);
    }

    get checkPolicyFile(): boolean {
      return stateOf(this).checkPolicyFile;
    }

    set checkPolicyFile(value: Value) {
      stateOf(this).checkPolicyFile = s.rt.toBoolean(value);
    }

    get bufferTime(): number {
      return stateOf(this).stream.bufferTime;
    }

    set bufferTime(value: Value) {
      stateOf(this).stream.bufferTime = s.rt.toNumber(value);
    }

    get bufferLength(): number {
      return stateOf(this).stream.bufferLength;
    }

    get time(): number {
      return stateOf(this).stream.time;
    }

    get bytesLoaded(): number {
      return stateOf(this).stream.bytesLoaded;
    }

    get bytesTotal(): number {
      return stateOf(this).stream.bytesTotal;
    }

    get currentFPS(): number {
      return stateOf(this).stream.currentFPS;
    }

    get decodedFrames(): number {
      return stateOf(this).stream.decodedFrames;
    }

    get videoCodec(): number {
      return VIDEO_CODECS[stateOf(this).stream.videoCodec ?? "unknown"] ?? NO_VIDEO;
    }

    get audioCodec(): number {
      return SOUND_CODECS[stateOf(this).stream.soundCodec ?? "unknown"] ?? NO_SOUND;
    }

    get objectEncoding(): Value {
      return s.rt.getProperty(stateOf(this).connection, s.rt.publicName("objectEncoding"));
    }

    get info(): Value {
      const { stream, metaData } = stateOf(this);
      const { url, bytesPerSecond, droppedFrames, sound, video } = stream.info;
      const numbers = new Array<number>(20).fill(0);
      numbers[9] = bytesPerSecond;
      numbers[10] = droppedFrames;
      numbers[11] = sound.bytes;
      numbers[12] = video.bytes;
      numbers[14] = sound.length;
      numbers[15] = video.length;
      const cls = s.rt.classNamed("flash.net::NetStreamInfo");
      return s.rt.construct(cls, ...numbers, metaData, null, null, url, false);
    }

    // What is about a server's stream alone says for a file what Flash's does.
    get liveDelay(): number {
      return 0;
    }

    get bufferTimeMax(): number {
      return 0;
    }

    set bufferTimeMax(_value: Value) {}

    get backBufferLength(): number {
      return 0;
    }

    get backBufferTime(): number {
      return this.$backBufferTime ?? 30;
    }

    set backBufferTime(value: Value) {
      this.$backBufferTime = s.rt.toNumber(value);
    }

    get maxPauseBufferTime(): number {
      return this.$maxPauseBufferTime ?? 600;
    }

    set maxPauseBufferTime(value: Value) {
      this.$maxPauseBufferTime = s.rt.toNumber(value);
    }

    get useHardwareDecoder(): boolean {
      return this.$hardware ?? true;
    }

    set useHardwareDecoder(value: Value) {
      this.$hardware = s.rt.toBoolean(value);
    }
  }

  avm2.registerNativeClass(natives, "flash.net::NetStream", NetStreamNatives);
  return natives;
}
