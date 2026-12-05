// Triangles rasterized on the CPU as the renderer's WebGL backend draws
// them into a BitmapData, in the render module (raster.zig), one call a
// draw: a target begun, the fills drawn into it named in draw order, and
// the pixels taken at the end. The fills' arrays are read then, not when
// they are named, so a draw copies its geometry into the module once and
// keeps none of it after. Its own instance, as each of the module's
// wrappers has: one that a draw grew past KEEP_BYTES is held, with its
// memory, while large draws follow it, and let go of as the first draw
// far smaller begins, which makes another (or by `release`).
import { renderInstance } from "./module.js";

interface RasterExports {
  memory: WebAssembly.Memory;
  resetArena(bytes: number): number;
  rasterDraw(params: number): number;
}

/** What a draw is drawn into, and how the stage lies on it. */
export interface RasterTarget {
  /** The bitmap's size in pixels. */
  width: number;
  height: number;
  /** Samples a side of a pixel, 1, 2 or 4: the pixels are theirs halved, as the GPU's layer is. */
  samples: number;
  /** The fill program's uView: clip space from stage pixels, a scale each way, then an offset. */
  view: ArrayLike<number>;
  /** Its uUnit: Flash's pixels a stage pixel, which a snapped fill's vertices are rounded in. */
  unit: number;
  /** What the target is cleared to: premultiplied ARGB. */
  clear: number;
}

export interface RasterKernelOptions {
  /**
   * Sub-pixel bits a vertex' place on the target keeps: 4, as SwiftShader
   * (Chrome's software GL) keeps, by default; 8, as most GPUs do.
   */
  subpixelBits?: 4 | 8;
  /**
   * Every sample shaded by the per-sample arithmetic, where a fill of one
   * colour is else drawn as that colour wherever the two cannot differ: for
   * tests, which hold the one to the other.
   */
  exact?: boolean;
}

/** A fill's flag: its vertices placed on quarters of a pixel, as the scene's SNAP places them. */
export const RASTER_SNAP = 1;

// raster.zig's flag.
const EXACT = 1;
/** raster.zig's Params, 13 words, and FillParams, 7. */
const PARAMS = 52;
const FILL = 28;
/** A row's floats (render's ROW_FLOATS): the transform, the gradient's two, the colour transform. */
const ROW_FLOATS = 16;
/** The most a draw copies in; the module's memory holds its pixels and what it sets up besides. */
const INPUT_BYTES = 48 << 20;
/**
 * The memory an instance goes on with; one grown past it is let go of as a
 * draw far smaller starts (room).
 */
const KEEP_BYTES = 16 << 20;

export class RasterKernel {
  private wasm: RasterExports | null = null;
  /** Whether making an instance failed once, after which the module is never tried again. */
  private broken = false;
  private buffer: ArrayBuffer | null = null;
  private words = new Uint32Array(0);
  private floats = new Float32Array(0);
  private readonly bits: number;
  private readonly flags: number;

  // The target begun.
  private width = 0;
  private height = 0;
  private samples = 1;
  private readonly view = new Float32Array(4);
  private unit = 1;
  private clear = 0;

  // Its fills, each list's i-th one's.
  private count = 0;
  private readonly positions: Float32Array[] = [];
  private readonly colors: Uint32Array[] = [];
  private readonly indices: Uint32Array[] = [];
  private readonly rows: Float32Array[] = [];
  private readonly rowAt: number[] = [];
  private readonly fillFlags: number[] = [];
  /** The bytes the fills' blocks take. */
  private bytes = 0;
  /** Whether a fill was not what a fill is, which refuses the draw. */
  private invalid = false;

  constructor(options: RasterKernelOptions = {}) {
    this.bits = options.subpixelBits ?? 4;
    this.flags = options.exact ? EXACT : 0;
  }

  /** Whether an instance is held, with its memory. */
  get held(): boolean {
    return this.wasm !== null;
  }

  /** The bytes of memory the instance holds; 0 with none. */
  get capacity(): number {
    return this.wasm ? this.wasm.memory.buffer.byteLength : 0;
  }

  /** A draw into `target` begun, with no fills yet; one begun and not finished is dropped. */
  begin(target: RasterTarget): void {
    this.forget();
    this.width = target.width;
    this.height = target.height;
    // No whole number, it would be another as a word: 0, which the module refuses.
    this.samples = target.samples >>> 0 === target.samples ? target.samples : 0;
    this.view[0] = target.view[0] as number;
    this.view[1] = target.view[1] as number;
    this.view[2] = target.view[2] as number;
    this.view[3] = target.view[3] as number;
    this.unit = target.unit;
    this.clear = target.clear;
  }

  /**
   * A geometry drawn over the fills before it, under the row whose floats
   * start at `rows[row * 16]`: positions two a vertex, colours straight
   * RGBA with red lowest, indices three a triangle (render's Geometry and
   * Rows). `flags` is 0 or RASTER_SNAP. The arrays are read by `finish`.
   */
  fill(
    positions: Float32Array,
    colors: Uint32Array,
    indices: Uint32Array,
    rows: Float32Array,
    row: number,
    flags: number,
  ): void {
    const at = row * ROW_FLOATS;
    const whole = Number.isInteger(row) && at >= 0 && at + ROW_FLOATS <= rows.length;
    if (positions.length !== colors.length * 2 || !whole) {
      this.invalid = true;
      return;
    }

    const i = this.count++;
    this.positions[i] = positions;
    this.colors[i] = colors;
    this.indices[i] = indices;
    this.rows[i] = rows;
    this.rowAt[i] = at;
    this.fillFlags[i] = flags;
    this.bytes += colors.length * 12 + indices.length * 4 + ROW_FLOATS * 4;
  }

