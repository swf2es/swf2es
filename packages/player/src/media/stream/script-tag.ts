// What the player itself has to know of a stream's script data before a VM
// reads it: the handler it calls, and the picture's size that onMetaData
// tells, which a Video has before the first picture is decoded.

const textDecoder = new TextDecoder();

/** AMF0's markers. */
const NUMBER = 0x00;
const BOOLEAN = 0x01;
const STRING = 0x02;
const OBJECT = 0x03;
const NULL = 0x05;
const UNDEFINED = 0x06;
const REFERENCE = 0x07;
const ECMA_ARRAY = 0x08;
const OBJECT_END = 0x09;
const STRICT_ARRAY = 0x0a;
const DATE = 0x0b;
const LONG_STRING = 0x0c;

/**
 * What a file's script data never calls, in lower case, whatever case it
 * has there: a client is the stream itself by default, whose methods a file
 * must not call. Flash calls any other name (Flash Player 32), `resume` and
 * `dispose` among them.
 */
const NEVER_CALLED: ReadonlySet<string> = new Set([
  "play",
  "play2",
  "pause",
  "seek",
  "close",
  "attachaudio",
  "attachvideo",
  "appendbytes",
  "appendbytesaction",
  "publish",
  "receiveaudio",
  "receivevideo",
  "send",
  "onstatus",
  "onpeerconnect",
  "setbuffertime",
  "call",
  "|rtmpsampleaccess",
]);

/** How deep a value may be nested before what comes after it is not looked for. */
const DEEPEST = 64;

/**
 * The handler of the client's that `data`, a script tag's AMF0, calls; null
 * where Flash calls none: for an empty tag, one that does not start with a
 * string, and a name no file may call.
 */
export function handlerOf(data: Uint8Array): string | null {
  const name = new Amf0(data).name();
  return name === null || NEVER_CALLED.has(name.toLowerCase()) ? null : name;
}

/** The width and height that an onMetaData tag's `data` tells; null where it has not both. */
export function sizeOf(data: Uint8Array): { width: number; height: number } | null {
  const reader = new Amf0(data);
  if (reader.name() !== "onMetaData") {
    return null;
  }

  const width = reader.number("width");
  const height = reader.number("height");
  return width > 0 && height > 0 ? { width: Math.trunc(width), height: Math.trunc(height) } : null;
}

/** Reads what it is asked for of a handler's name and its first argument, and passes over the rest. */
class Amf0 {
  private at = 0;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.length);
  }

  /** The string it starts with; the first argument is next then. */
  name(): string | null {
    const { data } = this;
    if (data.length < 3 || data[0] !== STRING) {
      return null;
    }

    const end = 3 + this.view.getUint16(1);
    if (end > data.length) {
      return null;
    }

    this.at = end;
    return textDecoder.decode(data.subarray(3, end));
  }

  /** The argument's property `wanted`, a number; NaN where it has none. */
  number(wanted: string): number {
    let found = Number.NaN;
    let at = this.fields(this.at);
    while (at >= 0 && at + 2 <= this.data.length) {
      const value = at + 2 + this.view.getUint16(at);
      if (value + 9 <= this.data.length && this.data[value] === NUMBER) {
        const key = textDecoder.decode(this.data.subarray(at + 2, value));
        if (key === wanted) {
          found = this.view.getFloat64(value + 1);
        }
      }

      // The end is an empty name before a marker that is no value's.
      at = this.data[value] === OBJECT_END ? -1 : this.after(value, 0);
    }

    return found;
  }

  /** Where the names and values of the object or array at `at` start; -1 for another value. */
  private fields(at: number): number {
    switch (this.data[at]) {
      case OBJECT:
        return at + 1;
      case ECMA_ARRAY:
        return at + 5;
      default:
        return -1;
    }
  }

  /** Where the value at `at` ends; -1 where the data does before it, or it cannot be passed over. */
  private after(at: number, depth: number): number {
    const { data, view } = this;
    if (at >= data.length || depth > DEEPEST) {
      return -1;
    }

    let end = -1;
    switch (data[at]) {
      case NUMBER:
        end = at + 9;
        break;
      case BOOLEAN:
        end = at + 2;
        break;
      case NULL:
      case UNDEFINED:
        end = at + 1;
        break;
      case REFERENCE:
        end = at + 3;
        break;
      case DATE:
        end = at + 11;
        break;
      case STRING:
        end = at + 3 <= data.length ? at + 3 + view.getUint16(at + 1) : -1;
        break;
      case LONG_STRING:
        end = at + 5 <= data.length ? at + 5 + view.getUint32(at + 1) : -1;
        break;
      case OBJECT:
      case ECMA_ARRAY:
        end = this.afterFields(this.fields(at), depth);
        break;
      case STRICT_ARRAY:
        end = at + 5;
        for (let n = end <= data.length ? view.getUint32(at + 1) : 0; n > 0 && end >= 0; n--) {
          end = this.after(end, depth + 1);
        }

        break;
    }

    return end <= data.length ? end : -1;
  }

  private afterFields(from: number, depth: number): number {
    let at = from;
    while (at >= 0 && at + 2 <= this.data.length) {
      const value = at + 2 + this.view.getUint16(at);
      if (this.data[value] === OBJECT_END) {
        return value + 1;
      }

      at = this.after(value, depth + 1);
    }

    return -1;
  }
}
