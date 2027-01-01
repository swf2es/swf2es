// Fuzzes format's MP4 reader with files of random tracks, their index first
// or last, whole, cut short, with bits flipped, numbers of the index forged,
// runs overwritten, inserted and removed, and garbage alone. A server may
// send any bytes, in pieces of any size, so for each file
//
//   - the reader does not throw, and comes to an end: what it gives, the
//     memory it takes and what onMetaData tells are in proportion to the
//     bytes that came, whatever the tables say;
//   - it gives the same packets whole, byte by byte and cut at random, each
//     as soon as it can;
//   - each packet's bytes are the file's own at its place, and no packet is
//     due before the one before it;
//   - a seek goes to a place at or before its time, or to none, and one to
//     the start gives all again;
//   - a file nothing was done to gives the samples it was made of, in their
//     order, and a seek what follows the last key frame.
//
// The generator is seeded, so a run repeats exactly:
//
//   node tests/fuzz/mp4.ts [cases, 2000] [seed, 1]
import { type MediaPacket, Mp4Reader } from "../../packages/format/dist/index.js";
import {
  amf0,
  avc1,
  box,
  esds,
  mp4,
  mp4a,
  type Sample,
  soundEntry,
  type Track,
  tx3g,
  uuidBox,
  XMP,
} from "../mp4-writer.ts";

const caseCount = Number(process.argv[2] ?? 2000);
const seed = Number(process.argv[3] ?? 1);

