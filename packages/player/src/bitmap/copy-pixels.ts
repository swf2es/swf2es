// BitmapData.copyPixels: a rect of one store's pixels put into another, or
// elsewhere in the same one. copyPixels asks what the copy is and sends it
// the first of these ways that takes it, all to the same pixels:
//
// - copyPlaced, where the store's pixels lie in native memory of their own,
//   as those copied into often do (copy-targets.ts): one call into it.
// - copyTile, for a small tile copied whole through its own alpha.
// - moveOnGpu, for pixels that land as they are in a store whose newest
//   pixels a texture holds: they stay there.
// - moveRows, for others that land as they are: rows moved whole.
// - overBands, for many pixels blended from another store: bands of rows in
//   and out of the native module.
// - overRows, for fewer of them without a mask: a loop here.
// - copyInOrder, for what is left, through a mask or within one store: a
//   pixel at a time, in Flash's order.
import { COPY_MOVE, COPY_OVER, COPY_REPLACE, over, transferRows } from "@swf2es/native/render";
import type { BitmapStore } from "./bitmap.js";
import { bitmapKernel } from "./kernel.js";
import { scale } from "./pixel-format.js";
import { landing, type PixelRect } from "./pixel-rect.js";
import { scratchWords } from "./pixel-words.js";

/** No gaps, shared by every copy that leaves none. */
const NO_GAPS: readonly PixelRect[] = [];
/** The fewest pixels copyPixels blends in the native module rather than here. */
const NATIVE_OVER = 2048;
const OVER = { op: "over" } as const;
/** Pixels moved as they are count for an eighth, as native memory saves them that much less than a blend. */
const MOVED_SHIFT = 3;

/**
 * Flash's copyPixels: the source rect's pixels at the destination point,
 * both clipped to their stores. With an alpha bitmap each premultiplied
 * channel is scaled by its alpha at the matching point, k = a, or 256
 * for 255, then shifted down 8, and where the alpha bitmap does not
 * reach, the destination is left as it was; Ruffle's
 * bitmapdata_copypixels_alpha_combine records Flash's 65,536 cases.
 * Without `mergeAlpha` the pixels replace the destination's; with it,
 * and always into an opaque destination, they go source over
 * destination, s + ((d * (256 - sa)) >> 8) a channel (the 160 cases of
 * bitmapdata_copypixels_alpha_merge). In place, a rect reaching past
 * the bitmap's left or top edge may leave a gap (copyGaps).
 */
