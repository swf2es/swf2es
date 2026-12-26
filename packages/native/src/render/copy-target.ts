// A bitmap whose pixels lie in the render module's memory, where copyPixels
// into it blends them (pixels.zig's over): nothing of the destination is
// copied in before a copy or out after it, which cost several times the
// blend for a sprite. The memory is the bitmap's own and never grows, so
// that `pixels`, a view of it, is as good as an array of JS's to all else
// that reads and writes the bitmap, and goes with it when both are dropped.
//
// Behind the pixels it keeps whole sources that are copied from again and
// again, a game's tile sheet or its sprites, as long as they are at the
// version it took; other sources' rows are staged there for each copy.
import { measureInstance, renderInstance } from "./module.js";
import { transferRows } from "./pixel-ops.js";

interface CopyExports {
  memory: WebAssembly.Memory;
  resetArena(bytes: number): number;
  copyPlaced(
    dst: number,
    dstStride: number,
    src: number,
    srcStride: number,
    width: number,
    height: number,
    mask: number,
    maskStride: number,
    kind: number,
  ): number;
}

// bitmap.zig's Placed.
/** The source's pixels in the destination's place, as they are. */
export const COPY_MOVE = 0;
/** The source's, scaled by the mask's alpha where there is one, over the destination's. */
export const COPY_OVER = 1;
/** The source's scaled by the mask's alpha, in the destination's place. */
export const COPY_REPLACE = 2;

/** The pixels of sources a target keeps, 4 MB: memory touched only as they fill it. */
const KEPT = 1 << 20;
/** The pixels of a source, and as many of a mask, staged at once: what stays in the processor's cache. */
const STAGED = 1 << 15;

/** The last room given out, over every target. */
let rooms = 0;

/**
 * Where a source's pixels lie among those a target keeps, which the source
 * holds on to and hands to each copy: with its own `version`, which must
 * change when its pixels do.
 */
export class CopySheet {
  version = 0;
  /** The target's room (CopyTarget's `room`) they lie in, 0 for none; their address, size and version there. */
  room = 0;
  at = 0;
  size = 0;
  held = -1;
  /** The version last staged, and how many of its pixels were. */
  counted = -1;
  staged = 0;
}

/** Whether `width` by `height` pixels at (x, y) lie within `length` of them, `stride` a row. */
function within(
  length: number,
  stride: number,
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  return x >= 0 && y >= 0 && x + width <= stride && (y + height) * stride <= length;
}

export class CopyTarget {
  /** The most pixels a bitmap may have: with what is kept beside them, what the module's 128 MB hold. */
  static readonly most = 30 * 2 ** 20;

  /** The bitmap's pixels, row by row, to read and write as any array's. */
  readonly pixels: Uint32Array;
  private readonly wasm: CopyExports;
  private readonly words: Uint32Array;
  private readonly width: number;
  /** Where the pixels, the kept sources and the staged rows begin. */
  private readonly at: number;
  private readonly kept: number;
  private readonly stage: number;
  /** Names what is kept now: another once it is all let go of for more. */
  private room = ++rooms;
  private used = 0;
  /** Set by every copy, for whoever clears it to see whether copies still come, without holding the target. */
  readonly use = { copied: true };

  /** A target of `pixels`' own, `width` a row: null where the module or its memory is refused. */
  static of(pixels: Uint32Array, width: number): CopyTarget | null {
    try {
      const wasm = renderInstance(() => {
        throw new Error("a copy's target takes no tessellator");
      }) as unknown as CopyExports;
      const at = wasm.resetArena((pixels.length + KEPT + 2 * STAGED) * 4);
      measureInstance(wasm);
      return at ? new CopyTarget(wasm, at, pixels, width) : null;
    } catch {
      return null;
    }
  }

  private constructor(wasm: CopyExports, at: number, pixels: Uint32Array, width: number) {
    this.wasm = wasm;
    this.width = width;
    this.at = at;
    this.kept = at + pixels.length * 4;
    this.stage = this.kept + KEPT * 4;
    this.words = new Uint32Array(wasm.memory.buffer);
    this.pixels = new Uint32Array(wasm.memory.buffer, at, pixels.length);
    this.pixels.set(pixels);
  }

