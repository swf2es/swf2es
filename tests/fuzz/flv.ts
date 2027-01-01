// Fuzzes format's FLV reader with files of random tags, whole, cut short, with
// bits flipped, runs overwritten, inserted and removed, sizes forged, and
// garbage alone. A server may send any bytes, in pieces of any size, so for
// each file
//
//   - the reader does not throw, and gives the same tags whole, byte by byte
//     and cut at random;
//   - it takes memory in proportion to the bytes that came, whatever sizes
//     they say;
//   - each tag's bytes are the file's own at its place, one tag after another,
//     and what it gave stays as it was while it reads on;
//   - reading on from any tag gives what follows it;
//   - a file nothing was done to gives the tags it was made of.
//
// A script gives such bytes itself too (NetStream.appendBytes): for a tenth
// as many streams, files and parts of them in any order, with resets, seeks,
// ends, pauses and time between them,
//
//   - nothing throws, and times and the buffer's length are numbers;
//   - the same is told and played however the bytes are cut;
//   - each place the script is told to seek to is where a tag of that time
//     starts, and the bytes given are left as they were.
//
// The generator is seeded, so a run repeats exactly:
//
//   node tests/fuzz/flv.ts [cases, 2000] [seed, 1]
import { type FlvItem, FlvReader } from "../../packages/format/dist/index.js";
import { flv, flvHeader, flvTag } from "../flv-writer.ts";
import { streamFile } from "../stream-media.ts";
import { Device } from "../unit/player/media/stream/device.ts";
import { Stage } from "../unit/player/media/stream/stage.ts";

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
const pick = <T>(of: readonly T[]): T => of[below(of.length)];
const noise = (length: number) => Uint8Array.from({ length }, () => below(256));

/** Mostly the size of a sound's or a small video's frame, now and then past the room a body starts with. */
const frameLength = () => (below(400) === 0 ? 60000 + below(90000) : below(pick([4, 40, 600])));

interface Made {
  type: number;
  body: Uint8Array;
  /** What the reader makes of it, but for its time and place. */
  item: Record<string, unknown>;
}

/** A tag of any kind, and the item it is. */
function made(): Made {
  const data = noise(frameLength());
  const of = (type: number, own: number[], item: Record<string, unknown>): Made => {
    const body = new Uint8Array(own.length + data.length);
    body.set(own);
    body.set(data, own.length);
    return { type, body, item };
  };
  const video = (codec: string, key: boolean, more: Record<string, unknown> = {}) => ({
    type: "video",
    codec,
    key,
    delay: 0,
    cutWidth: 0,
    cutHeight: 0,
    data,
    ...more,
  });
  const kind = 1 + below(4);
  const key = kind === 1 || kind === 4;
  switch (below(9)) {
    case 0:
      return of(18, [], { type: "script", data });
    case 1: {
      const [flags, sampleRate, channels] = pick([
        [0x2f, 44100, 2],
        [0x2a, 22050, 1],
        [0xe2, 8000, 1],
      ] as const);
      const format = { sampleRate, sampleSize: 16, channels };
      return of(8, [flags], { type: "sound", codec: "mp3", format, data });
    }
    case 2:
      return of(8, [0xaf, 1], { type: "sound", codec: "aac", format: null, data });
    case 3:
      return below(2) === 0
        ? of(8, [0xaf, 0], { type: "setup", codec: "aac", description: data })
        : of(9, [0x17, 0, 0, 0, 0], { type: "setup", codec: "h264", description: data });
    case 4: {
      const [number, codec] = pick([
        [2, "sorenson"],
        [3, "screen"],
        [6, "screen2"],
      ] as const);
      return of(9, [(kind << 4) | number], video(codec, key));
    }
    case 5: {
      const cut = below(256);
      const alpha = below(2);
      return of(
        9,
        [(kind << 4) | (4 + alpha), cut],
        video(alpha ? "vp6Alpha" : "vp6", key, { cutWidth: cut >> 4, cutHeight: cut % 16 }),
      );
    }
    case 6: {
      const delay = below(3000) - 1000;
      const own = [(kind << 4) | 7, 1, (delay >> 16) & 255, (delay >> 8) & 255, delay & 255];
      return of(9, own, video("h264", key, { delay }));
    }
    case 7: {
      const command = below(2);
      const body = Uint8Array.of(0x52, command);
      return { type: 9, body, item: { type: "mark", mark: command ? "seekEnd" : "seekStart" } };
    }
    default: {
      const tag = pick([0, 1, 10, 17, 0x28, 0x29, 0x32]);
      return of(tag, [], { type: "unknown", tag, data });
    }
  }
}

