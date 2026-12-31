/**
 * Floats a row: an object's transform on the stage and its colour
 * transform, four texels of a float texture. The linear part; the
 * translation, then the line its draws read their texture on (line), or 0,
 * and a radial gradient's focal point (radial), or 0, both of which a
 * gradient drawn enlarged says more in (lineFrom, radialFrom); the
 * multipliers; the offsets, over 255.
 */
export const ROW_FLOATS = 16;
/** Where a row holds the line its draws read their texture on (line), and a radial's focal point (radial). */
export const ROW_LINE = 6;
export const ROW_RADIAL = 7;
/**
 * What a radial gradient's row (radial) adds to its focal point in the
 * translation's last float: 0 there is any other draw's.
 */
export const RADIAL = 2;
/**
 * What it adds for each entry its ramp is read no lower than (radial's
 * `least`): wider than a focal point's span, so that each is told apart.
 */
export const RADIAL_LEAST_STEP = 4;
/** Rows a line of the rows' texture. */
export const ROWS_A_LINE = 256;
/**
 * Floats of a span from which Rows.append copies through a view: below
 * it, copying by index costs less than making the view.
 */
const SPAN_VIEW_FLOATS = 4 * ROW_FLOATS;

/** The rows of a frame's draws, written in order and uploaded together. */
export class Rows {
  data = new Float32Array(ROWS_A_LINE * ROW_FLOATS);
  count = 0;

  /** Written from the first row again, as a frame starts. */
  reset(): void {
    this.count = 0;
  }

  /** The rows from `count` on taken off, as rows written only to be compared are. */
  truncate(count: number): void {
    this.count = count;
  }

  /** Rows `first` to `end` of `from` written after these, as they were: the index of the first. */
  append(from: Rows, first: number, end: number): number {
    const row = this.count;
    this.count += end - first;
    if (this.count * ROW_FLOATS > this.data.length) {
      let length = this.data.length * 2;
      while (this.count * ROW_FLOATS > length) {
        length *= 2;
      }

      const grown = new Float32Array(length);
      grown.set(this.data.subarray(0, row * ROW_FLOATS));
      this.data = grown;
    }

    // A short span by index, as a view to copy from would be an allocation each span; a long one
    // through the view, which copies it much faster.
    const source = from.data;
    const data = this.data;
    const start = first * ROW_FLOATS;
    const last = end * ROW_FLOATS;
    if (last - start < SPAN_VIEW_FLOATS) {
      for (let i = start, to = row * ROW_FLOATS; i < last; i++, to++) {
        data[to] = source[i];
      }
    } else {
      data.set(source.subarray(start, last), row * ROW_FLOATS);
    }

    return row;
  }

  /**
   * A row for the transform at `places[at]`, a b c d tx ty: numbers a
   * caller keeps in a typed array, so that none are boxed passing them.
   */
  addPlaced(places: Float64Array, at: number, ct: ColorRow | null): number {
    // Written here, not passed to add, which would box them where it is not inlined.
    const row = this.next();
    const out = this.data;
    const to = row * ROW_FLOATS;
    out[to] = places[at];
    out[to + 1] = places[at + 1];
    out[to + 2] = places[at + 2];
    out[to + 3] = places[at + 3];
    out[to + 4] = places[at + 4];
    out[to + 5] = places[at + 5];
    this.color(to, ct);
    return row;
  }

  /** A row for the translation of the transform at `places[at]` alone. */
  addTranslated(places: Float64Array, at: number, ct: ColorRow | null): number {
    const row = this.next();
    const out = this.data;
    const to = row * ROW_FLOATS;
    out[to] = 1;
    out[to + 1] = 0;
    out[to + 2] = 0;
    out[to + 3] = 1;
    out[to + 4] = places[at + 4];
    out[to + 5] = places[at + 5];
    this.color(to, ct);
    return row;
  }

