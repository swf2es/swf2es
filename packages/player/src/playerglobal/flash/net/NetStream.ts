// flash.net.NetStream playing files, over the core in media/stream: its
// calls passed on, its events made AS3's. A netStatus's info, the client's
// methods and what is told where one fails are as Flash Player 32 has them.
import type { ClientValue } from "@swf2es/format";
import { avm2 } from "@swf2es/runtime";
import type { As3 } from "../../../as3/types.js";
import type { SoundMix } from "../../../media/audio.js";
import { mixOf, updateTimelineMixes } from "../../../media/sounds.js";
import type { AppendAction, NetStream, StreamListener } from "../../../media/stream/stream.js";
import { dispatchEvent, heard } from "../../../scripting/events.js";
import { fetchRequest, policyFile } from "../../../scripting/requests.js";
import type { Scripting } from "../../../scripting.js";
import { resolve } from "../../../urls.js";
import { channelMix, transformOf } from "../media/Sound.js";
import { Reader } from "./amf0.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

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

/** NetStreamAppendBytesAction's. */
const ACTIONS: ReadonlySet<Value> = new Set<AppendAction>([
  "resetBegin",
  "resetSeek",
  "endSequence",
]);

/** `seconds` in whole ms of 32 bits, as Flash keeps them; 0 for what is below 0 or no number. */
const wholeMs = (seconds: number): number => (seconds > 0 ? (seconds * 1000) >>> 0 : 0) / 1000;

/** The stream of `o`, a NetStream; null for one whose constructor has not run. */
export const streamOf = (o: AsObject): NetStream | null =>
  (o as { $stream?: State }).$stream?.stream ?? null;

export function netStreamNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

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
    const stream = s.streams.make(self, owner, listenerOf(object), () => sound.mix);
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
      version: s.rt.swfVersion,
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
        tellClient(self, handler, argumentsOf(data), time);
      }),
      info: teller((self, handler, value, time) => {
        tellClient(self, handler, [clientValue(value)], time);
      }),
      complete: teller((self) => {
        const info = s.rt.newObject(["code", "NetStream.Play.Complete", "level", "status"]);
        callClient(self, stateOf(self).client, "onPlayStatus", [info]);
      }),
    };
  };

  /** `self`'s client told, and who listens for all it is told. */
  const tellClient = (self: AsObject, handler: string, args: Value[], time: number): void => {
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
  };

  /** What a file's index says, as AS3's objects. */
  const clientValue = (value: ClientValue): Value => {
    if (typeof value !== "object") {
      return value;
    }

    if (value instanceof Uint8Array) {
      const array = s.rt.construct(s.rt.classNamed("flash.utils::ByteArray"));
      const bytes = avm2.bytesOf(s.rt, array);
      bytes.write(value);
      bytes.position = 0;
      return array;
    }

    if (!("kind" in value)) {
      return s.rt.array(value.map(clientValue));
    }

    if (value.kind === "matrix") {
      return s.rt.construct(s.rt.classNamed("flash.geom::Matrix"), ...value.numbers);
    }

    const fields = Object.entries(value.fields);
    if (value.kind === "object") {
      return s.rt.newObject(fields.flatMap(([name, field]) => [name, clientValue(field)]));
    }

    const named = s.rt.array([]);
    for (const [name, field] of fields) {
      s.rt.setProperty(named, s.rt.publicName(name), clientValue(field));
    }

    return named;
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

  /** The client told of a place a script may seek to; nothing where it has no method for that, unlike for what is in the file. */
  const tellPoint = (client: AsObject, seconds: number, place: number): void => {
    const name = s.rt.publicName("onSeekPoint");
    const f = s.rt.hasProperty(client, name) ? s.rt.getProperty(client, name) : undefined;
    if (f === undefined) {
      return;
    }

    if (!s.rt.isInstance(f, s.rt.classNamed("Function"))) {
      throw s.rt.error("TypeError", 1006, "onSeekPoint");
    }

    s.rt.call(f, client, seconds, place);
  };

  /** Plays what `name`, play()'s first argument, says. */
  const play = (state: State, name: Value): void => {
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
     * nothing for a file. Null stops what plays, for a script to give the
     * bytes itself (appendBytes), and false, true and undefined are passed
     * over, as Flash has it.
     */
    play(...args: Value[]): void {
      const state = stateOf(this);
      if (args.length === 0) {
        throw s.rt.error("ArgumentError", 2001, 0, 1);
      }

      play(state, args[0]);
    }

    /** play() of its streamName: a file is never changed for another midway, whatever `param` asks for. */
    play2(param: Value): void {
      const state = stateOf(this);
      if (param === null || param === undefined) {
        throw s.rt.error("ArgumentError", 2001, 0, 1);
      }

      const name = s.rt.prop(param as As3<"flash.net::NetStreamPlayOptions">, "streamName");
      if (name !== null && name !== undefined) {
        play(state, name);
      }
    }

    /**
     * The bytes of an FLV, all of `array`, wherever its position is: copied,
     * as a script fills the same array again. The client hears of each place
     * to seek to in the call. In Flash what it throws then, or gives the
     * stream itself, loses it the rest of the bytes; here all are in by then.
     */
    appendBytes(array: Value): void {
      const { stream, client } = stateOf(this);
      const bytes = array == null ? null : avm2.bytesOf(s.rt, array);
      const points = bytes && stream.append(bytes.buffer.slice(0, bytes.length));
      if (!points) {
        throw s.rt.error("TypeError", 2004);
      }

      for (const { time, at } of points) {
        tellPoint(client, time / 1000, at);
      }
    }

    appendBytesAction(action: Value): void {
      const { stream } = stateOf(this);
      if (!ACTIONS.has(action) || !stream.appendAction(action as AppendAction)) {
        throw s.rt.error("TypeError", 2004);
      }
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

    // For a server's stream alone, which has frames and a buffer to go back in.
    step(_frames: Value): void {
      stateOf(this);
    }

    get inBufferSeek(): boolean {
      return false;
    }

    set inBufferSeek(_value: Value) {}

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
      return stateOf(this).stream.videoCodec;
    }

    get audioCodec(): number {
      return stateOf(this).stream.soundCodec;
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
      this.$backBufferTime = wholeMs(s.rt.toNumber(value));
    }

    get maxPauseBufferTime(): number {
      return this.$maxPauseBufferTime ?? 600;
    }

    set maxPauseBufferTime(value: Value) {
      this.$maxPauseBufferTime = wholeMs(s.rt.toNumber(value));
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
