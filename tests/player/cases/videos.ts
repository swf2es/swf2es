// The player's cases of video (cases.ts): in the SWF itself, DefineVideoStream
// and VideoFrame, and in FLV files a NetStream plays. The streams are
// videos/'s (videos/README.md). In `lit`, frame n lights macroblock n of 80 by 48 pixels, but for the key frames,
// 0 and 5, which light all up to their own: what is lit tells which frames
// were decoded.
import { flv } from "../../flv-writer.ts";
import { type H264File, h264Tags, type Yuv } from "../../h264-writer.ts";
import { mp4, videoTrack } from "../../mp4-writer.ts";
import { scriptTag, videoTag } from "../../stream-media.ts";
import * as w from "../../swf-writer.ts";
import { mp4Files } from "../mp4-files.ts";
import type { Compile } from "../scripts.ts";
import { type VideoFile, videoClip, videoFile, videoTags } from "../videos.ts";
import { as1, bare, type PlayerCase, square } from "./common.ts";

const LIT = videoFile("lit");
const SORENSON = videoFile("sorenson");

/** 0 to `n` - 1. */
const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

const at = (x: number, y: number) => ({ tx: x * 20, ty: y * 20 });

/** AS1 that has _global.lit(clip) give the macroblocks lit in what drawing it gives. */
const LIT_SCRIPT = `
  _global.lit = function(clip) {
    var b = new flash.display.BitmapData(80, 48, false, 0x336699);
    b.draw(clip);
    var s = "";
    for (var y = 8; y < 48; y += 16) {
      for (var x = 8; x < 80; x += 16) {
        var blue = b.getPixel(x, y) & 255;
        s += blue > 200 ? "#" : blue > 100 ? "+" : ".";
      }
    }
    b.dispose();
    return s;
  };`;

interface Avm1Video {
  width: number;
  height: number;
  /** What comes before the first frame's script. */
  tags: Uint8Array[];
  /** Each frame's script. */
  scripts: string[];
}

const avm1Movie = ({ width, height, tags, scripts }: Avm1Video): Uint8Array =>
  w.swf({
    version: 8,
    width,
    height,
    frameRate: 24,
    frameCount: scripts.length,
    tags: [
      w.backgroundColor(0x336699),
      ...tags,
      as1(LIT_SCRIPT, 8),
      ...scripts.flatMap((script, i) => [
        as1(i === scripts.length - 1 ? `${script} stop();` : script, 8),
        w.showFrame(),
      ]),
      w.end(),
    ],
  });