/** mulberry32: a small generator whose sequence the seed fixes. */
function generator(start: number): () => number {
  let s = start >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = generator(seed);
const below = (n: number) => Math.floor(random() * n);
const chance = (n: number) => below(n) === 0;
const pick = <T>(of: readonly T[]): T => of[below(of.length)];
const noise = (length: number) => Uint8Array.from({ length }, () => below(256));

type Kind = "h264" | "aac" | "mp3" | "text" | "amf0" | "foreign";

const ENTRIES: Readonly<Record<Kind, () => Uint8Array>> = {
  h264: () => avc1([1, 77, 0, 30, 0xff, 0xe1, below(256)], 1 + below(2000), 1 + below(2000)),
  aac: () => mp4a([0x12, 0x10]),
  mp3: () => pick([soundEntry(".mp3"), soundEntry("mp4a", {}, esds(null, 0x6b))]),
  text: tx3g,
  amf0,
  foreign: () => pick([box("hvc1", noise(90)), soundEntry("mp4a"), box("avc1")]),
};

interface Made {
  kind: Kind;
  track: Track;
}

/** A track with whatever samples; a sample may have no bytes. */
function made(kind: Kind): Made {
  const scale = pick([600, 1000, 12800, 30000, 44100, 90000]);
  const usual = 1 + below(scale / 10);
  const key = 1 + below(12);
  const shifts = kind === "h264" && chance(3);
  const samples = Array.from(
    { length: below(pick([2, 10, 60])) },
    (_, i): Sample => ({
      data: noise(chance(12) ? 0 : 4 + below(pick([4, 40, 600]))),
      length: chance(6) ? below(scale) : usual,
      shift: shifts ? below(scale / 5) - below(scale / 20) : 0,
      key: kind !== "h264" || i % key === 0 || chance(20),
    }),
  );
  const track: Track = {
    scale,
    entries: [ENTRIES[kind]()],
    samples,
    chunk: 1 + below(pick([2, 9, 100])),
    wide: chance(5),
    language: pick(["und", "fin", "eng"]),
    edits: chance(5) ? [[below(1000), below(1000), 0x10000]] : undefined,
  };
  return { kind, track };
}

interface File {
  bytes: Uint8Array;
  tracks: Made[];
}

const room = (): Uint8Array => box("free", noise(below(20)));

/** What is passed over after the index: room, or another index. */
function other(): Uint8Array {
  if (chance(2)) {
    return room();
  }

  const bytes = Buffer.from(mp4([made("h264").track]));
  const from = bytes.indexOf("moov") - 4;
  return bytes.subarray(from, from + bytes.readUInt32BE(from));
}

function file(): File {
  const kinds: Kind[] = ["h264", "h264", "h264", "aac", "aac", "mp3", "text", "amf0", "foreign"];
  const tracks = Array.from({ length: below(5) }, () => made(pick(kinds)));
  const xmp = chance(6) ? [uuidBox(XMP, noise(below(50)))] : [];
  const index = pick(["first", "last"] as const);
  const bytes = mp4(
    tracks.map(({ track }) => track),
    {
      index,
      order: pick(["time", "time", "track", "reversed"]),
      before: chance(4) ? [room(), ...xmp] : xmp,
      between: chance(6) ? [index === "first" ? other() : room()] : [],
      after: chance(6) ? [other()] : [],
      wide: chance(4),
    },
  );
  return { bytes, tracks };
}

interface Due {
  /** Its time, to a hundredth of a ms. */
  time: number;
  type: string;
  key: boolean;
  data: string;
}

const sum = (data: Uint8Array) => Buffer.from(data).toString("latin1");
const near = (time: number) => Math.round(time * 100) / 100;

/** Whether a track has samples, and so a length. */
const usableOf = ({ track }: Made) => track.samples.some(({ length }) => length > 0);

/** The samples of `tracks` that are played, in the order they are, worked out the long way. */
function expected(tracks: readonly Made[]): Due[] {
  const usable = tracks.filter(usableOf);
  const first = (...kinds: Kind[]) => usable.find(({ kind }) => kinds.includes(kind));
  const played = [first("h264"), first("aac", "mp3")].filter((made) => made !== undefined);
  const script = first("amf0");
  const all = [...played, ...usable.filter((made) => made.kind === "text" || made === script)];
  const dues = all.flatMap(({ kind, track }, place) => {
    let time = 0;
    const named = track.samples.some(({ key = true }) => !key);
    return track.samples.flatMap(({ data, length, key = true }, i) => {
      const at = time;
      time += length;
      const type = kind === "h264" ? "video" : kind === "text" ? "info" : "sound";
      const due = {
        time: near((at * 1000) / track.scale),
        type: kind === "amf0" ? "script" : type,
        key: kind === "h264" && (named ? key : i === 0),
        data: kind === "text" ? "" : sum(data),
      };
      return data.length > 0 ? [{ due, exact: (at * 1000) / track.scale, place }] : [];
    });
  });
  return dues.sort((a, b) => a.exact - b.exact || a.place - b.place).map(({ due }) => due);
}

/** The same of packets, those of samples alone. */
const given = (packets: readonly MediaPacket[]): Due[] =>
  packets.flatMap((packet) => {
    const sample = packet.type !== "info" || packet.handler === "onTextData";
    if (!sample || packet.type === "setup" || packet.type === "end") {
      return [];
    }

    return [
      {
        time: near(packet.time),
        type: packet.type,
        key: packet.type === "video" && packet.key,
        data: "data" in packet ? sum(packet.data) : "",
      },
    ];
  });

/** Where a 32-bit number of the index may be: after one of its boxes' names. */
function forge(bytes: Uint8Array): Uint8Array {
  const text = Buffer.from(bytes);
  const name = pick([
    ...["moov", "trak", "mdhd", "stbl", "stts", "stts", "ctts", "stss", "stsc", "stsc"],
    ...["stsz", "stsz", "stco", "co64", "stsd", "esds", "avcC", "mdat", "tkhd", "ftyp"],
  ]);
  const at = text.indexOf(name, below(2) * text.lastIndexOf(name));
  if (at >= 4) {
    // Its size, or one of its first numbers.
    const place = at - 4 + (chance(3) ? 0 : 8 + 4 * below(8));
    const number = pick([0, 1, 2, 7, 8, 0xffff, 0x7fffffff, 0xffffffff, below(200), bytes.length]);
    if (place + 4 <= bytes.length) {
      new DataView(bytes.buffer).setUint32(place, number);
    }
  }

  return bytes;
}

function mutate(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const at = below(out.length);
  switch (below(8)) {
    case 0:
      return out.subarray(0, at);
    case 1:
      for (let n = 1 + below(6); n > 0; n--) {
        out[below(out.length)] ^= 1 << below(8);
      }

      return out;
    case 2:
      out.set(noise(Math.min(out.length - at, 1 + below(30))), at);
      return out;
    case 3:
      return Uint8Array.from([
        ...out.subarray(0, at),
        ...noise(1 + below(30)),
        ...out.subarray(at),
      ]);
    case 4:
      return Uint8Array.from([...out.subarray(0, at), ...out.subarray(at + 1 + below(30))]);
    case 5:
      return chance(2) ? noise(below(200)) : Uint8Array.from([...box("ftyp"), ...noise(200)]);
    default:
      for (let n = 1 + below(4); n > 0; n--) {
        forge(out);
      }

      return out;
  }
}

function check(condition: boolean, what: string): asserts condition {
  if (!condition) {
    throw new Error(what);
  }
}

/** All the packets to be had now: no more than `bytes` can have. */
function rest(reader: Mp4Reader, bytes: number): MediaPacket[] {
  const packets: MediaPacket[] = [];
  for (let packet = reader.next(); packet; packet = reader.next()) {
    packets.push(packet);
    check(packets.length <= bytes / 2 + 10, `over ${packets.length} packets of ${bytes} bytes`);
  }

  return packets;
}

/** All of a packet as text. */
function text(packet: MediaPacket): string {
  const { data, description, ...more } = packet as MediaPacket & {
    data?: Uint8Array;
    description?: Uint8Array;
  };
  const value = packet.type === "info" ? packet.value() : null;
  return `${JSON.stringify(more)} ${JSON.stringify(value)} ${sum(data ?? description ?? noise(0))}`;
}

/** What is read of `bytes` in pieces of the sizes `size` gives, asked for after each. */
function read(bytes: Uint8Array, size: () => number) {
  const reader = new Mp4Reader();
  const packets: MediaPacket[] = [];
  for (let at = 0; at < bytes.length; ) {
    const end = Math.min(bytes.length, at + size());
    reader.feed(bytes.slice(at, end));
    packets.push(...rest(reader, bytes.length));
    at = end;
  }

  reader.finish();
  packets.push(...rest(reader, bytes.length));
  return { reader, packets, end: `${reader.state} ${reader.over}` };
}

const SIZES = [
  () => 1,
  () => 1 + below(20),
  () => pick([1, 4, 8, 15, 300, 8192]),
  () => 1 + below(100_000),
];

const failures: string[] = [];
let packetCount = 0;
let ready = 0;
for (let n = 0; n < caseCount; n++) {
  const whole = file();
  const untouched = chance(4);
  const bytes = untouched ? whole.bytes : mutate(whole.bytes);
  const before = bytes.slice();
  try {
    const { reader, packets, end } = read(bytes, () => bytes.length);
    const told = packets.map(text);
    packetCount += packets.length;
    ready += reader.state === "ready" ? 1 : 0;
    check(told.join("").length <= 2000 + bytes.length * 60, "it tells more than the file has");

    const cut = read(bytes, pick(SIZES));
    check(cut.end === end, `it ends ${cut.end} in pieces, ${end} whole`);
    check(
      cut.packets.length === told.length &&
        cut.packets.every((packet, i) => text(packet) === told[i]),
      "other packets as it is cut",
    );

    // Fed and nothing else, so that all the memory taken is the reader's.
    const held = process.memoryUsage().arrayBuffers;
    const other = new Mp4Reader();
    other.feed(bytes);
    other.finish();
    const taken = process.memoryUsage().arrayBuffers - held;
    check(taken <= bytes.length * 4 + 0x21000, `${taken} bytes taken for ${bytes.length}`);

    let last = Number.NEGATIVE_INFINITY;
    for (const packet of packets) {
      check(packet.time >= last || packet.type === "end", "a packet before the one before it");
      last = packet.time;
      if ("data" in packet) {
        const own = bytes.subarray(packet.at, packet.at + packet.data.length);
        check(Buffer.compare(packet.data, own) === 0, "other bytes than the file's");
      }
    }

    if (untouched) {
      const all = expected(whole.tracks);
      check(
        JSON.stringify(given(packets)) === JSON.stringify(all),
        "not the samples it is made of",
      );
      const time = below(3000);
      const place = reader.seek(time);
      if (place && all.length > 0) {
        const video = whole.tracks.some((made) => made.kind === "h264" && usableOf(made));
        const keys = all.filter(({ type, key }) => (video ? key : type === "sound"));
        const key = keys.filter((due) => Math.round(due.time) <= time).at(-1);
        // Where one without bytes is the key frame, its time counts but there is no such packet.
        const after = given(rest(reader, bytes.length));
        const from = near(place.time);
        check(Math.round(from) <= time, "a seek to a later time");
        check(!key || from >= key.time, "a seek to before the last key frame");
        // Of text alone it goes to the last of those at one time.
        const left = all.filter((due) =>
          keys.length > 0 ? due.time >= from && due !== key : due.time > from,
        );
        check(after.length >= left.length, "a seek that leaves samples out");
      }
    }

    for (let i = 0; i < 3; i++) {
      const time = below(pick([100, 4000]));
      const place = reader.seek(time);
      check(!place || Math.round(place.time) <= time || place.time === 0, "a seek past its time");
      check(
        rest(reader, bytes.length).every((packet) => !place || packet.time >= place.time),
        "a packet from before the seek",
      );
    }

    if (reader.seek(0)) {
      const again = rest(reader, bytes.length).map(text);
      check(again.join() === told.join(), "other packets from the start again");
    }

    check(Buffer.compare(bytes, before) === 0, "it wrote into its input");
  } catch (e) {
    failures.push(`case ${n}: ${(e as Error).message}`);
  }
}

console.log(
  `mp4 fuzz: ${caseCount} cases from seed ${seed}, ${packetCount} packets, ${ready} files ready`,
);
if (failures.length) {
  console.log(failures.slice(0, 20).join("\n"));
  process.exit(1);
}
