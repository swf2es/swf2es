import type { Matrix } from "@swf2es/format";
import type { Container, StaticTextObject } from "../display/display.js";
import { concat, halfEven } from "../display/geometry.js";
import type { StaticTextSnapshot } from "./snapshot.js";
import type { PlacedGlyph } from "./static.js";

/** From the authored glyph coordinates in twips to the snapshot container in pixels. */
function glyphMatrix(object: StaticTextObject): Matrix {
  const local = object.definition.definition.matrix;
  const m = concat({ ...local, tx: local.tx / 20, ty: local.ty / 20 }, object.matrix);
  m.a = perTwip(m.a);
  m.b = perTwip(m.b);
  m.c = perTwip(m.c);
  m.d = perTwip(m.d);
  return m;
}

/** A matrix's entry for coordinates in twips, by way of a single float of 20 times it, as Flash's: 1.3 gives 0.065. */
const perTwip = (v: number): number => Math.fround(v * 20) / 400;

/** Flash reports the transformed corners to the nearest twip. */
const twip = (v: number): number => halfEven(v * 20) / 20;

class GlyphBox {
  x0 = 0;
  y0 = 0;
  x1 = 0;
  y1 = 0;
  x2 = 0;
  y2 = 0;
  x3 = 0;
  y3 = 0;
  x = 0;
  y = 0;

  set(m: Matrix, g: PlacedGlyph): void {
    const scale = g.height / g.font.em;
    const advance = g.glyph.advance * scale;
    const top = -g.font.ascent * scale;
    const bottom = g.font.descent * scale;
    this.x = m.a * g.x + m.c * g.y + m.tx;
    this.y = m.b * g.x + m.d * g.y + m.ty;
    this.x0 = twip(this.x + m.c * bottom);
    this.y0 = twip(this.y + m.d * bottom);
    this.x1 = twip(this.x + m.a * advance + m.c * bottom);
    this.y1 = twip(this.y + m.b * advance + m.d * bottom);
    this.x2 = twip(this.x + m.a * advance + m.c * top);
    this.y2 = twip(this.y + m.b * advance + m.d * top);
    this.x3 = twip(this.x + m.c * top);
    this.y3 = twip(this.y + m.d * top);
    this.x = twip(this.x);
    this.y = twip(this.y);
  }
}

export type SnapshotRecord<T> = (
  indexInRun: number,
  selected: boolean,
  glyph: PlacedGlyph,
  matrix: Matrix,
  box: GlyphBox,
) => T;

/** Both VMs report one record per glyph, but create different ActionScript objects. */
export function snapshotRuns<T>(
  snapshot: StaticTextSnapshot,
  root: Container | null,
  beginIndex: number,
  endIndex: number,
  record: SnapshotRecord<T>,
): T[] {
  const result: T[] = [];
  const owner = snapshot.liveOwner(root);
  if (!owner) {
    return result;
  }

  const length = snapshot.text.length;
  const from = Math.max(0, Math.min(length - 1, beginIndex));
  const to = Math.max(from, Math.min(length - 1, endIndex)) + 1;
  const box = new GlyphBox();
  for (const span of snapshot.spans) {
    if (span.start >= to) {
      break;
    }

    if (span.end <= from) {
      continue;
    }

    const object = snapshot.textAt(owner, span);
    if (!object) {
      continue;
    }

    const ends = object.snapshotRecordEnds;
    const glyphs = object.glyphs.glyphs;
    const m = glyphMatrix(object);
    let rec = 0;
    for (
      let i = Math.max(0, from - span.start);
      i < Math.min(glyphs.length, span.end - span.start, to - span.start);
      i++
    ) {
      while (rec + 1 < ends.length && i >= ends[rec]) {
        rec++;
      }

      const g = glyphs[i];
      box.set(m, g);
      result.push(
        record(i - (rec ? ends[rec - 1] : 0), Boolean(object.glyphs.selected?.[i]), g, m, box),
      );
    }
  }

  return result;
}

export function hitSnapshot(
  snapshot: StaticTextSnapshot,
  root: Container | null,
  x: number,
  y: number,
  maxDistance: number,
): number {
  const owner = snapshot.liveOwner(root);
  if (!owner) {
    return -1;
  }

  const px = Math.trunc(x * 20);
  const py = Math.trunc(y * 20);
  // Flash squares a signed 32-bit twip radius. At 32767 pixels either sign
  // requests the full search, which stops short of 32767 twips.
  const furthestSquared = 0x7fff ** 2 - 1;
  const radius = Math.trunc(maxDistance * 20);
  let limit =
    Math.abs(maxDistance) >= 0x7fff
      ? furthestSquared
      : Math.min(furthestSquared, Math.imul(radius, radius));
  let nearest = -1;
  for (const span of snapshot.spans) {
    const object = snapshot.textAt(owner, span);
    if (!object) {
      continue;
    }

    const glyphs = object.glyphs.glyphs;
    const m = glyphMatrix(object);
    const a = m.a * 20,
      b = m.b * 20,
      c = m.c * 20,
      d = m.d * 20;
    const det = a * d - b * c;
    const dx = px - m.tx * 20;
    const dy = py - m.ty * 20;
    const localX = (dx * d - dy * c) / det;
    const localY = (dy * a - dx * b) / det;
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      const scale = g.height / g.font.em;
      // Flash inverts the glyph placement before comparing font metrics.
      // A singular placement falls back to the identity in font space.
      const gx = det && scale ? (localX - g.x) / scale : px;
      const gy = det && scale ? (localY - g.y) / scale : py;
      if (gx >= 0 && gx <= g.glyph.advance && gy >= -g.font.ascent && gy <= g.font.descent) {
        return span.start + i;
      }

      if (limit > 0) {
        const cx = g.x + (g.glyph.advance * scale) / 2;
        const cy = g.y + ((g.font.descent - g.font.ascent) * scale) / 2;
        const gapX = halfEven((m.a * cx + m.c * cy + m.tx) * 20) - px;
        const gapY = halfEven((m.b * cx + m.d * cy + m.ty) * 20) - py;
        const distance = gapX * gapX + gapY * gapY;
        if (distance < limit || (distance === limit && nearest < 0)) {
          nearest = span.start + i;
          limit = distance;
        }
      }
    }
  }

  return nearest;
}