/** A file of random tags, and all the reader should give of it. */
function file(): { bytes: Uint8Array; items: FlvItem[] } {
  const more = below(4) === 0 ? below(30) : 0;
  const tags: (Uint8Array | number)[] = [];
  const items: Record<string, unknown>[] = [];
  let time = 0;
  let at = 9 + more;
  for (let n = below(12); n > 0; n--) {
    time = below(30) === 0 ? below(0x100000000) | 0 : time + below(60);
    at += 4;
    if (below(30) === 0) {
      // A tag is 11 bytes at least, so no size before one is so small.
      tags.push(1 + below(10));
      items.push({ type: "fault", fault: "sizeBefore", time, at });
    }

    const streamId = below(30) === 0 ? 1 + below(0xffffff) : 0;
    if (streamId > 0) {
      items.push({ type: "fault", fault: "streamId", time, at });
    }

    const { type, body, item } = made();
    tags.push(flvTag(type, body, { time, streamId }));
    items.push({ ...item, time, at });
    at += 11 + body.length;
  }

  return {
    bytes: flv(tags, flvHeader({ flags: below(256), more })),
    items: items as unknown as FlvItem[],
  };
}

function mutate(bytes: Uint8Array): Uint8Array {
  const out = bytes.slice();
  const at = below(out.length);
  switch (below(7)) {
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
    case 5: {
      // A tag's size, as large as it can be said or a little off.
      const tags = new FlvReader().feed(bytes);
      if (tags.length > 0) {
        const size = pick(tags).at + 1;
        out.set(below(2) === 0 ? [0xff, below(256), 0xff] : [0, below(4), below(256)], size);
      }

      return out;
    }
    default:
      return below(2) === 0 ? noise(below(200)) : Uint8Array.from([...flvHeader(), ...noise(200)]);
  }
}

/** `bytes` read in pieces of the sizes `size` gives, and whether the reader says they were cut. */
function read(bytes: Uint8Array, start: "header" | "tag", size: () => number) {
  const reader = new FlvReader(start);
  const items: FlvItem[] = [];
  // Told as they come: a tag written over later on would differ.
  const told: string[] = [];
  for (let at = 0; at < bytes.length; ) {
    const end = Math.min(bytes.length, at + size());
    for (const item of reader.feed(bytes.subarray(at, end))) {
      items.push(item);
      told.push(text(item));
    }

    at = end;
  }

  if (items.some((item, i) => text(item) !== told[i])) {
    throw new Error("a tag changed after it was given");
  }

  return { items, told, end: JSON.stringify([reader.cut, reader.refused, reader.header]) };
}

/** An item's bytes, if it has any. */
function bytesOf(item: FlvItem): Uint8Array | null {
  if (item.type === "setup") {
    return item.description;
  }

  return "data" in item ? item.data : null;
}

/** All of an item as text, its fields in one order. */
function text(item: FlvItem, from = 0): string {
  const {
    data: _data,
    description: _description,
    at,
    ...rest
  } = item as FlvItem & {
    data?: Uint8Array;
    description?: Uint8Array;
  };
  const bytes = bytesOf(item);
  return `${at - from} ${JSON.stringify(Object.entries(rest).sort())} ${
    bytes ? Buffer.from(bytes).toString("latin1") : ""
  }`;
}

