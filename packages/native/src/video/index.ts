// The video that SWF and FLV files hold and browsers do not decode,
// Sorenson H.263 and VP6, by swf2es/video-decoders' release (release.json),
// a module of its own that imports nothing. It knows of frames and pictures
// alone, not of the files they come in. Every decoder is one of a single
// instance's: a module that makes many instances runs out of the memories a
// page may have (memory.ts). The instance goes with its last decoder, as a
// memory never shrinks, and with one that trapped, which ends the others in
// it too: each says so (`ended`), and its owner makes another.
import { decodeBase64 } from "../base64.js";
import { measured, track } from "../memory.js";
import { binary } from "./binary.js";

interface Exports {
  memory: WebAssembly.Memory;
  video_open(codec: number, maxWidth: number, maxHeight: number): number;
  video_input(video: number, length: number): number;
  video_kind(video: number): number;
  video_decode(video: number): number;
  video_width(video: number): number;
  video_height(video: number): number;
  video_pixels(video: number, deblocking: number): number;
  video_reset(video: number): void;
  video_close(video: number): void;
}

/** The codecs, by the numbers DefineVideoStream and FLV have for them. */
export const VIDEO_CODECS = { sorenson: 2, vp6: 4, vp6Alpha: 5 } as const;

/** What a frame is, by its header alone. */
export const FRAME_KINDS = {
  /** Builds on no other: where decoding can start. */
  key: 0,
  /** Builds on the one before it. */
  inter: 1,
  /** Builds on the one before it, and nothing builds on it: Sorenson's alone. */
  droppable: 2,
  /** Repeats the last picture. */
  empty: 3,
  /** None of these. */
  broken: -1,
} as const;

/** What decoding a frame came to. But for `decoded`, the last picture stays. */
export const DECODE_RESULTS = {
  decoded: 0,
  repeated: 1,
  broken: -1,
  /** Larger than the decoder was made for. */
  tooLarge: -2,
  /** It builds on a picture, and there is none. */
  noReference: -3,
  /** The module trapped: this decoder and every other one of its instance have ended. */
  trapped: -4,
} as const;

let compiled: WebAssembly.Module | null = null;
let preparing: Promise<boolean> | null = null;

/**
 * Compile the module, before the first decoder is made. False, and never a
 * rejection, where the engine refuses it: one without SIMD, or a page
 * whose CSP allows no Wasm.
 */
export function prepareVideo(): Promise<boolean> {
  preparing ??= WebAssembly.compile(decodeBase64(binary)).then(
    (module) => {
      compiled = module;
      return true;
    },
    () => false,
  );

  return preparing;
}

interface Shared {
  exports: Exports;
  /** Its decoders not closed yet. */
  open: number;
  trapped: boolean;
}

/** The instance new decoders are made in; null while there is none. */
let current: Shared | null = null;

function instance(): Shared {
  if (!compiled) {
    throw new Error("prepareVideo must finish before a decoder is made");
  }

  if (!current) {
    const exports = new WebAssembly.Instance(compiled).exports as unknown as Exports;
    track(exports.memory);
    current = { exports, open: 0, trapped: false };
  }

  return current;
}

/** One video being decoded, frame by frame. */
export class VideoDecoder {
  private shared: Shared | null;
  private handle = 0;

  /**
   * A decoder of `codec` (VIDEO_CODECS), which refuses a frame of more than
   * `maxWidth` by `maxHeight` pixels before it takes any memory for it.
   */
  constructor(codec: number, maxWidth: number, maxHeight: number) {
    this.shared = instance();
    this.shared.open++;
    this.handle = this.run((x) => x.video_open(codec, maxWidth, maxHeight), 0);
    if (this.handle === 0) {
      this.close();
      throw new RangeError(`no decoder of video codec ${codec}`);
    }
  }

  /** Whether it can decode no more: closed, or its instance trapped. */
  get ended(): boolean {
    return this.shared === null || this.shared.trapped;
  }

  /** What `frame` is (FRAME_KINDS), by its header. */
  kind(frame: Uint8Array): number {
    return this.run(
      (x) => (this.put(x, frame) ? x.video_kind(this.handle) : FRAME_KINDS.broken),
      FRAME_KINDS.broken,
    );
  }

  /** Decode `frame`, the next after the last one given (DECODE_RESULTS). */
  decode(frame: Uint8Array): number {
    return this.run(
      (x) => (this.put(x, frame) ? x.video_decode(this.handle) : DECODE_RESULTS.broken),
      DECODE_RESULTS.trapped,
    );
  }

  /** The last picture's size, 0 by 0 before the first. */
  get width(): number {
    return this.run((x) => x.video_width(this.handle), 0);
  }

  get height(): number {
    return this.run((x) => x.video_height(this.handle), 0);
  }

  /**
   * The last picture, `width * height * 4` bytes of premultiplied RGBA from
   * the top row down: in `into` where that is as long, else in new ones. A
   * `width` and `height` less than its own give the top left of it, as VP6
   * codes whole macroblocks of 16 pixels and leaves the rest of the last
   * ones for the file to cut. Null before the first, and where the module
   * trapped. `deblocking` is 0 to filter the picture as its frame says, 1
   * not to, more to; it changes nothing for VP6. The frames that follow
   * build on the picture without it.
   */
  pixels(
    deblocking: number,
    into: Uint8Array | null = null,
    width = this.width,
    height = this.height,
  ): Uint8Array<ArrayBuffer> | null {
    if (!this.ended && (width > this.width || height > this.height)) {
      throw new RangeError("a part larger than the picture");
    }

    return this.run((x) => {
      const at = x.video_pixels(this.handle, deblocking);
      if (at === 0) {
        return null;
      }

      const whole = x.video_width(this.handle);
      const length = width * height * 4;
      const out =
        into?.length === length ? (into as Uint8Array<ArrayBuffer>) : new Uint8Array(length);
      if (width === whole) {
        out.set(new Uint8Array(x.memory.buffer, at, length));
        return out;
      }

      const rows = new Uint8Array(x.memory.buffer, at, whole * height * 4);
      for (let y = 0; y < height; y++) {
        const from = y * whole * 4;
        out.set(rows.subarray(from, from + width * 4), y * width * 4);
      }

      return out;
    }, null);
  }

  /** Forget every picture: the next frame must be a key frame. */
  reset(): void {
    this.run((x) => x.video_reset(this.handle), undefined);
  }

  /** Free it, and the instance with its last one. */
  close(): void {
    const shared = this.shared;
    if (!shared) {
      return;
    }

    if (this.handle !== 0) {
      this.run((x) => x.video_close(this.handle), undefined);
    }

    this.shared = null;
    this.handle = 0;
    if (--shared.open === 0 && current === shared) {
      current = null;
    }
  }

  /** `frame` in the module's memory; false where there is not that much. */
  private put(x: Exports, frame: Uint8Array): boolean {
    const at = x.video_input(this.handle, frame.length);
    if (at === 0) {
      return false;
    }

    // Seen anew each time: the memory's buffer is another one once it grew.
    new Uint8Array(x.memory.buffer).set(frame, at);
    return true;
  }

  /** `f` of the module, or `ended` where it has trapped, now or before. */
  private run<T>(f: (x: Exports) => T, ended: T): T {
    const shared = this.shared;
    if (!shared || shared.trapped) {
      return ended;
    }

    try {
      return f(shared.exports);
    } catch {
      shared.trapped = true;
      if (current === shared) {
        current = null;
      }

      return ended;
    } finally {
      measured(shared.exports.memory);
    }
  }
}
