// Writes MP4 files for tests: tracks of samples, the index before the frames
// or after them, and whatever else of a file a test wants otherwise than a
// well-made one has it.

type Part = ArrayLike<number>;

const u16 = (...numbers: number[]): number[] => numbers.flatMap((n) => [(n >> 8) & 255, n & 255]);
export const u32 = (...numbers: number[]): number[] =>
  numbers.flatMap((n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const u64 = (n: number): number[] => u32(Math.floor(n / 2 ** 32), n % 2 ** 32);
const letters = (text: string): number[] => [...text].map((letter) => letter.charCodeAt(0));
const zeros = (count: number): number[] => Array(count).fill(0);

export function joined(parts: readonly Part[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }

  return all;
}

/** A box of the type `name`. */
export const box = (name: string, ...parts: Part[]): Uint8Array => {
  const size = parts.reduce((sum, part) => sum + part.length, 8);
  return joined([u32(size), letters(name), ...parts]);
};

/** One that starts with its version and its flags. */
export const fullBox = (name: string, version: number, flags: number, ...parts: Part[]) =>
  box(name, [version, ...u32(flags).slice(1)], ...parts);

/** A table of `rows` of 32-bit numbers. */
export const table = (name: string, rows: readonly number[][], version = 0): Uint8Array =>
  fullBox(name, version, 0, u32(rows.length), u32(...rows.flat()));

/** A box for a uuid, by its 32 digits. */
export const uuidBox = (digits: string, ...parts: Part[]): Uint8Array =>
  box("uuid", Buffer.from(digits, "hex"), ...parts);

/** What tells a box of XMP. */
export const XMP = "be7acfcb97a942e89c71999491e3afac";

/** The entries of a track's `stsd`: H.264's, with its setup data. */
export const avc1 = (setup: Part, width = 16, height = 16, ...more: Part[]): Uint8Array =>
  box(
    "avc1",
    [...zeros(6), ...u16(1), ...zeros(16), ...u16(width, height)],
    [...u32(0x480000, 0x480000, 0), ...u16(1), ...zeros(32), ...u16(24, 0xffff)],
    box("avcC", setup),
    ...more,
  );

const descriptor = (tag: number, ...parts: Part[]): Uint8Array => {
  const data = joined(parts);
  return joined([[tag, 0x80, 0x80 | (data.length >> 7), data.length & 127], data]);
};

/** What an `mp4a` entry has in it: AAC's setup data, and MPEG-4's number for what the sound is in. */
export const esds = (setup: Part | null, kind = 0x40): Uint8Array => {
  const decoder = [kind, 0x15, 0, 0, 0, ...u32(64000, 64000)];
  const parts = setup ? [decoder, descriptor(5, setup)] : [decoder];
  return fullBox("esds", 0, 0, descriptor(3, [0, 0, 0], descriptor(4, ...parts)));
};

/** An entry of sound, as `mp4a`, which has an esds(), or `.mp3`. */
export const soundEntry = (
  name: string,
  { channels = 1, rate = 44100, version = 0 } = {},
  ...more: Part[]
): Uint8Array =>
  box(
    name,
    [...zeros(6), ...u16(1, version), ...zeros(6), ...u16(channels, 16, 0, 0), ...u16(rate, 0)],
    zeros([0, 16, 36][version]),
    ...more,
  );

export const mp4a = (setup: Part, { channels = 1, rate = 44100 } = {}): Uint8Array =>
  soundEntry("mp4a", { channels, rate }, esds(setup));

/** An entry of 3GPP's timed text, white and in the middle. */
export const tx3g = (): Uint8Array =>
  box(
    "tx3g",
    [...zeros(6), ...u16(1), ...u32(0), 1, 255, ...u32(0)],
    [...u16(0, 0, 40, 160), ...u16(0, 0, 1), 0, 12, ...u32(0xffffffff)],
    box("ftab", u16(0)),
  );

/** An entry of an FLV's script data. */
export const amf0 = (): Uint8Array => box("amf0", zeros(6), u16(1));

/** A sample of it. */
export const textSample = (text: string): Uint8Array => {
  const bytes = new TextEncoder().encode(text);
  return joined([u16(bytes.length), bytes]);
};

export interface Sample {
  data: Uint8Array;
  /** How long it lasts, and how long after its time it is shown, in the track's units. */
  length: number;
  shift?: number;
  key?: boolean;
  /** Which of the track's entries it has, counted from 0. */
  entry?: number;
}

export interface Track {
  /** Units a second. */
  scale: number;
  entries: readonly Uint8Array[];
  samples: readonly Sample[];
  /** How many samples a chunk has: 5 by default. */
  chunk?: number;
  language?: string;
  /** Nine numbers; none turned by default. */
  matrix?: readonly number[];
  /** The length in `mdhd`, in place of its samples' together. */
  length?: number;
  /** An edit list's rows: a length in the movie's units, where in the track it starts, and its rate. */
  edits?: readonly number[][];
  /** Whether its boxes have their times in 64 bits. */
  wide?: boolean;
  /** Boxes of its `stbl` by their names, in place of its own; null for none. */
  tables?: Readonly<Record<string, Uint8Array | null>>;
  /** Whether its `mdhd` is left out. */
  headless?: boolean;
}

const STRAIGHT = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];

/** Rows of how many in a row are the same. */
function runs(values: readonly number[]): number[][] {
  const rows: number[][] = [];
  for (const value of values) {
    const last = rows[rows.length - 1];
    if (last?.[1] === value) {
      last[0]++;
    } else {
      rows.push([1, value]);
    }
  }

  return rows;
}

interface Chunk {
  track: number;
  first: number;
  count: number;
  entry: number;
  time: number;
  at: number;
}

function chunksOf({ samples, scale, chunk = 5 }: Track, track: number): Chunk[] {
  const chunks: Chunk[] = [];
  let time = 0;
  samples.forEach(({ length, entry = 0 }, i) => {
    const last = chunks[chunks.length - 1];
    if (last && last.count < chunk && last.entry === entry) {
      last.count++;
    } else {
      chunks.push({ track, first: i, count: 1, entry, time: time / scale, at: 0 });
    }

    time += length;
  });
  return chunks;
}

const packed = (language: string): number =>
  [...language].reduce((all, letter) => (all << 5) | (letter.charCodeAt(0) - 0x60), 0);

/** The times of a header, with `length` the last of them, `between` what comes before that. */
const timesOf = (wide: boolean, between: number[], length: number): number[] =>
  wide ? [...zeros(16), ...between, ...u64(length)] : [...zeros(8), ...between, ...u32(length)];

function trackBox(track: Track, place: number, chunks: readonly Chunk[], co64: boolean) {
  const { scale, entries, samples, language = "und", matrix = STRAIGHT, edits, wide } = track;
  const length = track.length ?? samples.reduce((sum, sample) => sum + sample.length, 0);
  const shifts = samples.map(({ shift = 0 }) => shift);
  const keys = samples.flatMap(({ key = true }, i) => (key ? [[i + 1]] : []));
  const places: number[][] = [];
  chunks.forEach(({ count, entry }, i) => {
    const last = places[places.length - 1];
    if (last?.[1] !== count || last[2] !== entry + 1) {
      places.push([i + 1, count, entry + 1]);
    }
  });
  const tables: Record<string, Uint8Array | null> = {
    stsd: fullBox("stsd", 0, 0, u32(entries.length), ...entries),
    stts: table("stts", runs(samples.map((sample) => sample.length))),
    ctts: shifts.some((shift) => shift !== 0) ? table("ctts", runs(shifts)) : null,
    stss: keys.length < samples.length ? table("stss", keys) : null,
    stsc: table("stsc", places),
    stsz: fullBox(
      "stsz",
      0,
      0,
      u32(0, samples.length),
      u32(...samples.map(({ data }) => data.length)),
    ),
    stco: co64
      ? null
      : table(
          "stco",
          chunks.map(({ at }) => [at]),
        ),
    co64: co64
      ? fullBox(
          "co64",
          0,
          0,
          u32(chunks.length),
          chunks.flatMap(({ at }) => u64(at)),
        )
      : null,
    ...track.tables,
  };
  const version = wide ? 1 : 0;
  const head = fullBox(
    "mdhd",
    version,
    0,
    timesOf(!!wide, u32(scale), length),
    u16(packed(language), 0),
  );
  const samplesBox = box("stbl", ...Object.values(tables).filter((part) => part !== null));
  return box(
    "trak",
    fullBox(
      "tkhd",
      version,
      7,
      timesOf(!!wide, u32(place + 1, 0), 0),
      zeros(16),
      u32(...matrix),
      zeros(8),
    ),
    ...(edits ? [box("edts", table("elst", edits as number[][]))] : []),
    box("mdia", ...(track.headless ? [] : [head]), box("minf", samplesBox)),
  );
}

export interface Layout {
  /** Whether the index comes before the frames, as it does by default, or after them. */
  index?: "first" | "last";
  /** The chunks by their times, as by default, a track after another, or from the last to the first. */
  order?: "time" | "track" | "reversed";
  /** Boxes before the index, between it and the frames, and after all. */
  before?: readonly Uint8Array[];
  between?: readonly Uint8Array[];
  after?: readonly Uint8Array[];
  /** Boxes within the index after its tracks. */
  more?: readonly Uint8Array[];
  matrix?: readonly number[];
  /** Whether chunks are placed by 64-bit numbers, and the frames' box has its size in 64. */
  wide?: boolean;
  /** Whether the frames' box says it goes on to the end of the file. */
  open?: boolean;
}

/** A file of `tracks`. */
export function mp4(tracks: readonly Track[], layout: Layout = {}): Uint8Array {
  const { index = "first", order = "time", before = [], between = [], after = [] } = layout;
  const { more = [], matrix = STRAIGHT, wide = false, open = false } = layout;
  const chunks = tracks.map(chunksOf);
  const all = chunks.flat();
  if (order !== "track") {
    all.sort((a, b) => a.time - b.time || a.track - b.track);
  }

  if (order === "reversed") {
    all.reverse();
  }

  const frames = joined(
    all.flatMap(({ track, first, count }) =>
      tracks[track].samples.slice(first, first + count).map(({ data }) => data),
    ),
  );
  const moov = (from: number): Uint8Array => {
    let at = from;
    for (const chunk of all) {
      chunk.at = at;
      for (let i = 0; i < chunk.count; i++) {
        at += tracks[chunk.track].samples[chunk.first + i].data.length;
      }
    }

    return box(
      "moov",
      fullBox("mvhd", 0, 0, zeros(8), u32(1000, 0), zeros(16), u32(...matrix), zeros(28)),
      ...tracks.map((track, i) => trackBox(track, i, chunks[i], wide)),
      ...more,
    );
  };
  const size = frames.length + (wide ? 16 : 8);
  const head = [...u32(open ? 0 : wide ? 1 : size), ...letters("mdat"), ...(wide ? u64(size) : [])];
  const start = joined([box("ftyp", letters("isom"), u32(0), letters("isom")), ...before]);
  const middle = joined(between);
  if (index === "last") {
    const end = start.length + head.length;
    return joined([start, head, frames, middle, moov(end), ...after]);
  }

  // Its size is the same wherever the frames are.
  const end = start.length + moov(0).length + middle.length + head.length;
  return joined([start, moov(end), middle, head, frames, ...after]);
}

/** How long each of `times` lasts in units of which `scale` are a second: to the next, and the last as the one before it. */
function lengthsOf(times: readonly number[], scale: number): number[] {
  const starts = times.map((time) => Math.round((time * scale) / 1000));
  const lengths = starts.slice(1).map((start, i) => start - starts[i]);
  return [...lengths, lengths[lengths.length - 1] ?? scale];
}

/** What an FLV's tag has after its header. */
const bodyOf = (tag: Uint8Array): Uint8Array => tag.subarray(11);

/** The pictures of an FLV's `tags`, h264Tags()' (h264-writer.ts), as a track. */
export function videoTrack(
  tags: readonly { time: number; tag: Uint8Array }[],
  {
    width = 16,
    height = 16,
    scale = 1000,
    ...more
  }: Partial<Track> & { width?: number; height?: number } = {},
): Track {
  const setup = tags.map(({ tag }) => bodyOf(tag)).find((body) => body[1] === 0) as Uint8Array;
  const frames = tags.filter(({ tag }) => bodyOf(tag)[1] === 1);
  const lengths = lengthsOf(
    frames.map(({ time }) => time),
    scale,
  );
  const samples = frames.map(({ tag }, i) => {
    const body = bodyOf(tag);
    const delay = (body[2] << 16) | (body[3] << 8) | body[4];
    const shift = Math.round((delay * scale) / 1000);
    return { data: body.slice(5), length: lengths[i], shift, key: body[0] >> 4 === 1 };
  });
  return { scale, entries: [avc1(setup.subarray(5), width, height)], samples, ...more };
}

/** The sound of an FLV's `tags`, aacTags()' (h264-writer.ts), as a track that counts samples. */
export function soundTrack(
  tags: readonly { tag: Uint8Array }[],
  {
    rate = 44100,
    channels = 1,
    ...more
  }: Partial<Track> & { rate?: number; channels?: number } = {},
): Track {
  const [setup, ...frames] = tags.map(({ tag }) => bodyOf(tag));
  const samples = frames.map((body) => ({ data: body.slice(2), length: 1024 }));
  return { scale: rate, entries: [mp4a(setup.subarray(2), { rate, channels })], samples, ...more };
}
