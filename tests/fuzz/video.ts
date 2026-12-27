// Fuzzes embedded video: @swf2es/native/video, the decoders, with malformed
// streams, and the player's choice of what to decode (media/embedded-video.ts)
// with random timelines over such streams. A SWF may hold any bytes, so
// first, for frames cut short, with bits flipped, runs overwritten, bytes
// inserted and removed, frames of another stream or codec, out of order or
// left out, each call must
//
//   - not trap nor throw: a decoder never ends by itself;
//   - answer with one of its kinds and results, and give a picture of its
//     size, within the limits, opaque without alpha;
//   - leave the last picture as it was where it decodes no new one;
//   - give the same for the same frames in another instance, whatever that
//     one decoded before;
//   - leave the module working: a valid stream decodes exactly right after.
//
// Then SWFs whose timelines go through such streams at random, forward, back
// and by jumps, several videos of a stream at once, some hidden for a while:
// each video on each frame must show what decoding every frame from the last
// key frame gives, whatever the player left out or had decoded before.
//
// The seeds are the player cases' streams (tests/player/videos/). The
// generator is seeded, so a run repeats exactly:
//
//   node tests/fuzz/video.ts [cases, 2000] [seed, 1]
import { createHash } from "node:crypto";
import {
  DECODE_RESULTS,
  FRAME_KINDS,
  prepareVideo,
  VIDEO_CODECS,
  VideoDecoder,
} from "../../packages/native/dist/video/index.js";
import type { MovieClip, VideoObject } from "../../packages/player/dist/display/display.js";
import { Player } from "../../packages/player/dist/player.js";
import { type VideoFile, videoFile } from "../player/videos.ts";
import * as w from "../swf-writer.ts";

const caseCount = Number(process.argv[2] ?? 2000);
const seed = Number(process.argv[3] ?? 1);
/** The most pixels a frame may have either way: enough for every seed, and a forged size is cheap. */
const LIMIT = 512;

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

const STREAMS = [
  "sorenson",
  "sorenson-odd",
  "sorenson-fixed",
  "sorenson-wide",
  "sorenson-droppable",
  "vp6-simple",
  "vp6-advanced",
  "vp6-huffman",
  "vp6-alpha",
];
const seeds = [...STREAMS, "lit"].map(videoFile);

/** One mutation of a frame. */
function mutate(data: Uint8Array): Uint8Array {
  const out = data.slice();
  const at = below(Math.max(1, out.length));
  switch (below(8)) {
    case 0:
      return out.subarray(0, below(out.length + 1));
    case 1:
      for (let i = 0, n = 1 + below(8); i < n && out.length > 0; i++) {
        out[below(out.length)] ^= 1 << below(8);
      }

      return out;
    case 2:
      out.fill(below(256), at, at + 1 + below(64));
      return out;
    case 3:
      for (let i = at, end = at + 1 + below(32); i < end && i < out.length; i++) {
        out[i] = below(256);
      }

      return out;
    case 4: {
      // Bytes inserted.
      const extra = Uint8Array.from({ length: 1 + below(40) }, () => below(256));
      const joined = new Uint8Array(out.length + extra.length);
      joined.set(out.subarray(0, at));
      joined.set(extra, at);
      joined.set(out.subarray(at), at + extra.length);
      return joined;
    }
    case 5: {
      // Bytes removed.
      const end = Math.min(out.length, at + 1 + below(40));
      const joined = new Uint8Array(out.length - (end - at));
      joined.set(out.subarray(0, at));
      joined.set(out.subarray(end), at);
      return joined;
    }
    case 6:
      // The header: its size, kind and quantizer.
      for (let i = 0, n = 1 + below(3); i < n && out.length > 0; i++) {
        out[below(Math.min(out.length, 9))] ^= 1 << below(8);
      }

      return out;
    default:
      return Uint8Array.from({ length: below(200) }, () => below(256));
  }
}

/** A stream of `file`'s frames, some of them mutated, left out, moved or another stream's. */
function malformed({ codec, frames }: VideoFile): VideoFile {
  const out = frames.slice();
  for (let n = 1 + below(4); n > 0; n--) {
    const at = below(out.length);
    switch (below(6)) {
      case 0:
        out.splice(at, out.length > 1 ? 1 : 0);
        break;
      case 1:
        out[at] = pick(pick(seeds).frames);
        break;
      case 2:
        [out[at], out[0]] = [out[0], out[at]];
        break;
      default:
        out[at] = mutate(out[at]);
    }
  }

  return { codec, frames: out };
}

const digest = (bytes: Uint8Array | null): string =>
  bytes ? createHash("sha256").update(bytes).digest("hex") : "none";

const KINDS: ReadonlySet<number> = new Set(Object.values(FRAME_KINDS));
const RESULTS: ReadonlySet<number> = new Set(Object.values(DECODE_RESULTS));

let where = "";
function check(condition: boolean, what: string): asserts condition {
  if (!condition) {
    throw new Error(`${where}: ${what}`);
  }
}