  /**
   * A row for the transform `m` and, unless null, the colour transform's
   * multipliers and offsets `ct`: its index.
   */
  add(
    a: number,
    b: number,
    c: number,
    d: number,
    tx: number,
    ty: number,
    ct: ColorRow | null,
  ): number {
    const row = this.next();
    const out = this.data;
    const at = row * ROW_FLOATS;
    out[at] = a;
    out[at + 1] = b;
    out[at + 2] = c;
    out[at + 3] = d;
    out[at + 4] = tx;
    out[at + 5] = ty;
    this.color(at, ct);
    return row;
  }

  /**
   * Row `row`'s draws read their texture on its line `line` alone, whatever
   * their texels' v: a ramp kept as a line of a texture of many, so that
   * instances whose ramps differ need not each take a texture of their own,
   * each of which takes one of the fill program's slots and ends a run as
   * they run out.
   */
  line(row: number, line: number): void {
    this.data[row * ROW_FLOATS + ROW_LINE] = line + 0.5;
  }

  /**
   * Row `row`'s draws are a radial gradient's, their texels its square's
   * place (a unit its radius), from which the fill program finds each
   * fragment's place on the ramp, out from `focal` on the x axis (-1 to 1),
   * read no lower than entry `least`.
   */
  radial(row: number, focal: number, least = 0): void {
    this.data[row * ROW_FLOATS + ROW_RADIAL] = focal + RADIAL + least * RADIAL_LEAST_STEP;
  }

  /**
   * As `line`, for a linear gradient read `by[0]` texels on from where its
   * vertices say: by the line's sign, that where a radial gradient has its
   * focal point.
   */
  lineFrom(row: number, line: number, by: Float64Array): void {
    const at = row * ROW_FLOATS;
    this.data[at + ROW_LINE] = -(line + 0.5);
    this.data[at + ROW_RADIAL] = by[0];
  }

  /**
   * The last row's draws, a radial gradient's (radial), are read `by` on
   * from where their vertices say, x and y in its square's place: by the
   * focal point's sign, the two in a row taken here, after its own. The row
   * is taken where they are read there too, `by` null, so that the rows
   * after it keep their numbers as an object moves on and off the places
   * its gradient is read at: the table of a run's rows then stands.
   */
  radialFrom(by: Float64Array | null): void {
    const focal = (this.count - 1) * ROW_FLOATS + ROW_RADIAL;
    const at = this.next() * ROW_FLOATS;
    this.data.fill(0, at, at + ROW_FLOATS);
    if (by) {
      this.data[focal] = -this.data[focal];
      this.data[at] = by[0];
      this.data[at + 1] = by[1];
    }
  }

  /** A row taken, the store grown for it: its index. */
  private next(): number {
    const row = this.count++;
    if (this.count * ROW_FLOATS > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }

    return row;
  }

  /** The row at `data[at]` coloured by `ct`, or by nothing where it is null. */
  private color(at: number, ct: ColorRow | null): void {
    const out = this.data;
    out[at + ROW_LINE] = 0;
    out[at + ROW_RADIAL] = 0;
    out[at + 8] = ct ? ct.rMul : 1;
    out[at + 9] = ct ? ct.gMul : 1;
    out[at + 10] = ct ? ct.bMul : 1;
    out[at + 11] = ct ? ct.aMul : 1;
    out[at + 12] = ct ? ct.rAdd / 255 : 0;
    out[at + 13] = ct ? ct.gAdd / 255 : 0;
    out[at + 14] = ct ? ct.bAdd / 255 : 0;
    out[at + 15] = ct ? ct.aAdd / 255 : 0;
  }
}

/** A colour transform as Flash gives one: multipliers, and offsets from -255 to 255. */
export interface ColorRow {
  rMul: number;
  gMul: number;
  bMul: number;
  aMul: number;
  rAdd: number;
  gAdd: number;
  bAdd: number;
  aAdd: number;
}