  /**
   * `width` by `height` of `source`'s pixels from (sx, sy), rows of
   * `sourceWidth`, copied to (x, y) as `kind` says (COPY_*), through `mask`'s
   * from (mx, my) unless null. Neither may be this target's own pixels. Each
   * is all of its bitmap's pixels at its sheet's version; without a sheet
   * none of them are kept. False, with nothing copied, where the numbers
   * do not fit the bitmaps, or a row is too wide to be staged for a blend.
   */
  copy(
    kind: number,
    x: number,
    y: number,
    width: number,
    height: number,
    source: Uint32Array,
    sourceWidth: number,
    sx: number,
    sy: number,
    sheet: CopySheet | null,
    mask: Uint32Array | null,
    maskWidth: number,
    mx: number,
    my: number,
    maskSheet: CopySheet | null,
  ): boolean {
    if (
      !(width > 0 && height > 0) ||
      !within(this.pixels.length, this.width, x, y, width, height) ||
      !within(source.length, sourceWidth, sx, sy, width, height) ||
      (mask !== null && !within(mask.length, maskWidth, mx, my, width, height))
    ) {
      return false;
    }

    this.use.copied = true;
    const count = width * height;
    let from = this.sheetAt(source, sheet, count);
    if (from === 0 && kind === COPY_MOVE && mask === null) {
      // As they are, from where they are: staged, they would be copied twice.
      const to = y * this.width + x;
      const at = sy * sourceWidth + sx;
      transferRows(this.pixels, to, this.width, source, at, sourceWidth, width, height);
      return true;
    }

    const over = mask === null ? 0 : this.sheetAt(mask, maskSheet, count);
    // The mask may have taken the room the source was found in.
    if (from !== 0 && sheet !== null && sheet.room !== this.room) {
      from = 0;
    }

    const to = this.at + (y * this.width + x) * 4;
    if (from !== 0 && (mask === null || over !== 0)) {
      return (
        this.wasm.copyPlaced(
          to,
          this.width,
          from + (sy * sourceWidth + sx) * 4,
          sourceWidth,
          width,
          height,
          mask === null ? 0 : over + (my * maskWidth + mx) * 4,
          maskWidth,
          kind,
        ) !== 0
      );
    }

    const band = Math.floor(STAGED / width);
    if (band === 0) {
      return false;
    }

    for (let row = 0; row < height; row += band) {
      const rows = Math.min(band, height - row);
      const src = from
        ? from + ((sy + row) * sourceWidth + sx) * 4
        : this.staged(this.stage, source, sourceWidth, sx, sy + row, width, rows);
      const alphas = !mask
        ? 0
        : over
          ? over + ((my + row) * maskWidth + mx) * 4
          : this.staged(this.stage + STAGED * 4, mask, maskWidth, mx, my + row, width, rows);
      // Refused, if at all, at the first: every band lies in the same blocks.
      if (
        !this.wasm.copyPlaced(
          to + row * this.width * 4,
          this.width,
          src,
          from ? sourceWidth : width,
          width,
          rows,
          alphas,
          over ? maskWidth : width,
          kind,
        )
      ) {
        return false;
      }
    }

    return true;
  }

  /** `rows` of `width` pixels copied to the address `at`, close together. */
  private staged(
    at: number,
    pixels: Uint32Array,
    stride: number,
    x: number,
    y: number,
    width: number,
    rows: number,
  ): number {
    transferRows(this.words, at >> 2, width, pixels, y * stride + x, stride, width, rows);
    return at;
  }

  /**
   * Where `pixels` lie whole at their sheet's version, or 0: `count` of them
   * are then staged. They are kept once as many were staged as they are, so
   * that a source copied from once, or changed between copies, costs no
   * more than its rows.
   */
  private sheetAt(pixels: Uint32Array, sheet: CopySheet | null, count: number): number {
    if (sheet === null) {
      return 0;
    }

    const { version, room } = sheet;
    if (room === this.room && sheet.held === version) {
      return sheet.at;
    }

    if (sheet.counted !== version) {
      sheet.counted = version;
      sheet.staged = 0;
    }

    const size = pixels.length;
    if (sheet.staged < size || size > KEPT) {
      sheet.staged += count;
      return 0;
    }

    if (room !== this.room || sheet.size !== size) {
      // No room left: all let go of, each source to be kept again as it is copied from again.
      if (this.used + size > KEPT) {
        this.room = ++rooms;
        this.used = 0;
      }

      sheet.room = this.room;
      sheet.at = this.kept + this.used * 4;
      sheet.size = size;
      this.used += size;
    }

    this.words.set(pixels, sheet.at >> 2);
    sheet.held = version;
    // Kept by another target next, it must be staged as much again first.
    sheet.staged = 0;
    return sheet.at;
  }
}