/** Each frame of `file` decoded in turn: what each came to and its picture's digest. */
function decodeAll(file: VideoFile, deblocking: number): string[] {
  const decoder = new VideoDecoder(file.codec, LIMIT, LIMIT);
  let last = "none";
  const told = file.frames.map((frame, i) => {
    where = `${where.split(",")[0]}, frame ${i}`;
    const kind = decoder.kind(frame);
    const result = decoder.decode(frame);
    check(!decoder.ended, "the module trapped");
    check(KINDS.has(kind) && RESULTS.has(result), `kind ${kind}, result ${result}`);
    const { width, height } = decoder;
    const pixels = decoder.pixels(deblocking);
    check(!decoder.ended, "the module trapped on the pixels");
    check(width <= LIMIT && height <= LIMIT, `a picture of ${width}x${height}`);
    check((pixels?.length ?? 0) === width * height * 4, `${pixels?.length} bytes`);
    if (pixels && file.codec !== VIDEO_CODECS.vp6Alpha) {
      let alpha = 255;
      for (let at = 3; at < pixels.length; at += 4) {
        alpha &= pixels[at];
      }

      check(alpha === 255, "a picture not opaque");
    }

    const now = `${width}x${height} ${digest(pixels)}`;
    check(result === DECODE_RESULTS.decoded || pixels === null || now === last, "another picture");
    last = now;
    return `${kind} ${result} ${now}`;
  });

  decoder.close();
  return told;
}

check(await prepareVideo(), "the module does not compile");
const valid = seeds.map((file) => decodeAll(file, 0).join("\n"));

let decoded = 0;
let refused = 0;
const started = performance.now();
for (let i = 0; i < caseCount; i++) {
  where = `case ${i}`;
  const file = malformed(pick(seeds));
  const deblocking = below(4);
  const told = decodeAll(file, deblocking);
  for (const line of told) {
    if (line.split(" ")[1] === `${DECODE_RESULTS.decoded}`) {
      decoded++;
    } else {
      refused++;
    }
  }

  // Again in an instance of its own, after another stream; then one that is valid.
  const kept = new VideoDecoder(file.codec, LIMIT, LIMIT);
  const at = below(seeds.length);
  check(decodeAll(seeds[at], 0).join("\n") === valid[at], "a valid stream decodes otherwise");
  check(decodeAll(file, deblocking).join("\n") === told.join("\n"), "decoded otherwise again");
  kept.close();
}

console.log(
  `${caseCount} malformed streams: ${decoded} frames decoded, ${refused} refused, no trap ` +
    `(${Math.round(performance.now() - started)} ms)`,
);

/** The deblocking the first picture a video shows has, and the first after it went back. */
const AS_THE_FRAME_SAYS = 0;

/** What a video shows, by decoding every frame from the last key frame. */
class Model {
  private frame = -1;
  private readonly file: VideoFile;
  private readonly missing: ReadonlySet<number>;
  private readonly box: readonly [number, number];
  /** What it showed when last asked, which stays where nothing new is decoded. */
  shown = "none";

  constructor(file: VideoFile, missing: number[], box: readonly [number, number]) {
    this.file = file;
    this.box = box;
    this.missing = new Set(missing);
  }

  /**
   * What it may show at `frame`. One picture; but where the frame has none
   * of its own, the one before it, filtered as it was shown or anew.
   */
  at(frame: number, deblocking: number): string[] {
    if (frame === this.frame) {
      return [this.shown];
    }

    this.frame = frame;
    const { codec, frames } = this.file;
    const decoder = new VideoDecoder(codec, 4096, 4096);
    const present = (i: number) => !this.missing.has(i) && frames[i].length > 0;
    let key = frame;
    while (key >= 0 && !(present(key) && decoder.kind(frames[key]) === FRAME_KINDS.key)) {
      key--;
    }

    let own = false;
    for (let i = key; i >= 0 && i <= frame; i++) {
      own = present(i) && decoder.decode(frames[i]) === DECODE_RESULTS.decoded;
    }

    const pictures = [AS_THE_FRAME_SAYS, 1, 2].map((filter) => this.picture(decoder, filter));
    decoder.close();
    if (present(frame) && kindOf(codec, frames[frame]) === FRAME_KINDS.broken) {
      return ["none"];
    }

    // With no key frame nothing is decoded.
    return key < 0 ? [this.shown] : own ? [pictures[Math.min(deblocking, 2)]] : pictures;
  }

  /** What `decoder` has, cut to the stream's size where it is VP6; one smaller is empty. */
  private picture(decoder: VideoDecoder, filter: number): string {
    const { codec } = this.file;
    if (codec === VIDEO_CODECS.sorenson) {
      return `${decoder.width}x${decoder.height} ${digest(decoder.pixels(filter))}`;
    }

    const [width, height] = this.box;
    const pixels =
      width > decoder.width || height > decoder.height
        ? emptyPicture(width, height, codec === VIDEO_CODECS.vp6 ? 255 : 0)
        : decoder.pixels(filter, null, width, height);
    return `${width}x${height} ${digest(pixels)}`;
  }
}

