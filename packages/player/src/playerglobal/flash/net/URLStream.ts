// flash.net.URLStream: bytes fetched by the host, read through ByteArray's
// DataInput implementation and delivered to scripts on a later frame.
//
// A response that tells an HTTP error fails in Flash Player: httpStatus,
// ioError #2032, and no data. An AIR application gets its body all the
// same (adl, AIR 51.3: 400, 403, 404, 500 and 503, GET and POST, with a
// body, chunked or not, and without): open, progress and httpStatus as for
// any response, the bytes there to read, the stream connected; and then
// `complete` where the stream had a listener for httpResponseStatus as
// `load` was called, as an application that reads the status itself has,
// else ioError #2032, its bytes still there. A listener added after `load`
// hears the response and changes nothing. So an application's request asks
// the host for such a body (FetchRequest.errorBody).
//
// A stream is open, `connected`, from the `load` that took its request to
// `close` or the next `load`, whatever came of it, a failure too: one not
// open refuses to be read (#2029), one with nothing left is at its end
// (#2030). Its endian and encoding are the stream's own, kept throughout.
import { avm2 } from "@swf2es/runtime";
import type { As3, As3Classes } from "../../../as3/types.js";
import { dispatchEvent, heard } from "../../../scripting/events.js";
import type { BytesProgress } from "../../../scripting/loads.js";
import type { Scripting } from "../../../scripting.js";
import { requestGiven } from "./URLRequest.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;
type ByteArray = As3<"flash.utils::ByteArray">;
type ByteArrayMethod = avm2.MethodName<As3Classes["flash.utils::ByteArray"]>;