export function copyPixels(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  mergeAlpha: boolean,
  alpha: BitmapStore | null,
  ax: number,
  ay: number,
): void {
  // Flash ignores a nontransparent mask altogether, even its bounds
  // and the lower alpha a colour transform may have stored there.
  if (alpha !== null && !alpha.transparent) {
    alpha = null;
  }

  // Neither is written by the copy, so the order of its pixels does not matter.
  const apart = source !== store && alpha !== store;
  if (
    apart &&
    store.copyTarget !== null &&
    copyPlaced(store, source, rect, dx, dy, mergeAlpha, alpha, ax, ay)
  ) {
    return;
  }

  if (
    alpha === source &&
    apart &&
    mergeAlpha &&
    ax === 0 &&
    ay === 0 &&
    isSmallTile(store, source, rect, dx, dy)
  ) {
    copyTile(store, source, rect, dx, dy);
    return;
  }

  const gaps = source === store ? copyGaps(store, rect, dx, dy) : NO_GAPS;
  const d = landing(store, source, rect, dx, dy);
  if (d === null) {
    if (gaps.length > 0) {
      fillGaps(store, gaps, dx, dy, mergeAlpha, alpha, ax, ay);
      store.changed(gaps[0]);
    }

    return;
  }

  // Where the first pixel comes from, and its alpha.
  const sx = rect.x + d.x - dx;
  const sy = rect.y + d.y - dy;
  const mx = ax + d.x - dx;
  const my = ay + d.y - dy;
  // In place, all but a move down and left, which Flash's order smears, are a memmove.
  const replaces = landsAsIs(store, source, mergeAlpha, alpha);
  const moves = replaces && !(source === store && d.y > sy && d.x < sx);
  const plain = moves && !source.holdsAlpha;
  if (plain && store.newerOnGpu && moveOnGpu(store, source, d, sx, sy, gaps)) {
    return;
  }

  // Take the destination first so a shared source or mask sees the
  // writable pixels after copy-on-write. A plain copy between
  // opaque stores moves whole words. A mask or a transparent destination
  // reads an opaque source at alpha 255, as a draw does.
  let into = plain ? store.movedPixelsIn(d) : store.pixelsIn(d);
  const raw = replaces && !store.transparent && source.holdsAlpha;
  store.holdsAlpha ||= raw;
  const pixels = source === store ? into : raw ? source.readable : source.drawable;
  const area = d.width * d.height;
  if (apart && store.movesPixels(into, replaces ? area >> MOVED_SHIFT : area)) {
    if (copyPlaced(store, source, rect, dx, dy, mergeAlpha, alpha, ax, ay)) {
      return;
    }

    // Refused, as rows past the module's width are: the store keeps the pixels elsewhere now.
    into = store.pixelsIn(d);
  }

  if (moves) {
    moveRows(store, into, source, pixels, d, sx, sy);
  } else {
    const replace = replaces || (store.transparent && !mergeAlpha);
    const done =
      source !== store && area >= NATIVE_OVER
        ? overBands(store, into, source, pixels, alpha, d, sx, sy, mx, my, replace)
        : 0;
    if (done < d.height) {
      if (source !== store && alpha === null) {
        overRows(store, into, source, pixels, d, sx, sy, done);
      } else {
        copyInOrder(store, into, source, pixels, alpha, d, sx, sy, mx, my, replace, done);
      }
    }
  }

  if (gaps.length > 0) {
    fillGaps(store, gaps, dx, dy, mergeAlpha, alpha, ax, ay);
  }

  store.changed(d);
}

/**
 * Whether the pixels land as they are, in place of what was there: an
 * opaque source's over anything, others only where nothing blends them.
 */
function landsAsIs(
  store: BitmapStore,
  source: BitmapStore,
  mergeAlpha: boolean,
  alpha: BitmapStore | null,
): boolean {
  return alpha === null && (!source.transparent || (store.transparent && !mergeAlpha));
}

/**
 * copyPixels where the store's pixels lie in native memory of their own
 * (copyTarget), from a source and through a mask that are other stores:
 * false, with nothing done, where they do not lie there now, or the module
 * takes no row so wide.
 */
function copyPlaced(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
  mergeAlpha: boolean,
  alpha: BitmapStore | null,
  ax: number,
  ay: number,
): boolean {
  const target = store.copyTarget;
  if (target === null) {
    return false;
  }

  // What of the rect lies within the source, the store and the mask: beyond the mask, the
  // destination is left as it was.
  let left = Math.max(0, -rect.x, -dx);
  let top = Math.max(0, -rect.y, -dy);
  let right = Math.min(rect.width, source.width - rect.x, store.width - dx);
  let bottom = Math.min(rect.height, source.height - rect.y, store.height - dy);
  if (alpha !== null) {
    left = Math.max(left, -ax);
    top = Math.max(top, -ay);
    right = Math.min(right, alpha.width - ax);
    bottom = Math.min(bottom, alpha.height - ay);
  }

  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) {
    return true;
  }

  let kind = COPY_OVER;
  let pixels: Uint32Array;
  if (landsAsIs(store, source, mergeAlpha, alpha)) {
    // As they are, an opaque store's own alphas into another among them.
    kind = COPY_MOVE;
    if (!source.holdsAlpha) {
      store.lastTaken = store.version;
      pixels = source.readable;
    } else {
      void store.readable;
      pixels = store.transparent ? source.drawable : source.readable;
      store.holdsAlpha ||= !store.transparent;
    }
  } else {
    void store.readable;
    pixels = source.drawable;
    if (store.transparent && !mergeAlpha) {
      kind = COPY_REPLACE;
    }
  }

  const x = dx + left;
  const y = dy + top;
  const copied = target.copy(
    kind,
    x,
    y,
    width,
    height,
    pixels,
    source.width,
    rect.x + left,
    rect.y + top,
    source.copySheet(),
    alpha === null ? null : alpha.readable,
    alpha === null ? 0 : alpha.width,
    ax + left,
    ay + top,
    alpha === null ? null : alpha.copySheet(),
  );
  if (!copied) {
    return false;
  }

  store.changedIn(x, y, width, height);
  return true;
}