/** Bytes of a picture of `width` by `height` with nothing in it. */
function emptyPicture(width: number, height: number, alpha: number): Uint8Array {
  return new Uint8Array(width * height * 4).map((_, i) => (i % 4 === 3 ? alpha : 0));
}

function kindOf(codec: number, frame: Uint8Array): number {
  const decoder = new VideoDecoder(codec, 4096, 4096);
  const kind = decoder.kind(frame);
  decoder.close();
  return kind;
}

function brokenKey(codec: number, frame: Uint8Array): boolean {
  const decoder = new VideoDecoder(codec, 4096, 4096);
  const key = decoder.kind(frame) === FRAME_KINDS.key;
  const broken = key && decoder.decode(frame) !== DECODE_RESULTS.decoded;
  decoder.close();
  return broken;
}

const shownBy = (video: VideoObject): string => {
  const picture = video.picture;
  return picture && "pixels" in picture
    ? `${picture.width}x${picture.height} ${digest(picture.pixels)}`
    : "none";
};

/** Frames the timeline goes to: mostly on by one, else back, ahead by a few, or anywhere. */
function ratios(count: number, length: number): number[] {
  let at = below(3) === 0 ? below(count) : 0;
  return Array.from({ length }, (_, i) => {
    if (i > 0) {
      const how = below(12);
      at = how < 7 ? at + 1 : how < 8 ? at : how < 9 ? at + 1 + below(5) : below(count);
      at %= count;
    }

    return at;
  });
}

/** Streams repeated to more frames than a hidden video may lag behind, one in three. */
function longer(file: VideoFile): VideoFile {
  if (below(3) > 0) {
    return file;
  }

  const later = file.frames.slice(1);
  return {
    codec: file.codec,
    frames: [...file.frames, ...Array.from({ length: 4 }, () => later).flat()],
  };
}

/** Sizes of a stream: what VP6 is cut to. */
const BOXES: readonly [number, number][] = [
  [80, 48],
  [64, 48],
  [61, 45],
  [33, 64],
  [17, 1],
];

const playedCases = Math.ceil(caseCount / 10);
let pictures = 0;
const playing = performance.now();
for (let i = 0; i < playedCases; i++) {
  where = `timeline ${i}`;
  const file = longer(below(3) === 0 ? pick(seeds) : malformed(pick(seeds)));
  const { codec, frames } = file;
  // A key frame whose data is broken is left out too: what follows it builds on what came before.
  const missing = frames
    .map((_, at) => at)
    .filter((at) => below(12) === 0 || brokenKey(codec, frames[at]));
  const deblocking = below(3);
  const box = pick(BOXES);
  const videos = 1 + below(3);
  const length = 30 + below(60);
  const paths = Array.from({ length: videos }, () => ratios(frames.length, length));
  const player = new Player(
    w.swf({
      width: 100,
      height: 100,
      frameRate: 24,
      frameCount: length,
      tags: [
        w.fileAttributes(true),
        w.videoStream(1, ...box, deblocking << 1, codec, frames.length),
        ...frames.flatMap((frame, at) =>
          missing.includes(at) ? [] : [w.videoFrame(1, at, frame)],
        ),
        ...Array.from({ length }, (_, at) => [
          ...paths.map((path, k) =>
            at === 0
              ? w.place({ depth: 1 + k, character: 1, ratio: path[0] })
              : w.place({ depth: 1 + k, move: true, ratio: path[at] }),
          ),
          w.showFrame(),
        ]).flat(),
        w.end(),
      ],
    }),
  );
  await player.start();
  const models = paths.map(() => new Model(file, missing, box));
  const shown = [...(player.root as MovieClip).children] as VideoObject[];
  check(shown.length === videos, `${shown.length} videos of ${videos}`);

  // For how many frames more each is not asked for its picture, as a hidden one is not.
  const hidden = paths.map(() => 0);
  const filters = paths.map(() => AS_THE_FRAME_SAYS);
  for (let at = 0; at < length; at++) {
    if (at > 0) {
      player.tick();
    }

    for (const [k, video] of shown.entries()) {
      where = `timeline ${i}, frame ${at}, video ${k} at ${paths[k][at]}`;
      check(video.frame === paths[k][at], `the player has it at ${video.frame}`);
      if (at > 0 && paths[k][at] !== paths[k][at - 1]) {
        filters[k] = paths[k][at] < paths[k][at - 1] ? AS_THE_FRAME_SAYS : deblocking;
      }

      if (hidden[k] > 0) {
        hidden[k]--;
        continue;
      }

      const expected = models[k].at(paths[k][at], filters[k]);
      const now = shownBy(video);
      check(expected.includes(now), `${now} shown, ${expected.join(" or ")} expected`);
      models[k].shown = now;
      pictures++;
      hidden[k] = below(15) === 0 ? below(50) : 0;
    }
  }

  player.destroy();
}

console.log(
  `${playedCases} timelines: ${pictures} pictures as every frame decoded gives them ` +
    `(${Math.round(performance.now() - playing)} ms)`,
);