const SIZES = [
  () => 1,
  () => 1 + below(20),
  () => pick([1, 4, 11, 15, 300, 8192]),
  () => 1 + below(100_000),
];

function check(condition: boolean, what: string): asserts condition {
  if (!condition) {
    throw new Error(what);
  }
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

const failures: string[] = [];
let given = 0;
let refused = 0;
for (let n = 0; n < caseCount; n++) {
  const whole = file();
  const untouched = below(4) === 0;
  const bytes = untouched ? whole.bytes : mutate(whole.bytes);
  const before = bytes.slice();
  try {
    const { items, told, end } = read(bytes, "header", () => bytes.length);
    given += items.length;
    refused += end === "[false,true,null]" ? 1 : 0;
    if (untouched) {
      check(
        same(
          told,
          whole.items.map((item) => text(item)),
        ),
        "not the tags it was made of",
      );
    }

    const size = pick(SIZES);
    const cut = read(bytes, "header", size);
    check(same(cut.told, told) && cut.end === end, "other tags as it is cut");

    // Fed and nothing else, so that all the memory taken is the reader's.
    const reader = new FlvReader();
    const held = process.memoryUsage().arrayBuffers;
    const kept: FlvItem[][] = [];
    for (let at = 0; at < bytes.length; at += 1000) {
      kept.push(reader.feed(bytes.subarray(at, at + 1000)));
    }

    const taken = process.memoryUsage().arrayBuffers - held;
    check(taken <= bytes.length * 4 + 0x11000, `${taken} bytes taken for ${bytes.length}`);

    let last = 0;
    for (const item of items) {
      check(item.at >= last, "a tag before the one before it");
      const data = bytesOf(item);
      if (item.type !== "fault") {
        const to =
          item.at +
          11 +
          ((bytes[item.at + 1] << 16) | (bytes[item.at + 2] << 8) | bytes[item.at + 3]);
        check(to <= bytes.length, "a tag past the end");
        check(
          !data || Buffer.compare(data, bytes.subarray(to - data.length, to)) === 0,
          "other bytes than the file's",
        );
        last = to;
      }
    }

    if (items.length > 0) {
      const { at } = pick(items);
      const rest = read(bytes.subarray(at), "tag", size);
      const expected = items.filter((item) => item.at >= at);
      // No size before its first tag is known, so none is wrong.
      const known = expected[0].type === "fault" && expected[0].fault === "sizeBefore" ? 1 : 0;
      check(
        same(
          rest.told,
          expected.slice(known).map((item) => text(item, at)),
        ),
        "other tags from one of them on",
      );
    }

    check(Buffer.compare(bytes, before) === 0, "it wrote into its input");
  } catch (e) {
    failures.push(`case ${n}: ${(e as Error).message}`);
  }
}

const ACTIONS = ["resetBegin", "resetSeek", "endSequence"] as const;
const CALLS = ["play", "seek", "back", "pause", "resume", "close", "wait"] as const;
/** What a script does next: bytes, an action of appendBytesAction or another call, or as many ms that go by. */
type Step = Uint8Array | (typeof ACTIONS)[number] | (typeof CALLS)[number] | number;

/** A script's steps: mostly as one that means it, now and then any. */
function film(): Step[] {
  const steps: Step[] = [];
  for (let n = 1 + below(10); n > 0; n--) {
    const whole = below(3) > 0;
    const made =
      below(4) === 0
        ? file().bytes
        : streamFile({
            video: below(3) * below(900),
            sound: below(3) * below(900),
            frame: 20 + below(200),
            key: 20 * (1 + below(60)),
          });
    const bytes = below(3) === 0 ? mutate(made) : made;
    if (below(5) > 0) {
      steps.push(whole ? "resetBegin" : "resetSeek");
    }

    // Past the header and the size before the first tag, or anywhere.
    const from = whole ? 0 : below(4) > 0 ? 13 : below(bytes.length);
    steps.push(bytes.slice(from), below(2) * below(1500));
    for (let k = below(3); k > 0; k--) {
      steps.push(pick([...CALLS, "endSequence", "seek"] as const), below(2) * below(600));
    }
  }

  return steps;
}

/** All that a script is told as it does `steps`, each piece cut as `size` says. */
async function giving(steps: readonly Step[], size: () => number): Promise<string[]> {
  const stage = new Stage({ audio: new Device().audio });
  const { stream } = stage;
  const told: string[] = [];
  // What was read since the last reset, before the step; after a seek nothing is.
  let before: Uint8Array = new Uint8Array(0);
  let shut = false;
  stage.on = (event) => told.push(`${event} ${stream.time}`);
  stream.play(null);
  for (const step of steps) {
    if (typeof step === "number") {
      await stage.step(step);
    } else if (typeof step !== "string") {
      const given = step.slice();
      for (let at = 0; at < step.length; ) {
        const piece = step.slice(at, at + size());
        at += piece.length;
        for (const point of stream.append(piece) ?? []) {
          const inStep = point.at + 4 - before.length;
          const [high, middle, low, top] = [0, 1, 2, 3].map(
            (i) => step[inStep + i] ?? before[point.at + 4 + i],
          );
          const time = ((top << 24) | (high << 16) | (middle << 8) | low) >>> 0;
          check(time === point.time >>> 0, `${point.time} told of a tag at ${time}`);
          told.push(`point ${point.time} ${point.at}`);
        }
      }

      check(Buffer.compare(step, given) === 0, "the stream wrote into the script's bytes");
      before = shut ? before : Buffer.concat([before, step]);
    } else if (step === "resetBegin" || step === "resetSeek" || step === "endSequence") {
      stream.appendAction(step);
    } else {
      done(stream, step);
    }

    if (step === "resetBegin" || step === "resetSeek" || step === "play") {
      before = new Uint8Array(0);
      shut = false;
    } else if (step === "seek" || step === "close") {
      shut = step === "seek" && !stream.idle;
    }

    const { time, bufferLength } = stream;
    check(Number.isFinite(time) && bufferLength >= 0, `time ${time}, buffer ${bufferLength}`);
    told.push(`${time} ${bufferLength} ${stage.picture} ${stage.warnings.length}`);
  }

  await stage.step(3000);
  told.push(`${stream.time} ${stage.picture}`);
  stream.end();
  return told;
}

function done(stream: Stage["stream"], call: (typeof CALLS)[number]): void {
  switch (call) {
    case "play":
      stream.play(null);
      break;
    case "seek":
      stream.seek(1);
      break;
    case "back":
      stream.seek(-1);
      break;
    case "wait":
      stream.bufferTime = 2;
      break;
    default:
      stream[call]();
  }
}

// What decodes MP3 is compiled at the first of it, and here takes its time, as on a busy
// machine: a player stepped by hand waits for it, so that every run is the same.
const { compile } = WebAssembly;
WebAssembly.compile = async (bytes) => {
  await new Promise((done) => setTimeout(done, 4));
  return compile(bytes);
};

let events = 0;
for (let n = 0; n < caseCount / 10; n++) {
  const steps = film();
  try {
    const told = await giving(steps, () => Number.POSITIVE_INFINITY);
    const cut = await giving(steps, pick(SIZES));
    const other = told.findIndex((line, i) => line !== cut[i]);
    check(same(told, cut), `as it is cut, ${cut[other]} in place of ${told[other]}`);
    events += told.length;
  } catch (e) {
    failures.push(`stream ${n}: ${(e as Error).message}`);
  }
}

console.log(
  `flv fuzz: ${caseCount} cases from seed ${seed}, ${given} tags, ${refused} files refused, ${events} things told of bytes given`,
);
if (failures.length) {
  console.log(failures.slice(0, 20).join("\n"));
  console.log(`${failures.length} failures`);
  process.exit(1);
}
