// The samples of an MP4's track, a frame of pictures or of sound each: when
// each is due, and where in the file it is (ISO/IEC 14496-12, 8.6 and 8.7).
// The tables are in runs, and a file of hours has some hundred thousand
// samples: nothing is made of them but the places a walk through them is
// at, so that a file is ready to play as soon as its index is there, and a
// table costs no more than the bytes it has, whatever it says.
import { boxIn, long, viewOf } from "./mp4-boxes.js";

/** A table's rows of 32-bit numbers: as many as it says, or as its box has room for. */
class Rows {
  readonly count: number;
  private readonly view: DataView;

  /** `table`: the box's content; the rows come after its version, its flags and their number, at `from`. */
  constructor(
    table: Uint8Array,
    private readonly columns: number,
    private readonly from = 8,
  ) {
    this.view = viewOf(table);
    const room = Math.max(0, Math.floor((table.length - from) / (columns * 4)));
    this.count = room === 0 ? 0 : Math.min(this.view.getUint32(from - 4), room);
  }

  at(row: number, column = 0): number {
    return this.view.getUint32(this.from + (row * this.columns + column) * 4);
  }

  /** The same as a number with a sign. */
  signedAt(row: number, column: number): number {
    return this.at(row, column) | 0;
  }

  /** The row's first two columns as one number of 64 bits. */
  longAt(row: number): number {
    return long(this.view, this.from + row * this.columns * 4);
  }
}

/** A track's tables, its `stbl` box. */
export class SampleTables {
  /** How many samples there are. */
  readonly count: number;
  /** All of one size, or 0 where `sizes` has each one's. */
  readonly size: number;
  readonly sizes: Rows | null;
  /** How many samples in a row last how long; the last of them for the rest. */
  readonly times: Rows;
  /** How many in a row are shown how long after they are decoded; null where all are at once. */
  readonly shifts: Rows | null;
  /** From which chunk on, counted from 1, a chunk has how many samples, and which description they have. */
  readonly runs: Rows;
  /** Where each chunk starts, in `wide` rows with 64 bits. */
  readonly chunks: Rows;
  readonly wide: boolean;
  /** The samples decoding can start at, from the first on; the first alone where the file names none, as Flash has it. */
  readonly keys: Uint32Array;
  /** Whether the file names them. */
  readonly keyed: boolean;

  /** Null where there are no samples to be had. */
  static of(stbl: Uint8Array): SampleTables | null {
    const [times, sizes, runs, chunks] = ["stts", "stsz", "stsc", "stco"].map((name) =>
      boxIn(stbl, name),
    );
    const wide = chunks ? null : boxIn(stbl, "co64");
    const places = chunks ?? wide;
    if (!times || !sizes || sizes.length < 12 || !runs || !places) {
      return null;
    }

    const tables = new SampleTables(stbl, times, sizes, runs, places, wide !== null);
    return tables.count > 0 && tables.times.count > 0 ? tables : null;
  }

  private constructor(
    stbl: Uint8Array,
    times: Uint8Array,
    sizes: Uint8Array,
    runs: Uint8Array,
    chunks: Uint8Array,
    wide: boolean,
  ) {
    const view = viewOf(sizes);
    const shifts = boxIn(stbl, "ctts");
    const keys = boxIn(stbl, "stss");
    this.size = view.getUint32(4);
    this.sizes = this.size > 0 ? null : new Rows(sizes, 1, 12);
    this.times = new Rows(times, 2);
    this.shifts = shifts && new Rows(shifts, 2);
    this.runs = new Rows(runs, 3);
    this.chunks = new Rows(chunks, wide ? 2 : 1);
    this.wide = wide;
    const count = this.sizes?.count ?? view.getUint32(8);
    this.count = Math.min(count, this.placed());
    const named = this.keysOf(keys && new Rows(keys, 1));
    this.keyed = named.length > 0;
    this.keys = this.keyed ? named : new Uint32Array(1);
  }

  /** Where the chunk after those of `run` is, which is at `chunk`, both counted from 0. */
  runEnd(run: number, chunk: number): number {
    const next = run + 1 < this.runs.count ? this.runs.at(run + 1) - 1 : Number.POSITIVE_INFINITY;
    return Math.min(this.chunks.count, Math.max(next, chunk));
  }

  /** How many samples the chunks have room for. */
  private placed(): number {
    let samples = 0;
    let chunk = 0;
    for (let run = 0; run < this.runs.count && chunk < this.chunks.count; run++) {
      const end = this.runEnd(run, chunk);
      samples += (end - chunk) * this.runs.at(run, 1);
      chunk = end;
    }

    return samples;
  }

  /** `rows`, samples counted from 1, without those that are none or out of order. */
  private keysOf(rows: Rows | null): Uint32Array {
    const keys = new Uint32Array(rows?.count ?? 0);
    let count = 0;
    let least = 1;
    for (let row = 0; row < keys.length; row++) {
      const key = (rows as Rows).at(row);
      if (key >= least && key <= this.count) {
        keys[count++] = key - 1;
        least = key + 1;
      }
    }

    return keys.subarray(0, count);
  }