export function urlStreamNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  const bufferOf = (stream: AsObject): AsObject =>
    (stream.$buffer ??= s.rt.construct(s.rt.classNamed("flash.utils::ByteArray")) as AsObject);
  const requireOpen = (stream: AsObject): void => {
    if (!stream.$connected) {
      throw s.rt.error("flash.errors::IOError", 2029);
    }
  };
  // The arguments go to the buffer's method as the stream's were given, which it checks.
  const read = (stream: AsObject, method: ByteArrayMethod, ...args: Value[]): Value => {
    requireOpen(stream);
    return s.rt.callProp(bufferOf(stream) as ByteArray, method, ...(args as never));
  };
  const stop = (stream: AsObject): void => {
    stream.$generation = (stream.$generation ?? 0) + 1;
    stream.$abort?.abort();
    stream.$abort = null;
    stream.$connected = false;
    if (stream.$buffer) {
      avm2.bytesOf(s.rt, stream.$buffer).clear();
    }
  };

  const progressEvent = (loaded: number, total: number): AsObject =>
    s.rt.construct(
      s.rt.classNamed("flash.events::ProgressEvent"),
      "progress",
      false,
      false,
      loaded,
      total,
    ) as AsObject;

  class URLStreamNatives {
    declare $buffer: AsObject | undefined;
    declare $generation: number | undefined;
    declare $abort: AbortController | null | undefined;
    declare $connected: boolean | undefined;

    load(request: Value): void {
      stop(this);
      const source = requestGiven(s.rt, request);
      s.checkNetworking("URLStream.load");
      const generation = this.$generation as number;
      this.$connected = true;
      const abort = new AbortController();
      this.$abort = abort;
      // AIR's: whether an HTTP error will complete, decided as the load is asked for.
      const errorsComplete = s.air && heard(this, "httpResponseStatus");
      // Whether its response was told as it came: OPEN at its head, then its bytes readable as
      // they come, each piece with its PROGRESS, as Flash's (adl: bytesAvailable is what came).
      let streamed = false;
      const progress: BytesProgress = {
        open: (head, _total, url) => {
          // Flash Player reads no error's body, whatever a host gives.
          if (this.$generation !== generation || (head.status >= 400 && !s.air)) {
            return;
          }

          streamed = true;
          dispatchEvent(s, this, s.event("open"));
          const response = s.httpResponseStatus({ ...head, bytes: null }, url);
          if (response && this.$generation === generation) {
            dispatchEvent(s, this, response);
          }
        },
        data: (chunk, loaded, total) => {
          if (this.$generation !== generation || !streamed) {
            return;
          }

          const buffer = avm2.bytesOf(s.rt, bufferOf(this));
          const at = buffer.position;
          buffer.position = buffer.length;
          buffer.write(chunk);
          buffer.position = at;
          dispatchEvent(s, this, progressEvent(loaded, total));
        },
      };
      s.loads.requestBytes(
        source,
        abort.signal,
        (result, url) => {
          if (this.$generation !== generation) {
            return;
          }

          const { status, local } = result;
          const error = status >= 400;
          // Flash Player reads no error's body, whatever a host gives.
          const bytes = error && !s.air ? null : result.bytes;
          const redirected = result.url !== undefined;
          // AIR's, as the response's headers come: before the bytes and Flash Player's status.
          const response = s.httpResponseStatus(result, url);
          this.$abort = null;
          if (bytes === null) {
            if (response && !streamed) {
              dispatchEvent(s, this, response);
              if (this.$generation !== generation) {
                return;
              }
            }

            dispatchEvent(s, this, s.httpStatus(status, redirected));
            if (this.$generation !== generation) {
              return;
            }

            dispatchEvent(
              s,
              this,
              s.rt.construct(
                s.rt.classNamed("flash.events::IOErrorEvent"),
                "ioError",
                false,
                false,
                s.loads.streamError(url, local),
                2032,
              ) as AsObject,
            );
            return;
          }

          if (!streamed) {
            dispatchEvent(s, this, s.event("open"));
            if (this.$generation !== generation) {
              return;
            }

            if (response) {
              dispatchEvent(s, this, response);
              if (this.$generation !== generation) {
                return;
              }
            }

            const buffer = avm2.bytesOf(s.rt, bufferOf(this));
            buffer.write(bytes);
            buffer.position = 0;
          }

          // An AIR application hears of no progress where no bytes came (adl, AIR 51.3).
          if ((!streamed || bytes.length === 0) && (bytes.length > 0 || !s.air)) {
            dispatchEvent(s, this, progressEvent(bytes.length, bytes.length));
            if (this.$generation !== generation) {
              return;
            }
          }

          dispatchEvent(s, this, s.httpStatus(status, redirected));
          if (this.$generation !== generation) {
            return;
          }

          dispatchEvent(
            s,
            this,
            error && !errorsComplete
              ? (s.rt.construct(
                  s.rt.classNamed("flash.events::IOErrorEvent"),
                  "ioError",
                  false,
                  false,
                  s.loads.streamError(url, local),
                  2032,
                ) as AsObject)
              : s.event("complete"),
          );
        },
        "data",
        progress,
      );
    }

    get connected(): boolean {
      return this.$connected ?? false;
    }

    get bytesAvailable(): number {
      requireOpen(this);
      return avm2.bytesOf(s.rt, bufferOf(this)).available;
    }

    close(): void {
      requireOpen(this);
      stop(this);
    }

    stop(): void {
      stop(this);
    }

    readBytes(bytes: Value, offset: Value = 0, length: Value = 0): void {
      read(this, "readBytes", bytes, offset, length);
    }

    readBoolean(): Value {
      return read(this, "readBoolean");
    }
    readByte(): Value {
      return read(this, "readByte");
    }
    readUnsignedByte(): Value {
      return read(this, "readUnsignedByte");
    }
    readShort(): Value {
      return read(this, "readShort");
    }
    readUnsignedShort(): Value {
      return read(this, "readUnsignedShort");
    }
    readInt(): Value {
      return read(this, "readInt");
    }
    readUnsignedInt(): Value {
      return read(this, "readUnsignedInt");
    }
    readFloat(): Value {
      return read(this, "readFloat");
    }
    readDouble(): Value {
      return read(this, "readDouble");
    }
    readUTF(): Value {
      return read(this, "readUTF");
    }
    readUTFBytes(length: Value): Value {
      return read(this, "readUTFBytes", length);
    }
    readMultiByte(length: Value, charset: Value): Value {
      if (charset === null || charset === undefined) {
        throw s.rt.error("TypeError", 2007, "charSet");
      }

      return read(this, "readMultiByte", length, charset);
    }
    readObject(): Value {
      return read(this, "readObject");
    }

    get objectEncoding(): Value {
      return s.rt.prop(bufferOf(this) as ByteArray, "objectEncoding");
    }

    set objectEncoding(value: Value) {
      s.rt.setProp(bufferOf(this) as ByteArray, "objectEncoding", value);
    }

    get endian(): Value {
      return s.rt.prop(bufferOf(this) as ByteArray, "endian");
    }

    set endian(value: Value) {
      s.rt.setProp(bufferOf(this) as ByteArray, "endian", value);
    }

    get diskCacheEnabled(): boolean {
      return false;
    }

    get position(): number {
      return avm2.bytesOf(s.rt, bufferOf(this)).position;
    }

    set position(value: Value) {
      // As ByteArray's setter: a uint32 of its own, not toUint's (see Bytes).
      avm2.bytesOf(s.rt, bufferOf(this)).position = s.rt.toUint(value) >>> 0;
    }

    get length(): number {
      return avm2.bytesOf(s.rt, bufferOf(this)).length;
    }
  }

  avm2.registerNativeClass(natives, "flash.net::URLStream", URLStreamNatives);
  return natives;
}