/** Whether `rect` is all of `source`, lies whole in the store at (dx, dy) and is too small for the native module. */
function isSmallTile(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
): boolean {
  const { width, height } = rect;
  return (
    rect.x === 0 &&
    rect.y === 0 &&
    width === source.width &&
    height === source.height &&
    width > 0 &&
    height > 0 &&
    width * height < NATIVE_OVER &&
    dx >= 0 &&
    dy >= 0 &&
    dx + width <= store.width &&
    dy + height <= store.height
  );
}

/**
 * A tile (isSmallTile) stamped through its own alpha, which needs one read
 * per pixel, and no clipping or scratch.
 */
function copyTile(
  store: BitmapStore,
  source: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
): void {
  const { width, height } = rect;
  const to = { x: dx, y: dy, width, height };
  let into = store.pixelsIn(to);
  const pixels = source.readable;
  if (store.movesPixels(into, width * height)) {
    if (copyPlaced(store, source, rect, dx, dy, true, source, 0, 0)) {
      return;
    }

    into = store.pixelsIn(to);
  }

  const stride = store.width;
  let i = 0;
  for (let y = 0; y < height; y++) {
    let at = (dy + y) * stride + dx;
    for (let x = 0; x < width; x++, i++, at++) {
      const pixel = pixels[i];
      const a = pixel >>> 24;
      if (a === 255) {
        into[at] = pixel;
      } else if (a !== 0) {
        into[at] = over(scale(pixel, a), into[at]);
      }
    }
  }

  store.changed(to);
}

/** Pixels that land as they are at `d` moved in the store's texture, which holds its newest: whether they were. */
function moveOnGpu(
  store: BitmapStore,
  source: BitmapStore,
  d: PixelRect,
  sx: number,
  sy: number,
  gaps: readonly PixelRect[],
): boolean {
  const { width, height } = d;
  // A gap is empty.
  const empty = source.transparent ? 0 : 0xff000000;
  return store.onGpu(
    (copy) =>
      copy.copy(source, { x: sx, y: sy, width, height }, d.x, d.y) &&
      gaps.every((gap) => copy.fill(gap, empty)),
  );
}

/** Pixels that land as they are at `d`, from (sx, sy) of the source's: rows moved whole. */
function moveRows(
  store: BitmapStore,
  into: Uint32Array,
  source: BitmapStore,
  pixels: Uint32Array,
  d: PixelRect,
  sx: number,
  sy: number,
): void {
  const to = d.y * store.width + d.x;
  const from = sy * source.width + sx;
  if (source === store) {
    shiftRows(into, store.width, from, to, d.width, d.height);
  } else {
    transferRows(into, to, store.width, pixels, from, source.width, d.width, d.height);
  }
}

/** `width` by `height` of `pixels`, `stride` a row, moved within them from the index `from` to `to`, as a memmove. */
export function shiftRows(
  pixels: Uint32Array,
  stride: number,
  from: number,
  to: number,
  width: number,
  height: number,
): void {
  if (width === stride) {
    // Whole rows follow one another: a scroll of them is one move.
    pixels.copyWithin(to, from, from + width * height);
    return;
  }

  // Each row is read before it is written over: from the bottom up for a move down.
  for (let r = 0; r < height; r++) {
    const row = (to > from ? height - 1 - r : r) * stride;
    pixels.copyWithin(to + row, from + row, from + row + width);
  }
}

