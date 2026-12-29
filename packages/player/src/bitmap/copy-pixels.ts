// BitmapData.copyPixels: which way a copy of one store's pixels into another,
// or within one, goes.
import { COPY_MOVE, COPY_OVER, COPY_REPLACE, over, transferRows } from "@swf2es/native/render";
import type { BitmapStore } from "./bitmap.js";
import { bitmapKernel } from "./kernel.js";
import { scale } from "./pixel-format.js";
import type { PixelRect } from "./pixel-rect.js";
import { SCRATCH } from "./pixel-words.js";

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
  if (alpha && !alpha.transparent) {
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

  // A tile stamped through its own alpha needs one read per pixel. A
  // whole tile inside the destination also needs no clipping or scratch.
  if (
    alpha === source &&
    source !== store &&
    mergeAlpha &&
    rect.x === 0 &&
    rect.y === 0 &&
    ax === 0 &&
    ay === 0 &&
    rect.width === source.width &&
    rect.height === source.height &&
    rect.width > 0 &&
    rect.height > 0 &&
    rect.width * rect.height < NATIVE_OVER &&
    dx >= 0 &&
    dy >= 0 &&
    dx + rect.width <= store.width &&
    dy + rect.height <= store.height
  ) {
    const to = { x: dx, y: dy, width: rect.width, height: rect.height };
    const into = store.pixelsIn(to);
    const pixels = source.readable;
    if (
      store.movesPixels(into, rect.width * rect.height) &&
      copyPlaced(store, source, rect, dx, dy, mergeAlpha, alpha, ax, ay)
    ) {
      return;
    }

    let i = 0;
    for (let y = 0; y < rect.height; y++) {
      let at = (dy + y) * store.width + dx;
      for (let x = 0; x < rect.width; x++, i++, at++) {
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
    return;
  }

  const gaps = source === store ? copyGaps(store, rect, dx, dy) : NO_GAPS;
  // The point and alpha point as given, which the gaps are written from.
  const gx = dx;
  const gy = dy;
  const gax = ax;
  const gay = ay;
  const s = source.clip(rect);
  const d =
    s &&
    store.clip({ x: dx + s.x - rect.x, y: dy + s.y - rect.y, width: s.width, height: s.height });
  if (!s || !d) {
    if (gaps.length) {
      fillGaps(store, gaps, source, gx, gy, mergeAlpha, alpha, gax, gay);
      store.changed(gaps[0]);
    }

    return;
  }

  dx += s.x - rect.x;
  dy += s.y - rect.y;
  ax += s.x - rect.x;
  ay += s.y - rect.y;
  const sx = s.x + (d.x - dx);
  const sy = s.y + (d.y - dy);
  ax += d.x - dx;
  ay += d.y - dy;
  // A plain replacement, where the pixels land as they are: an opaque
  // source's go over anything unchanged, and a gap is empty. In place,
  // all but a move down and left, which Flash's order smears, are a
  // memmove.
  const replaces = !alpha && (!source.transparent || (store.transparent && !mergeAlpha));
  const smears = source === store && d.y > sy && d.x < sx;
  if (
    replaces &&
    !source.holdsAlpha &&
    !smears &&
    store.onGpu(
      (copy) =>
        copy.copy(source, { x: sx, y: sy, width: d.width, height: d.height }, d.x, d.y) &&
        gaps.every((gap) => copy.fill(gap, source.transparent ? 0 : 0xff000000)),
    )
  ) {
    return;
  }

  // In place, in Flash's order, which reads what it already wrote in one
  // direction (Ruffle's bitmapdata_copypixels_self): rows bottom-up when
  // the copy moves down without moving left, columns right to left when
  // it moves right.
  const up = source === store && d.y > sy && d.x >= sx;
  const left = source === store && d.x > sx;
  // Take the destination first so a shared source or mask sees the
  // writable pixels after copy-on-write. A plain copy between
  // opaque stores moves whole words. A mask or a transparent destination
  // reads an opaque source at alpha 255, as a draw does.
  const into =
    replaces && !source.holdsAlpha && !smears ? store.movedPixelsIn(d) : store.pixelsIn(d);
  const raw = replaces && !store.transparent && source.holdsAlpha;
  store.holdsAlpha ||= raw;
  const pixels =
    source === store ? into : source.holdsAlpha && !raw ? source.drawable : source.readable;
  const mask = alpha?.readable ?? null;
  const maskWidth = alpha?.width ?? 0;
  const maskHeight = alpha?.height ?? 0;

  const area = d.width * d.height;
  if (
    apart &&
    store.movesPixels(into, replaces ? area >> MOVED_SHIFT : area) &&
    copyPlaced(store, source, rect, gx, gy, mergeAlpha, alpha, gax, gay)
  ) {
    return;
  }

  if (replaces && !smears) {
    const to = d.y * store.width + d.x;
    const from = sy * source.width + sx;
    if (into !== pixels) {
      transferRows(into, to, store.width, pixels, from, source.width, d.width, d.height);
    } else if (d.width === store.width && d.width === source.width) {
      // An in-place scroll of whole rows is one memmove.
      into.copyWithin(to, from, from + d.width * d.height);
    } else {
      for (let r = 0; r < d.height; r++) {
        const row = up ? d.height - 1 - r : r;
        const start = from + row * source.width;
        into.copyWithin(to + row * store.width, start, start + d.width);
      }
    }

    fillGaps(store, gaps, source, gx, gy, mergeAlpha, alpha, gax, gay);
    store.changed(d);
    return;
  }

  const blend = mergeAlpha || !store.transparent;
  let copied = 0;
  if (source !== store && (mask || blend) && d.width * d.height >= NATIVE_OVER) {
    // Stage whole bands only when every pixel has a mask sample and
    // earlier writes cannot affect the source or mask. Smaller copies
    // cost less in the loops below than the transfer to Wasm.
    const covered =
      !mask ||
      (alpha !== store &&
        ax >= 0 &&
        ay >= 0 &&
        ax + d.width <= maskWidth &&
        ay + d.height <= maskHeight);
    const kernel = covered ? bitmapKernel() : null;
    if (kernel) {
      const op = mask
        ? {
            op: "over" as const,
            mask: { pixels: mask, width: maskWidth, x: ax, y: ay, replace: !blend },
          }
        : OVER;
      copied = kernel.copyBands(
        into,
        store.width,
        pixels,
        source.width,
        d,
        sx,
        sy,
        store.transparent || store.holdsAlpha,
        op,
      ).row;
      if (copied === d.height) {
        store.changed(d);
        return;
      }
    }
  }

  if (!mask && source !== store && blend) {
    for (let r = copied; r < d.height; r++) {
      const to = (d.y + r) * store.width + d.x;
      const from = (sy + r) * source.width + sx;
      for (let c = 0; c < d.width; c++) {
        const p = pixels[from + c];
        const sa = p >>> 24;
        if (sa === 255) {
          into[to + c] = p;
        } else if (sa !== 0) {
          into[to + c] = over(p, into[to + c]);
        }
      }
    }

    store.changed(d);
    return;
  }

  // When the destination is also the mask, adl reads each mask row
  // before writing it, top to bottom. Follow the mask's order. Only
  // save source rows where that conflicts with the in-place move.
  const shared = alpha === store;
  const reverse = shared && d.y === ay ? d.x > ax : left;
  const saveRow = source === store && d.y === sy && left !== reverse;
  const shift = d.y - sy;
  const saveRows =
    shared && up && d.y !== ay && d.x - sx < d.width && shift < d.height ? d.height - shift : 0;
  // A row is needed just until the copy passes it. A one-row
  // scroll, for instance, alternates between two rows of scratch.
  const slots = saveRows ? Math.min(shift + 1, saveRows) : Number(saveRow);
  const length = slots * d.width;
  const saved = length <= SCRATCH.length ? SCRATCH : new Uint32Array(length);

  // Distinct source and destination columns need no scratch, but
  // writes can still change a mask row the next iteration will read.
  const bottomUp = up && (!shared || d.y === ay);
  const first = mask ? Math.max(0, -ax) : 0;
  const past = mask ? Math.min(d.width, maskWidth - ax) : d.width;
  const count = past - first;
  const replace = replaces || !blend;
  const forceAlpha = mask && source === store && store.holdsAlpha ? 0xff000000 : 0;
  for (let r = copied; r < d.height; r++) {
    const row = bottomUp ? d.height - 1 - r : r;
    const to = (d.y + row) * store.width + d.x;
    let from = (sy + row) * source.width + sx;
    let read = pixels;
    if (saveRow || row < saveRows) {
      const start = (d.y + row) * source.width + sx;
      transferRows(
        saved,
        (row % slots) * d.width,
        d.width,
        pixels,
        start,
        source.width,
        d.width,
        1,
      );
    }

    if (saveRow || (saveRows && row >= shift)) {
      read = saved;
      from = ((row - shift) % slots) * d.width;
    }

    // Save aliased rows above even when this row falls outside the mask.
    const my = ay + row;
    if (mask && (my < 0 || my >= maskHeight)) {
      continue;
    }

    const maskFrom = my * maskWidth + ax;
    for (let c = 0; c < count; c++) {
      const i = reverse ? past - 1 - c : first + c;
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

  fillGaps(store, gaps, source, gx, gy, mergeAlpha, alpha, gax, gay);
  store.changed(d);
}

/**
 * copyPixels where the store's pixels lie in a native memory of their
 * own, from a source and through a mask that are other stores: false,
 * with nothing done, where they do not lie there now, or the module
 * takes no row so wide. Pixels that do were taken to be written, so that
 * they are neither shared with a clone nor behind a fill of the whole.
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
  if (alpha === null && (!source.transparent || (store.transparent && !mergeAlpha))) {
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
 * The gaps of an in-place copy written, as an empty pixel copied: a
 * transparent bitmap's are what Flash's memory held there, taken as
 * transparent; an opaque one's Flash reads back as 0, alpha and all, and
 * draws black, which this keeps them, as opaque black.
 */
function fillGaps(
  store: BitmapStore,
  gaps: readonly PixelRect[],
  source: BitmapStore,
  dx: number,
  dy: number,
  mergeAlpha: boolean,
  alpha: BitmapStore | null,
  ax: number,
  ay: number,
): void {
  const empty = source.transparent ? 0 : 0xff000000;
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
        into[i] = composite(store, p, into[i], mergeAlpha);
      }
    }
  }
}

/** A copied pixel `p` on `d`: over it into an opaque store or merging, else in its place. */
function composite(store: BitmapStore, p: number, d: number, mergeAlpha: boolean): number {
  return !store.transparent || mergeAlpha ? over(p, d) : p;
}