  /**
   * The draw begun, drawn: its pixels into `into`, the target's width
   * times its height of premultiplied ARGB, row by row. False, and `into`
   * as it was, where the module could not take the draw: no wasm, no
   * memory, or a target or a fill that is not valid.
   */
  finish(into: Uint32Array): boolean {
    try {
      return this.run(into);
    } catch {
      // A trap: never resume that instance.
      this.release();
      return false;
    } finally {
      this.forget();
    }
  }

  /** The instance let go of, and its memory with it; the next draw makes another. */
  release(): void {
    this.wasm = null;
    this.buffer = null;
    this.words = new Uint32Array(0);
    this.floats = new Float32Array(0);
  }

  private run(into: Uint32Array): boolean {
    const { width, height, count } = this;
    const pixels = width * height;
    const bytes = PARAMS + count * FILL + this.bytes;
    // A size that is no whole number would be another as a word.
    const whole = width >>> 0 === width && height >>> 0 === height;
    if (this.invalid || !whole || pixels === 0 || into.length < pixels || bytes > INPUT_BYTES) {
      return false;
    }

    const input = this.room(bytes, bytes + pixels * 4);
    if (!input) {
      return false;
    }

    const wasm = this.wasm as RasterExports;
    this.refresh();
    const { words, floats } = this;
    const fills = input + PARAMS;
    const p = input >> 2;
    words[p] = width;
    words[p + 1] = height;
    words[p + 2] = this.samples;
    words[p + 3] = this.bits;
    floats.set(this.view, p + 4);
    floats[p + 8] = this.unit;
    words[p + 9] = this.clear;
    words[p + 10] = this.flags;
    words[p + 11] = fills;
    words[p + 12] = count;

    let block = fills + count * FILL;
    for (let i = 0; i < count; i++) {
      const colors = this.colors[i] as Uint32Array;
      const indices = this.indices[i] as Uint32Array;
      const f = (fills + i * FILL) >> 2;
      words[f] = block;
      floats.set(this.positions[i] as Float32Array, block >> 2);
      block += colors.length * 8;
      words[f + 1] = block;
      words.set(colors, block >> 2);
      block += colors.length * 4;
      words[f + 2] = block;
      words.set(indices, block >> 2);
      block += indices.length * 4;
      words[f + 3] = block;
      const rows = this.rows[i] as Float32Array;
      const at = this.rowAt[i] as number;
      for (let k = 0, to = block >> 2; k < ROW_FLOATS; k++) {
        floats[to + k] = rows[at + k] as number;
      }

      block += ROW_FLOATS * 4;
      words[f + 4] = colors.length;
      words[f + 5] = indices.length;
      words[f + 6] = this.fillFlags[i] as number;
    }

    const out = wasm.rasterDraw(input);
    if (!out) {
      return false;
    }

    // The draw's own allocations may have grown the memory.
    this.refresh();
    into.set(this.words.subarray(out >> 2, (out >> 2) + pixels));
    return true;
  }

  /** The fills named let go of, and their arrays with them. */
  private forget(): void {
    this.count = 0;
    this.bytes = 0;
    this.invalid = false;
    this.positions.length = 0;
    this.colors.length = 0;
    this.indices.length = 0;
    this.rows.length = 0;
    this.rowAt.length = 0;
    this.fillFlags.length = 0;
  }

  /**
   * An input of `bytes` in an arena reset for a draw that takes about
   * `need` bytes of memory with its pixels, or 0: an instance made where
   * there is none, one grown past KEEP_BYTES made anew for a draw far
   * smaller than it.
   */
  private room(bytes: number, need: number): number {
    if (this.broken) {
      return 0;
    }

    // Grown past what it keeps by a large draw before, it goes, and its memory with it, once a
    // draw comes that needs half what it keeps, or a quarter of what it holds. Not before: a
    // large draw in a new instance spends about a quarter of a millisecond a MiB growing its
    // memory again, 17 ms of a 4096 by 4096 draw's 50 at a sample a pixel, every time a run of
    // them repeats it. Nor at what it keeps: `need` leaves out the module's own memory, so
    // draws needing just under it grow a new instance past it, each to be let go of again.
    const held = this.wasm ? this.wasm.memory.buffer.byteLength : 0;
    if (held > KEEP_BYTES && (need <= KEEP_BYTES / 2 || need < held / 4)) {
      this.release();
    }

    if (!this.wasm) {
      try {
        this.wasm = renderInstance(() => {
          throw new Error("the raster kernel takes no tessellator");
        }) as unknown as RasterExports;
      } catch {
        this.broken = true;
        return 0;
      }
    }

    const input = this.wasm.resetArena(bytes);
    if (!input) {
      // Out of memory: the instance goes, and the next draw that fits makes another.
      this.release();
    }

    return input;
  }

  /** The views of the memory made again where it grew, which detached them. */
  private refresh(): void {
    const buffer = (this.wasm as RasterExports).memory.buffer;
    if (buffer !== this.buffer) {
      this.buffer = buffer;
      this.words = new Uint32Array(buffer);
      this.floats = new Float32Array(buffer);
    }
  }
}