/**
 * Pixels blended from another store, or scaled by a mask's alpha where they
 * `replace`, in the native module, whole bands of rows at a time: how many
 * rows were, none where a mask lacks a sample for a pixel, or where the
 * store is its own mask, which earlier writes can affect. Smaller copies
 * cost less in the loops below than the transfer to Wasm.
 */
function overBands(
  store: BitmapStore,
  into: Uint32Array,
  source: BitmapStore,
  pixels: Uint32Array,
  alpha: BitmapStore | null,
  d: PixelRect,
  sx: number,
  sy: number,
  mx: number,
  my: number,
  replace: boolean,
): number {
  const covered =
    alpha === null ||
    (alpha !== store &&
      mx >= 0 &&
      my >= 0 &&
      mx + d.width <= alpha.width &&
      my + d.height <= alpha.height);
  const kernel = covered ? bitmapKernel() : null;
  if (kernel === null) {
    return 0;
  }

  const op =
    alpha === null
      ? OVER
      : {
          op: "over" as const,
          mask: { pixels: alpha.readable, width: alpha.width, x: mx, y: my, replace },
        };
  const clear = store.transparent || store.holdsAlpha;
  return kernel.copyBands(into, store.width, pixels, source.width, d, sx, sy, clear, op).row;
}

/** Pixels blended over the store's from another one, with no mask, from row `first` of `d` on. */
function overRows(
  store: BitmapStore,
  into: Uint32Array,
  source: BitmapStore,
  pixels: Uint32Array,
  d: PixelRect,
  sx: number,
  sy: number,
  first: number,
): void {
  const { width, height } = d;
  for (let r = first; r < height; r++) {
    const to = (d.y + r) * store.width + d.x;
    const from = (sy + r) * source.width + sx;
    for (let c = 0; c < width; c++) {
      const p = pixels[from + c];
      const sa = p >>> 24;
      if (sa === 255) {
        into[to + c] = p;
      } else if (sa !== 0) {
        into[to + c] = over(p, into[to + c]);
      }
    }
  }
}

/**
 * Pixels copied one at a time from row `first` of `d` on, through a mask or
 * within one store, in the order Flash takes, which in place reads what it
 * already wrote in one direction (Ruffle's bitmapdata_copypixels_self): rows
 * bottom-up when the copy moves down without moving left, columns right to
 * left when it moves right.
 */
function copyInOrder(
  store: BitmapStore,
  into: Uint32Array,
  source: BitmapStore,
  pixels: Uint32Array,
  alpha: BitmapStore | null,
  d: PixelRect,
  sx: number,
  sy: number,
  mx: number,
  my: number,
  replace: boolean,
  first: number,
): void {
  const { width, height } = d;
  const mask = alpha === null ? null : alpha.readable;
  const maskWidth = alpha === null ? 0 : alpha.width;
  const maskHeight = alpha === null ? 0 : alpha.height;
  const up = source === store && d.y > sy && d.x >= sx;
  const left = source === store && d.x > sx;
  // When the destination is also the mask, adl reads each mask row
  // before writing it, top to bottom. Follow the mask's order. Only
  // save source rows where that conflicts with the in-place move.
  const shared = alpha === store;
  const reverse = shared && d.y === my ? d.x > mx : left;
  const saveRow = source === store && d.y === sy && left !== reverse;
  const shift = d.y - sy;
  const saveRows =
    shared && up && d.y !== my && d.x - sx < width && shift < height ? height - shift : 0;
  // A row is needed just until the copy passes it. A one-row
  // scroll, for instance, alternates between two rows of scratch.
  const slots = saveRows ? Math.min(shift + 1, saveRows) : Number(saveRow);
  const saved = scratchWords(slots * width);

  // Distinct source and destination columns need no scratch, but
  // writes can still change a mask row the next iteration will read.
  const bottomUp = up && (!shared || d.y === my);
  const start = mask ? Math.max(0, -mx) : 0;
  const past = mask ? Math.min(width, maskWidth - mx) : width;
  const count = past - start;
  const forceAlpha = mask && source === store && store.holdsAlpha ? 0xff000000 : 0;
  for (let r = first; r < height; r++) {
    const row = bottomUp ? height - 1 - r : r;
    const to = (d.y + row) * store.width + d.x;
    let from = (sy + row) * source.width + sx;
    let read = pixels;
    if (saveRow || row < saveRows) {
      const at = (d.y + row) * source.width + sx;
      transferRows(saved, (row % slots) * width, width, pixels, at, source.width, width, 1);
    }

    if (saveRow || (saveRows && row >= shift)) {
      read = saved;
      from = ((row - shift) % slots) * width;
    }

    // Save aliased rows above even when this row falls outside the mask.
    const y = my + row;
    if (mask && (y < 0 || y >= maskHeight)) {
      continue;
    }

    const maskFrom = y * maskWidth + mx;
    for (let c = 0; c < count; c++) {
      const i = reverse ? past - 1 - c : start + c;
      let p = read[from + i];
      if (mask) {
        const a = mask[maskFrom + i] >>> 24;
        if (a === 0) {
          if (replace) {
            into[to + i] = 0;
          }
          continue;
        }

        p |= forceAlpha;
        if (a !== 255) {
          p = scale(p, a);
        }
      }

      into[to + i] = replace || p >>> 24 === 255 ? p : over(p, into[to + i]);
    }
  }
}