/** Placed videos in AS3: which class and frame each is, gotos, and what scripts do to them. */
function scriptedVideos(compile: Compile): Uint8Array {
  const script = "EmbeddedVideo";
  return w.swf({
    width: 300,
    height: 120,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x336699),
      ...videoTags(1, LIT, 80, 48),
      ...videoTags(2, LIT, 80, 48),
      videoClip(10, 1, upTo(12)),
      videoClip(11, 2, upTo(12)),
      videoClip(12, 2, [6]),
      w.doAbc(compile("BoundVideo"), "BoundVideo"),
      w.doAbc(compile(script), script),
      w.symbolClass([
        [2, "BoundVideo"],
        [0, script],
      ]),
      w.place({ depth: 1, character: 10, name: "clip" }),
      w.place({ depth: 2, character: 11, name: "bound", matrix: at(100, 0) }),
      w.place({ depth: 3, character: 12, name: "still", matrix: at(200, 0) }),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** What `clips` show at each frame, by their ratios. */
function pickedFrames(): Uint8Array {
  const clips: Record<string, Uint8Array[]> = {
    each: upTo(12).flatMap((ratio) => [
      ratio === 0
        ? w.place({ depth: 1, character: 1, ratio, name: "v" })
        : w.place({ depth: 1, move: true, ratio }),
      w.showFrame(),
    ]),
    // A place without a ratio shows the first frame, and a move without one changes nothing.
    none: [
      w.place({ depth: 1, character: 1, name: "v" }),
      w.showFrame(),
      w.place({ depth: 1, move: true, matrix: at(0, 0) }),
      w.showFrame(),
      w.place({ depth: 1, move: true, ratio: 4 }),
      w.showFrame(),
      w.place({ depth: 1, move: true, matrix: at(0, 0) }),
      w.showFrame(),
    ],
    replaced: upTo(8).flatMap((ratio) => [
      ...(ratio > 0 ? [w.remove(1)] : []),
      w.place({ depth: 1, character: 1, ratio, name: "v" }),
      w.showFrame(),
    ]),
    jumps: [0, 3, 9, 2, 1, 11, 4, 8].flatMap((ratio, i) => [
      w.place({ depth: 1, move: i > 0, ...(i === 0 && { character: 1 }), ratio, name: "v" }),
      w.showFrame(),
    ]),
    // Past the last frame they start again.
    past: [0, 11, 12, 13, 23, 24, 25, 1000, 65535, 3].flatMap((ratio, i) => [
      w.place({ depth: 1, move: i > 0, ...(i === 0 && { character: 1 }), ratio, name: "v" }),
      w.showFrame(),
    ]),
  };
  const names = Object.keys(clips);
  return avm1Movie({
    width: 300,
    height: 110,
    tags: [
      ...videoTags(1, LIT, 80, 48),
      ...names.map((name, i) =>
        w.sprite(10 + i, clips[name].filter((tag) => tag.length === 2).length, [
          ...clips[name],
          w.end(),
        ]),
      ),
      ...names.map((name, i) =>
        w.place({
          depth: i + 1,
          character: 10 + i,
          name,
          matrix: at((i % 3) * 100, Math.floor(i / 3) * 60),
        }),
      ),
    ],
    scripts: upTo(16).map((frame) =>
      names
        .map(
          (name) =>
            `trace("${frame} ${name} " + ${name}._currentframe + " " + _global.lit(${name}) + " " + ${name}.v.width + "x" + ${name}.v.height);`,
        )
        .join("\n"),
    ),
  });
}

/** AVM1's Video on frames of its own: gotos, clear, attachVideo, what its stream's videos share. */
function avm1Videos(): Uint8Array {
  const tell = (when: string, clip: string) =>
    `trace("${when} ${clip} " + ${clip}._currentframe + " " + _global.lit(${clip}) + " tag " + ${clip}.v.tag + " " + ${clip}.v.width + " " + ${clip}.v.smoothing + " " + ${clip}.v.deblocking + " " + ${clip}.v._width);`;
  const steps = [
    `a.gotoAndStop(4); b.stop();`,
    `a.v.tag = "A"; b.v.tag = "B"; c.v.tag = "C";
     trace(typeof a.v + " " + (a.v instanceof Video) + " " + a.v._name);`,
    `a.gotoAndStop(2);${tell("back", "a")}`,
    `a.v.clear();${tell("clear", "a")}`,
    `${tell("cleared", "a")}a.gotoAndStop(3);${tell("next", "a")}`,
    `a.v.attachVideo(null);${tell("null", "a")}`,
    `a.v.smoothing = true; a.v.deblocking = 9;${tell("set", "a")}${tell("shared", "b")}`,
    `b.v._alpha = 50; b.v._xscale = 200; b.gotoAndStop(6);${tell("moved", "b")}`,
    `trace(a.hitTest(5, 5, true) + " " + a.hitTest(85, 5, true) + " " + a.hitTest(5, 5, false));`,
    "",
    "",
    "",
    "",
  ];
  return avm1Movie({
    width: 300,
    height: 60,
    tags: [
      ...videoTags(1, LIT, 80, 48),
      videoClip(10, 1, upTo(12)),
      ...["a", "b", "c"].map((name, i) =>
        w.place({ depth: i + 1, character: 10, name, matrix: at(i * 100, 0) }),
      ),
    ],
    scripts: steps.map((step, i) => `${tell(`${i}`, "c")}${step}`),
  });
}

/** Streams with frames missing, empty, given twice, or that nothing can start at. */
function gaps(): Uint8Array {
  const without = (...gone: number[]) => ({
    frames: (id: number) =>
      LIT.frames.flatMap((frame, i) => (gone.includes(i) ? [] : [w.videoFrame(id, i, frame)])),
  });
  const instead = (data: Record<number, Uint8Array>) => ({
    frames: (id: number) => LIT.frames.map((frame, i) => w.videoFrame(id, i, data[i] ?? frame)),
  });
  const order = [0, 1, 2, 3, 4, 5, 6, 7, 8, 2, 3, 8, 7];
  const streams: Record<
    string,
    { frames: (id: number) => Uint8Array[]; ratios: number[]; count?: number }
  > = {
    missing: { ...without(3, 4), ratios: order },
    keyless: { ...without(5), ratios: [4, 5, 6, 7, 5, 11, 0, 7] },
    startless: { ...without(0), ratios: [0, 1, 2, 5, 6, 1, 7, 3, 2] },
    // Back to where no key frame is before, the picture stays, and what follows does not change it.
    back: {
      frames: (id) =>
        [LIT.frames[0], ...LIT.frames.slice(6, 9)].flatMap((frame, i) => [
          w.videoFrame(id, 5 + i, frame),
          w.videoFrame(id, 1 + i, LIT.frames[1 + i]),
        ]),
      ratios: [6, 1, 2, 3, 7, 8, 2, 5, 3, 6],
    },
    empty: { ...instead({ 2: new Uint8Array(0), 7: new Uint8Array(0) }), ratios: order },
    // Its header cannot be read: nothing is shown, and the next frame builds on the one before.
    headless: {
      ...instead({ 2: LIT.frames[2].slice(0, 3) }),
      ratios: [0, 1, 2, 3, 5, 6],
    },
    twice: {
      frames: (id) => [
        ...LIT.frames.map((frame, i) => w.videoFrame(id, i, frame)),
        w.videoFrame(id, 2, LIT.frames[7]),
        w.videoFrame(id, 5, LIT.frames[0]),
      ],
      ratios: [0, 1, 2, 3, 5, 6],
    },
    short: {
      frames: (id) => LIT.frames.slice(0, 6).map((frame, i) => w.videoFrame(id, i, frame)),
      ratios: [0, 5, 6, 7],
      count: 6,
    },
  };
  const names = Object.keys(streams);
  const longest = Math.max(...names.map((name) => streams[name].ratios.length));
  return avm1Movie({
    width: 400,
    height: 110,
    tags: names.flatMap((name, i) => {
      const { frames, ratios, count = LIT.frames.length } = streams[name];
      return [
        w.videoStream(1 + i, 80, 48, 0, LIT.codec, count),
        ...frames(1 + i),
        videoClip(50 + i, 1 + i, ratios),
        w.place({
          depth: i + 1,
          character: 50 + i,
          name,
          matrix: at((i % 4) * 100, Math.floor(i / 4) * 60),
        }),
      ];
    }),
    scripts: upTo(longest).map((frame) =>
      names
        .filter((name) => frame < streams[name].ratios.length)
        .map(
          (name) =>
            `trace("${name} ${streams[name].ratios[frame]} " + _global.lit(${name}) + " " + ${name}.v.width);`,
        )
        .join("\n"),
    ),
  });
}

type Placed = Partial<Parameters<typeof w.place>[0]>;

interface Shown {
  file: VideoFile;
  box: [number, number];
  flags?: number;
  place?: Placed;
}

/**
 * Streams side by side, each played by the root's own frames: no script, so
 * AVM1's and AS3's play alike. `under` and `over` are what is placed below
 * and above them, of character 100, a square of 40 pixels.
 */
function playing(
  as3: boolean,
  size: [number, number],
  frames: number,
  shown: Shown[],
  { under = [], over = [] }: { under?: Placed[]; over?: Placed[] } = {},
): Uint8Array {
  return w.swf({
    width: size[0],
    height: size[1],
    frameRate: 24,
    frameCount: frames,
    tags: [
      w.fileAttributes(as3),
      w.backgroundColor(0x336699),
      ...shown.flatMap(({ file, box, flags }, i) => videoTags(1 + i, file, ...box, flags)),
      ...(under.length + over.length > 0 ? [square(100, 0xffcc00, 800)] : []),
      ...under.map((place, i) => w.place({ depth: 1 + i, character: 100, ...place })),
      ...over.map((place, i) => w.place({ depth: 100 + i, character: 100, ...place })),
      ...upTo(frames).flatMap((ratio) => [
        ...shown.map(({ place }, i) =>
          ratio === 0
            ? w.place({ depth: 50 + i, character: 1 + i, ratio, ...place })
            : w.place({ depth: 50 + i, move: true, ratio }),
        ),
        w.showFrame(),
      ]),
      w.end(),
    ],
  });
}

const SMOOTHED = 1;
/** DefineVideoStream's deblocking: 0 as each frame says, 1 off, more on. */
const deblocking = (value: number): number => value << 1;

/** As the stream says from its second frame on, and as its frames do on the first, whichever it is. */
const deblocked = (as3: boolean) =>
  playing(
    as3,
    [270, 74],
    12,
    [0, 1, 2].map((value, i) => ({
      file: SORENSON,
      box: [80, 64],
      flags: deblocking(value),
      place: { matrix: at(5 + i * 90, 5) },
    })),
  );

const scaled = (as3: boolean) =>
  playing(as3, [420, 170], 6, [
    // Grey, and at a whole scale: unsmoothed, Flash picks a pixel's colour from another texel than
    // its brightness, and in between puts texels' edges a pixel further.
    { file: LIT, box: [80, 48], place: { matrix: { a: 2, d: 2 } } },
    {
      file: SORENSON,
      box: [80, 64],
      flags: SMOOTHED,
      place: { matrix: { a: 2.5, d: 2.5, ...at(210, 0) } },
    },
  ]);

/** Smoothing set on one of three of a stream's videos: on one there already, and one placed after. */
function smoothingSet(): Uint8Array {
  const clip = (depth: number, id: number, name: string, x: number, y: number) =>
    w.place({ depth, character: id, name, matrix: { a: 2, d: 2, ...at(x, y) } });
  // Key frames alone, as in `scaled`.
  const go = (names: string[], frame: number) =>
    names.map((name) => `${name}.gotoAndStop(${frame});`).join(" ");
  const tell = `trace(a1.v.smoothing + " " + b1.v.smoothing + " " + a2.v.smoothing + " " + b2.v.smoothing);`;
  const steps = [
    go(["a1", "b1", "a2", "b2"], 6),
    "",
    `a1.v.smoothing = true; a2.v.smoothing = false; ${tell}`,
    "",
    go(["c1", "c2"], 6),
    go(["b1", "b2"], 1),
    `${go(["b1", "b2"], 6)} ${tell}`,
    "",
    "b1.v.smoothing = true; b2.v.smoothing = true;",
    "",
  ];
  return w.swf({
    version: 8,
    width: 500,
    height: 200,
    frameRate: 24,
    frameCount: steps.length,
    tags: [
      w.backgroundColor(0x336699),
      ...[0, SMOOTHED].flatMap((flags, i) => [
        ...videoTags(1 + i, LIT, 80, 48, flags),
        videoClip(11 + i, 1 + i, upTo(12)),
        clip(1 + i * 3, 11 + i, `a${1 + i}`, 0, i * 100),
        clip(2 + i * 3, 11 + i, `b${1 + i}`, 170, i * 100),
      ]),
      ...steps.flatMap((step, i) => [
        ...(i === 4 ? [clip(3, 11, "c1", 340, 0), clip(6, 12, "c2", 340, 100)] : []),
        as1(i === steps.length - 1 ? `${step} stop();` : step, 8),
        w.showFrame(),
      ]),
      w.end(),
    ],
  });
}

/** Sizes a stream codes its own way, and boxes of another size than the pictures. */
const sizes = playing(true, [360, 240], 8, [
  { file: videoFile("sorenson-odd"), box: [97, 51] },
  { file: videoFile("sorenson-fixed"), box: [160, 120], place: { matrix: at(100, 0) } },
  { file: videoFile("sorenson-wide"), box: [264, 20], place: { matrix: at(0, 125) } },
  { file: videoFile("sorenson-droppable"), box: [64, 48], place: { matrix: at(270, 0) } },
  { file: SORENSON, box: [120, 80], flags: SMOOTHED, place: { matrix: at(0, 150) } },
]);

/** A video masked, masking, in colour, and blended with what is under it. */
function placedAlike(as3: boolean): Uint8Array {
  const video = (depth: number, x: number, place: Placed = {}): Uint8Array =>
    w.place({ depth, character: 10, matrix: at(x, 0), ...place });
  return w.swf({
    width: 450,
    height: 90,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(as3),
      w.backgroundColor(0x336699),
      ...videoTags(1, SORENSON, 80, 64, SMOOTHED),
      square(2, 0xffcc00, 800),
      videoClip(10, 1, upTo(12)),
      w.place({ depth: 1, character: 2, clipDepth: 2, matrix: at(10, 10) }),
      video(2, 0),
      video(3, 90, { clipDepth: 4 }),
      w.place({ depth: 4, character: 2, matrix: at(110, 30) }),
      video(5, 180, {
        colorTransform: { mult: [0.5, 1, 1, 0.5], add: [80, 0, 0, 0] },
      }),
      w.place({ depth: 6, character: 2, matrix: at(280, 20) }),
      video(7, 270, { blendMode: 3 }),
      w.place({ depth: 8, character: 2, matrix: at(370, 20) }),
      video(9, 360, { blendMode: 5 }),
      w.showFrame(),
      w.end(),
    ],
  });
}

const VP6_ALPHA = videoFile("vp6-alpha");

/** One in the place of a picture's last column, `height` pixels of it. */
const column = (x: number, y: number, height: number): Placed => ({
  matrix: { a: 1 / 40, d: height / 40, ...at(x, y) },
});

/**
 * VP6 is coded in whole blocks of 16 pixels, and cut to the stream's size: the
 * first two are 64 by 48 and 64 by 64. One smaller than its stream is black.
 * On all but key frames Flash limits the last column's luma and chroma to
 * video's range before it converts them, and no other's: so that is covered.
 */
const vp6 = (as3: boolean) =>
  playing(
    as3,
    [430, 80],
    13,
    [
      { file: videoFile("vp6-simple"), box: [61, 45], place: { matrix: at(5, 5) } },
      { file: videoFile("vp6-huffman"), box: [50, 60], place: { matrix: at(75, 5) } },
      { file: videoFile("vp6-advanced"), box: [80, 48], place: { matrix: at(135, 5) } },
      // The levels of deblocking change nothing.
      {
        file: videoFile("vp6-advanced"),
        box: [80, 48],
        flags: deblocking(5),
        place: { matrix: at(225, 5) },
      },
      { file: videoFile("vp6-huffman"), box: [65, 64], place: { matrix: at(315, 5) } },
      { file: videoFile("vp6-simple"), box: [20, 49], place: { matrix: at(390, 5) } },
    ],
    { over: [column(65, 5, 45), column(124, 5, 60), column(214, 5, 48), column(304, 5, 48)] },
  );

/** VP6 with alpha over a square: whole, cut, one smaller than its stream, which is nothing, and larger. */
const vp6Alpha = (as3: boolean) =>
  playing(
    as3,
    [480, 140],
    9,
    [
      { file: VP6_ALPHA, box: [80, 64], place: { matrix: at(5, 5) } },
      { file: VP6_ALPHA, box: [70, 50], place: { matrix: at(95, 5) } },
      { file: VP6_ALPHA, box: [81, 64], place: { matrix: at(185, 5) } },
      {
        file: VP6_ALPHA,
        box: [80, 64],
        flags: SMOOTHED,
        place: { matrix: { a: 2, d: 2, ...at(275, 5) } },
      },
    ],
    { under: [5, 95, 185, 275].map((x) => ({ matrix: at(x, 5) })) },
  );

/** One with alpha masked, masking, in colour, blended and drawn into a bitmap; and where it is hit. */
function vp6AlphaPlaced(): Uint8Array {
  const video = (depth: number, x: number, place: Placed = {}): Uint8Array =>
    w.place({ depth, character: 1, ratio: 5, matrix: at(x, 0), ...place });
  return avm1Movie({
    width: 540,
    height: 70,
    tags: [
      ...videoTags(1, VP6_ALPHA, 80, 64),
      square(2, 0xffcc00, 800),
      w.place({ depth: 1, character: 2, clipDepth: 2, matrix: at(10, 10) }),
      video(2, 0),
      video(3, 90, { clipDepth: 4 }),
      w.place({ depth: 4, character: 2, matrix: at(90, 0) }),
      w.place({ depth: 5, character: 2, matrix: at(200, 20) }),
      video(6, 180, { colorTransform: { mult: [0.5, 1, 1, 0.5], add: [80, 0, 0, 0] } }),
      w.place({ depth: 7, character: 2, matrix: at(290, 20) }),
      video(8, 270, { blendMode: 3, name: "hit" }),
      w.place({ depth: 9, character: 2, matrix: at(380, 20) }),
      video(10, 360, { blendMode: 5, name: "drawn" }),
    ],
    scripts: [
      `var b = new flash.display.BitmapData(80, 64, true, 0);
       b.draw(this, new flash.geom.Matrix(1, 0, 0, 1, -360, 0));
       this.createEmptyMovieClip("copy", 20).attachBitmap(b, 1);
       copy._x = 450;
       trace("corner " + this.hitTest(271, 1, true) + " outside " + this.hitTest(355, 1, true));
       trace(hit.width + "x" + hit.height + " alpha " + (b.getPixel32(40, 32) >>> 24));`,
    ],
  });
}

/**
 * What a channel of coded pictures may differ by: Flash's inverse transform
 * and colours round otherwise, which grows a little from a key frame on.
 * Deblocking or not is up to 14 on these.
 */
const CODED = 9;
/** VP6 leaves no choice but the colours' rounding. */
const EXACT = 1;
/**
 * And with alpha, whose colours Flash limits to video's range before it
 * converts them: some dark pixels' are up to 12 brighter in it.
 */
const LIMITED = 12;
/** And of those drawn larger, smoothed: here the stage has several samples a pixel, in Flash one. */
const ENLARGED = 14;

/** A Sorenson stream as an FLV whose picture i comes at `times[i]` ms; 0 and 5 are its key frames. */
const streamed = ({ frames }: VideoFile, times: number[]): Uint8Array =>
  flv([
    scriptTag(0, "onMetaData", { duration: 10 }),
    ...times.map((time, i) => videoTag(time, frames[i], { key: i === 0 || i === 5 })),
  ]);
/** Picture 4 is there from 0.8 s to 4 s, where a key frame is. */
const HELD = [0, 40, 80, 120, 800, 4000, 4040, 4080, 9000];
/** The same for an MP4: none of its pictures is shown before its time. */
const HELD_ON = [...HELD.slice(0, 8), 4120];

/**
 * LIT's pictures in H.264, two of three shown before the one that is decoded
 * ahead of them: in greys, which every decoder's conversion to RGB gives
 * alike.
 */
const streamedH264 = (frame: number[], more: Partial<H264File> = {}) => {
  const [white, grey]: Yuv[] = [
    [235, 128, 128],
    [40, 128, 128],
  ];
  const paint = (n: number, column: number, row: number) => (row * 5 + column <= n ? white : grey);
  const file = { width: 80, height: 48, count: frame.length, frame, key: 5, between: 2, paint };
  return h264Tags({ ...file, ...more });
};
/** The files of "StreamedVideo" in H.264, each made by `fileOf`; the last is cut on two sides, its pixels half as wide again as high. */
const streamedFiles = (
  held: number[],
  fileOf: (tags: ReturnType<typeof h264Tags>) => Uint8Array,
) => ({
  "stream-held.flv": fileOf(streamedH264(held)),
  "stream-short.flv": fileOf(streamedH264(upTo(12).map((i) => i * 40))),
  "stream-coded.flv": fileOf(streamedH264(held, { width: 72, height: 44, aspect: [3, 2] })),
});

/** scripts/StreamedMp4.as in ActionScript 2. */
const streamedMp4 = (): Uint8Array =>
  avm1Movie({
    width: 200,
    height: 60,
    tags: [],
    scripts: [
      `function told(value) {
         if (typeof value != "object") { return typeof value + " " + value; }
         var all = [];
         for (var name in value) { all.push(name + "=" + told(value[name])); }
         all.sort();
         return (value instanceof Array ? "Array" + value.length : "Object") + "{" + all.join(", ") + "}";
       }
       var files = ${JSON.stringify(Object.keys(mp4Files).map((name) => name.slice(0, -4)))};
       var names = ["onMetaData", "onXMPData", "onTextData", "onImageData", "onCuePoint", "onFoo"];
       var seeks = [1.5, 0.9, 2.999, 4, 3];
       var lines = {};
       var streams = {};
       var nc = new NetConnection(); nc.connect(null);
       function teller(name, lines) {
         return function() { lines.push(name + " " + told(arguments)); };
       }
       function begin(file) {
         var stream = new NetStream(nc);
         var said = [];
         lines[file] = said;
         for (var i = 0; i < names.length; i++) { stream[names[i]] = teller(names[i], said); }
         stream.onStatus = function(info) {
           var code = info.code.substr(10);
           if (code == "Seek.InvalidTime") { said.push(code + " " + info.level + " " + info.details); }
           if (code == "Play.Start" || code == "Play.FileStructureInvalid" || code == "Play.NoSupportedTrackFound") {
             said.push(code + " " + info.level);
           }
         };
         stream.play(file + ".mp4");
         streams[file] = stream;
       }
       for (var i = 0; i < files.length; i++) { begin(files[i]); }
       var frame = 0;
       onEnterFrame = function() {
         frame++;
         if (frame % 6 == 0 && seeks.length > 0) {
           lines.seek.push("at " + int(streams.seek.time));
           streams.seek.seek(seeks.shift());
         }
         if (frame == 42) {
           lines.seek.push("at " + int(streams.seek.time));
           for (var i = 0; i < files.length; i++) {
             trace(files[i]);
             for (var k = 0; k < lines[files[i]].length; k++) { trace(lines[files[i]][k]); }
           }
         }
       };`,
    ],
  });

/**
 * Placed videos stopped at frame 2, with streams attached: `covered`'s shows picture 4;
 * `later`'s is paused there and its clip goes on to frame 8; `cleared`'s is paused and its video
 * cleared. None is idle or taken off: Flash then refuses to draw the stage into the capture's
 * bitmap (tests/unit/player/media/embedded-video.test.ts and avm1/streams.test.ts have those).
 */
const streamedFrames = (compile: Compile | null): Uint8Array => {
  const names = ["covered", "later", "cleared"];
  const placed = [
    ...videoTags(1, LIT, 80, 48),
    videoClip(10, 1, upTo(12)),
    ...names.map((name, i) =>
      w.place({
        depth: i + 1,
        character: 10,
        name,
        matrix: at(i * 90, 0),
      }),
    ),
  ];
  if (!compile) {
    return avm1Movie({
      width: 270,
      height: 60,
      tags: placed,
      scripts: [
        `var names = ${JSON.stringify(names)};
         var streams = {};
         var nc = new NetConnection(); nc.connect(null);
         for (var i = 0; i < names.length; i++) {
           var clip = this[names[i]];
           clip.gotoAndStop(2);
           var stream = new NetStream(nc);
           stream.play("stream-held.flv");
           clip.v.attachVideo(stream);
           streams[names[i]] = stream;
         }
         var frame = 0;
         onEnterFrame = function() {
           frame++;
           if (frame == 30) {
             streams.later.pause();
             later.gotoAndStop(8);
             streams.cleared.pause();
             cleared.v.clear();
           }
           if (frame == 38) {
             for (var i = 0; i < names.length; i++) {
               var clip = _root[names[i]];
               trace(names[i] + " " + clip._currentframe + " " + clip.v.width + "x" + clip.v.height);
             }
           }
         };`,
      ],
    });
  }

  const script = "StreamedFrames";
  return w.swf({
    version: 32,
    width: 270,
    height: 60,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0x336699),
      w.doAbc(compile(script), script),
      w.symbolClass([[0, script]]),
      ...placed,
      w.showFrame(),
      w.end(),
    ],
  });
};