  /**
   * The last sample that starts before `time`, in the track's units; the
   * first where none does.
   */
  before(time: number): number {
    const { times, count } = this;
    let sample = 0;
    let from = 0;
    for (let row = 0; ; row++) {
      const many = row === times.count - 1 ? Number.POSITIVE_INFINITY : times.at(row);
      const length = times.at(row, 1);
      let passed = many;
      if (from >= time) {
        passed = 0;
      } else if (length > 0) {
        passed = Math.min(many, Math.ceil((time - from) / length));
      }

      if (passed < many || sample + many >= count) {
        return Math.max(0, Math.min(count, sample + passed) - 1);
      }

      sample += many;
      from += many * length;
    }
  }

  /** The last key frame at or before `sample`; the first sample where there is none. */
  keyBefore(sample: number): number {
    const { keys } = this;
    let low = 0;
    let high = keys.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (keys[middle] <= sample) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    return low === 0 ? 0 : keys[low - 1];
  }
}

/** A walk through a track's samples, from one to the next or on to a later one. */
export class SampleWalk {
  /** The sample it is at, counted from 0: `count` past the last. */
  index = 0;
  /** When it is decoded and for how long it is the last that was, in the track's units. */
  time = 0;
  length = 0;
  /** Where its data is, and how long that. */
  at = 0;
  size = 0;

  /** The row it is at of each table, and how many samples after it are still of it. */
  private timeRow = -1;
  private timeLeft = 0;
  private shiftRow = -1;
  private shiftLeft = 0;
  private shifted = 0;
  private run = 0;
  private chunk = -1;
  private chunkLeft = 0;
  /** The place in `keys` of the key frame it is at, or comes to next. */
  private key = 0;

  constructor(readonly tables: SampleTables) {
    this.enter(0);
  }

  get over(): boolean {
    return this.index >= this.tables.count;
  }

  /** How long after `time` it is shown. */
  get shift(): number {
    return this.shifted;
  }

  /** Whether decoding can start at it. */
  get isKey(): boolean {
    return this.tables.keys[this.key] === this.index;
  }

  /** Which of the track's descriptions it has, counted from 0. */
  get description(): number {
    return this.tables.runs.at(this.run, 2) - 1;
  }

  next(): void {
    this.moveTo(this.index + 1);
  }

  /** On to the sample `index`, from the first again where that is before the one it is at. */
  moveTo(index: number): void {
    if (index < this.index) {
      this.index = 0;
      this.time = 0;
      this.timeRow = -1;
      this.timeLeft = 0;
      this.shiftRow = -1;
      this.shiftLeft = 0;
      this.run = 0;
      this.chunk = -1;
      this.chunkLeft = 0;
      this.key = 0;
      this.enter(0);
    }

    this.enter(Math.min(index, this.tables.count) - this.index);
  }

  /** `passed` samples on, a row of a table at a time. */
  private enter(passed: number): void {
    const { tables } = this;
    this.passTimes(passed);
    this.index += passed;
    if (!this.over) {
      const { keys } = tables;
      while (keys[this.key] < this.index) {
        this.key++;
      }

      this.passShifts(passed);
      this.passChunks(passed);
      this.size = this.sizeOf(this.index);
    }
  }

  private sizeOf(sample: number): number {
    const { size, sizes } = this.tables;
    return sizes?.at(sample) ?? size;
  }

  private passTimes(passed: number): void {
    const { times } = this.tables;
    let left = passed;
    while (left >= this.timeLeft) {
      this.time += this.timeLeft * this.length;
      left -= this.timeLeft;
      this.timeRow++;
      this.length = times.at(this.timeRow, 1);
      // The last one's length is that of all the rest.
      this.timeLeft =
        this.timeRow === times.count - 1 ? Number.POSITIVE_INFINITY : times.at(this.timeRow);
    }

    this.time += left * this.length;
    this.timeLeft -= left;
  }

  private passShifts(passed: number): void {
    const { shifts } = this.tables;
    let left = passed;
    while (left >= this.shiftLeft) {
      left -= this.shiftLeft;
      this.shiftRow++;
      const has = shifts !== null && this.shiftRow < shifts.count;
      this.shiftLeft = has ? shifts.at(this.shiftRow) : Number.POSITIVE_INFINITY;
      this.shifted = has ? shifts.signedAt(this.shiftRow, 1) : 0;
    }

    this.shiftLeft -= left;
  }

  private passChunks(passed: number): void {
    const { tables } = this;
    let sample = this.index - passed;
    let left = passed;
    if (left >= this.chunkLeft) {
      left -= this.chunkLeft;
      this.chunk++;
      for (;;) {
        // A run may be of no chunk, and a chunk of no sample.
        const end = tables.runEnd(this.run, this.chunk);
        const each = tables.runs.at(this.run, 1);
        const whole = each === 0 ? Number.POSITIVE_INFINITY : Math.floor(left / each);
        if (this.chunk + whole < end) {
          this.chunk += whole;
          left -= whole * each;
          this.chunkLeft = each;
          break;
        }

        left -= (end - this.chunk) * each;
        this.chunk = end;
        this.run++;
      }

      sample = this.index - left;
      this.at = tables.wide ? tables.chunks.longAt(this.chunk) : tables.chunks.at(this.chunk);
    }

    this.chunkLeft -= left;
    const { size } = tables;
    if (size > 0) {
      this.at += left * size;
    } else {
      for (; sample < this.index; sample++) {
        this.at += this.sizeOf(sample);
      }
    }
  }
}