/**
 * The parts of an in-place copy Flash leaves empty: moved right and down
 * by no more than its size, the rect is written whole from (dx, dy), and
 * what of it lies left of or above the bitmap reads as nothing, where any
 * other move (or another source) clips it and moves the point with it.
 * Within the store, and apart; none for any other copy.
 */
export function copyGaps(
  store: BitmapStore,
  rect: PixelRect,
  dx: number,
  dy: number,
): readonly PixelRect[] {
  // Where the source's (0, 0) lands.
  const kx = dx - rect.x;
  const ky = dy - rect.y;
  if (
    (rect.x >= 0 && rect.y >= 0) ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    kx < 0 ||
    ky < 0 ||
    kx > rect.width ||
    ky > rect.height
  ) {
    return NO_GAPS;
  }

  const right = dx + rect.width;
  const bottom = dy + rect.height;
  const left = store.clip({ x: dx, y: dy, width: Math.min(kx, right) - dx, height: rect.height });
  const x0 = Math.max(dx, kx);
  const top = store.clip({ x: x0, y: dy, width: right - x0, height: Math.min(ky, bottom) - dy });
  return [left, top].filter((r): r is PixelRect => r !== null);
}

/**
 * The gaps of a copy in place written, as an empty pixel copied: a
 * transparent bitmap's are what Flash's memory held there, taken as
 * transparent; an opaque one's Flash reads back as 0, alpha and all, and
 * draws black, which this keeps them, as opaque black.
 */
function fillGaps(
  store: BitmapStore,
  gaps: readonly PixelRect[],
  dx: number,
  dy: number,
  mergeAlpha: boolean,
  alpha: BitmapStore | null,
  ax: number,
  ay: number,
): void {
  const empty = store.transparent ? 0 : 0xff000000;
  const replace = store.transparent && !mergeAlpha;
  for (const gap of gaps) {
    const into = store.pixelsIn(gap);
    for (let y = gap.y; y < gap.y + gap.height; y++) {
      for (let x = gap.x; x < gap.x + gap.width; x++) {
        let p = empty;
        if (alpha) {
          const mx = ax + x - dx;
          const my = ay + y - dy;
          if (mx < 0 || my < 0 || mx >= alpha.width || my >= alpha.height) {
            continue;
          }

          p = scale(p, alpha.readable[my * alpha.width + mx] >>> 24);
        }

        const i = y * store.width + x;
        into[i] = replace ? p : over(p, into[i]);
      }
    }
  }
}