export const videoCases: PlayerCase[] = [
  {
    name: "streamed-video",
    build: (compile) => bare(compile("StreamedVideo"), 1, "StreamedVideo", 560, 160),
    files: {
      "stream-held.flv": streamed(LIT, HELD),
      "stream-short.flv": streamed(
        LIT,
        upTo(12).map((i) => i * 40),
      ),
      "stream-coded.flv": streamed(SORENSON, HELD),
    },
    frames: 40,
    capture: [39],
    tolerance: ENLARGED,
    maxOutliers: 0,
  },
  {
    name: "appended-video",
    build: (compile) => bare(compile("AppendedVideo"), 1, "AppendedVideo", 360, 120),
    // adl's harness is a newer SWF, and by its version this one would be told of its seeks' starts.
    projector: 2,
    files: {
      "stream-held.flv": streamed(LIT, HELD),
      "stream-short.flv": streamed(
        LIT,
        upTo(12).map((i) => i * 40),
      ),
    },
    frames: 40,
    capture: [39],
    tolerance: 2,
    maxOutliers: 0,
  },
  {
    name: "streamed-h264",
    // The projector decodes no H.264 of these files' in an older SWF.
    build: (compile) => bare(compile("StreamedVideo"), 1, "StreamedVideo", 560, 160, 11),
    projector: 2,
    files: streamedFiles(HELD, (tags) => flv(tags.map(({ tag }) => tag))),
    frames: 40,
    capture: [39],
    // Flash rounds these greys down, white to 254, and the browser up.
    tolerance: 3,
    maxOutliers: 0,
  },
  {
    // The same in MP4, known by its bytes whatever its name: a seek goes back to a key frame here.
    name: "streamed-mp4",
    build: (compile) => bare(compile("StreamedVideo"), 1, "StreamedVideo", 560, 160, 11),
    projector: 2,
    files: streamedFiles(HELD_ON, (tags) => mp4([videoTrack(tags, { width: 80, height: 48 })])),
    frames: 40,
    capture: [39],
    tolerance: 3,
    maxOutliers: 0,
  },
  {
    name: "streamed-mp4-files",
    build: (compile) => bare(compile("StreamedMp4"), 1, "StreamedMp4", 200, 60, 11),
    projector: 3,
    files: mp4Files,
    frames: 44,
    capture: [43],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "avm1-streamed-mp4-files",
    swf: streamedMp4(),
    traced: true,
    projector: 3,
    files: mp4Files,
    frames: 44,
    capture: [43],
    tolerance: 0,
    maxOutliers: 0,
  },
  ...[true, false].map(
    (as3): PlayerCase => ({
      name: `${as3 ? "" : "avm1-"}streamed-video-frames`,
      ...(as3 ? { build: streamedFrames } : { swf: streamedFrames(null), traced: true }),
      files: { "stream-held.flv": streamed(LIT, HELD) },
      // Each goto takes one of these from what Flash's harness plays of the AS3 one.
      frames: 50,
      capture: [49],
      tolerance: 2,
      maxOutliers: 0,
    }),
  ),
  {
    name: "embedded-video",
    build: scriptedVideos,
    frames: 20,
    // A goto sends Flash's harness an EXIT_FRAME of its own, by which it counts frames.
    capture: [1],
    tolerance: 2,
    maxOutliers: 0,
  },
  {
    name: "embedded-video-frames",
    swf: pickedFrames(),
    traced: true,
    frames: 16,
    capture: [1, 6],
    tolerance: 2,
    maxOutliers: 0,
  },
  {
    name: "embedded-video-gaps",
    swf: gaps(),
    traced: true,
    frames: 13,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "avm1-embedded-video",
    swf: avm1Videos(),
    traced: true,
    frames: 14,
    capture: [2, 4, 8, 12],
    tolerance: 2,
    maxOutliers: 0,
  },
  ...[true, false].map((as3) => ({
    name: `${as3 ? "" : "avm1-"}embedded-video-deblocking`,
    swf: deblocked(as3),
    frames: 14,
    capture: [1, 2, 7, 9, 13],
    tolerance: CODED,
    maxOutliers: 0,
  })),
  ...[true, false].map((as3) => ({
    name: `${as3 ? "" : "avm1-"}embedded-video-scaled`,
    swf: scaled(as3),
    // Its key frames: on others Flash leaves out rows of an unsmoothed one drawn larger.
    frames: 6,
    capture: [1, 6],
    tolerance: ENLARGED,
    maxOutliers: 0,
  })),
  {
    name: "avm1-embedded-video-smoothing",
    swf: smoothingSet(),
    traced: true,
    frames: 11,
    capture: [2, 4, 6, 8, 10],
    tolerance: 2,
    maxOutliers: 0,
  },
  {
    name: "embedded-video-sizes",
    swf: sizes,
    frames: 8,
    capture: [1, 4, 7, 8],
    tolerance: ENLARGED,
    maxOutliers: 0,
  },
  ...[true, false].map((as3) => ({
    name: `${as3 ? "" : "avm1-"}embedded-video-placed`,
    swf: placedAlike(as3),
    frames: 9,
    capture: [2, 9],
    tolerance: CODED,
    maxOutliers: 0,
  })),
  ...[true, false].map((as3) => ({
    name: `${as3 ? "" : "avm1-"}embedded-vp6`,
    swf: vp6(as3),
    frames: 14,
    capture: [1, 2, 6, 9, 11, 13],
    tolerance: EXACT,
    maxOutliers: 0,
  })),
  ...[true, false].map((as3) => ({
    name: `${as3 ? "" : "avm1-"}embedded-vp6-alpha`,
    swf: vp6Alpha(as3),
    frames: 10,
    capture: [1, 4, 6, 9],
    tolerance: LIMITED,
    maxOutliers: 0,
  })),
  {
    name: "avm1-embedded-vp6-alpha-placed",
    swf: vp6AlphaPlaced(),
    traced: true,
    frames: 3,
    capture: [2],
    tolerance: LIMITED,
    maxOutliers: 0,
  },
];
