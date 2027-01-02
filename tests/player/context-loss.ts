// A WebGL context lost and given back while a SWF plays: what the view
// and its renderer keep on the CPU of what they uploaded must draw the same
// again. Large shapes and small ones in the geometry atlas, a colour
// transform, a gradient and a line; a bitmap that never changes, placed and
// as a smoothed fill, which uploads again from its store; glows, and a
// blurred sprite holding a glowing one, filtered layers drawn ahead of the
// stage, whose kept outputs go with the context. The geometries' arrays are
// let go of once uploaded, so those are made again by their owners after
// the loss: shapes tessellated and stroked again, text's glyph quads in an
// embedded font, advanced and normal, and in a device font. A SWF's own
// video, still and playing, uploads again the picture its decoder gave.
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import * as w from "../swf-writer.ts";
import { stemFont } from "./cases/common.ts";
import {
  playLosingContext,
  playLosingContextPlan,
  playLostAtStart,
  playShaderFault,
} from "./chrome.ts";
import { videoClip, videoFile, videoTags } from "./videos.ts";

/** A closed ring of `n` curves round (cx, cy), `r` twips out: hundreds of vertices once flattened. */
function ring(cx: number, cy: number, r: number, n: number): w.PathCommand[] {
  const at = (a: number, k: number): [number, number] => [
    Math.round(cx + Math.cos(a) * r * k),
    Math.round(cy + Math.sin(a) * r * k),
  ];
  const commands: w.PathCommand[] = [{ move: at(0, 1) }];
  for (let i = 0; i < n; i++) {
    const a = ((i + 0.5) * 2 * Math.PI) / n;
    const b = ((i + 1) * 2 * Math.PI) / n;
    commands.push({ curve: [...at(a, i % 2 ? 1.2 : 0.8), ...at(b, 1)] });
  }

  return commands;
}

const large = w.shape({
  id: 1,
  bounds: [-1400, 1400, -1400, 1400],
  fills: [0x3366cc],
  lines: [{ width: 40, color: 0x113355 }],
  paths: [{ fill1: 1, line: 1, commands: ring(0, 0, 1000, 160) }],
});
const small = w.shape({
  id: 2,
  bounds: [0, 400, 0, 400],
  fills: [0xcc6633],
  paths: [
    {
      fill1: 1,
      commands: [{ move: [0, 0] }, { line: [400, 0] }, { line: [200, 400] }, { line: [0, 0] }],
    },
  ],
});
const shaded = w.shape({
  id: 3,
  bounds: [-1400, 1400, -1400, 1400],
  fills: [
    {
      type: 0x12,
      matrix: { a: 0.08, d: 0.08 },
      stops: [
        [0, 0xffffff],
        [255, 0x228822],
      ],
    },
  ],
  paths: [{ fill1: 1, commands: ring(0, 0, 1200, 120) }],
});
const turning = w.sprite(4, 2, [
  w.place({ depth: 1, character: 1 }),
  w.showFrame(),
  w.place({ depth: 1, move: true, matrix: { a: 0.9, b: 0.3, c: -0.3, d: 0.9 } }),
  w.showFrame(),
]);

// Small shapes moving every frame: batched elements written in place, not rebuilt.
const moving = w.sprite(5, 4, [
  w.place({ depth: 1, character: 2 }),
  w.place({ depth: 2, character: 2, matrix: { tx: 500 } }),
  w.showFrame(),
  w.place({ depth: 1, move: true, matrix: { tx: 120, ty: 40 } }),
  w.place({ depth: 2, move: true, matrix: { tx: 620, ty: -40 } }),
  w.showFrame(),
  w.place({ depth: 1, move: true, matrix: { tx: 240, ty: 80 } }),
  w.place({ depth: 2, move: true, matrix: { tx: 740, ty: -80 } }),
  w.showFrame(),
  w.place({ depth: 1, move: true, matrix: { tx: 120, ty: 120 } }),
  w.place({ depth: 2, move: true, matrix: { tx: 620, ty: 0 } }),
  w.showFrame(),
]);

// DefineBitsLossless2: 16 by 16 premultiplied ARGB, no two rows alike.
const argb = new Uint8Array(16 * 16 * 4);
for (let i = 0; i < 256; i++) {
  argb.set([255, (i * 7) & 0xff, (i * 13) & 0xff, (i * 29) & 0xff], i * 4);
}

const image = w.tag(36, Uint8Array.from([6, 0, 5, 16, 0, 16, 0, ...deflateSync(argb)]), true);
const filled = w.shape({
  id: 7,
  bounds: [0, 1200, 0, 1200],
  fills: [{ type: 0x41, bitmap: 6, matrix: { a: 75, d: 75 } }],
  paths: [
    {
      fill1: 1,
      commands: [{ move: [0, 0] }, { line: [1200, 0] }, { line: [1200, 1200] }, { line: [0, 0] }],
    },
  ],
});

// Text: Stem drawn with advanced anti-aliasing (a CSMTextSettings tag's flash type) and with
// normal, and a device font's.
const csm = (id: number) =>
  w.tag(74, Uint8Array.from([id & 0xff, id >> 8, 0x40, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
const texts = [
  stemFont(20),
  w.editText(21, "123456 lmaW", 3000, 600, 0, { font: 20, fontHeight: 400, useOutlines: true }),
  csm(21),
  w.editText(22, "lm 6543 aW", 3000, 600, 0, { font: 20, fontHeight: 300, useOutlines: true }),
  w.fontName(23, "_sans"),
  w.editText(24, "Lost text", 3000, 600, 0, { font: 23, fontHeight: 300, color: 0x204080 }),
];

// A blurred sprite holding a glowing one: filtered layers in a filtered layer.
const nested = w.sprite(8, 1, [
  w.place({ depth: 1, character: 2, glows: [{ color: 0x00ccff, blur: 4, strength: 2 }] }),
  w.showFrame(),
]);

const video = videoFile("sorenson");
const videos = [
  ...videoTags(30, video, 80, 64),
  videoClip(
    31,
    30,
    video.frames.map((_, i) => i),
  ),
];

const tags: Uint8Array[] = [
  w.fileAttributes(false),
  ...videos,
  large,
  small,
  shaded,
  turning,
  moving,
  image,
  filled,
  nested,
  ...texts,
];
let depth = 1;
for (let i = 0; i < 24; i++) {
  const tx = 600 + (i % 6) * 1300;
  const ty = 600 + Math.floor(i / 6) * 1300;
  tags.push(
    w.place({
      depth: depth++,
      character: i % 3 === 2 ? 4 : 1,
      matrix: { a: 0.5, d: 0.5, tx, ty },
      colorTransform: i % 5 === 0 ? { mult: [0.5, 1, 1, 1], add: [60, 0, 0, 0] } : undefined,
      // Glowing: filtered layers drawn ahead of the stage.
      glows: i % 4 === 1 ? [{ color: 0xff3300, blur: 6, strength: 2 }] : undefined,
    }),
    w.place({ depth: depth++, character: 2, matrix: { tx: tx + 200, ty: ty + 200 } }),
  );
}

for (let i = 0; i < 6; i++) {
  tags.push(w.place({ depth: depth++, character: 5, matrix: { tx: 300 + i * 1200, ty: 5200 } }));
}

tags.push(
  w.place({ depth: depth++, character: 3, matrix: { a: 0.6, d: 0.6, tx: 7000, ty: 5000 } }),
  w.place({
    depth: depth++,
    character: 6,
    matrix: { a: 4, d: 4, tx: 200, ty: 3800 },
    hasImage: true,
  }),
  w.place({ depth: depth++, character: 7, matrix: { tx: 1700, ty: 3800 } }),
  w.place({ depth: depth++, character: 8, matrix: { tx: 4500, ty: 4300 }, blurs: [3] }),
  w.place({ depth: depth++, character: 30, ratio: 3, matrix: { tx: 6200, ty: 3000 } }),
  w.place({ depth: depth++, character: 31, matrix: { tx: 6200, ty: 4400 } }),
  w.place({ depth: depth++, character: 21, matrix: { tx: 200, ty: 200 } }),
  w.place({ depth: depth++, character: 24, matrix: { tx: 200, ty: 5300 } }),
  // The run that turns every third object in 3D leaves text alone: text in 3D draws a few pixels
  // apart once the context comes back, its arrays let go of or not.
  w.place({ depth: depth++, character: 2, matrix: { tx: 6000, ty: 200 } }),
  w.place({ depth: depth++, character: 22, matrix: { tx: 3400, ty: 200 } }),
  w.showFrame(),
  w.end(),
);
const swf = w.swf({ width: 400, height: 300, frameCount: 1, tags });

// Layers: a glowing sprite's, and sprites blended over (overlay, read from a copy of what is
// below) and screened (blended by the GPU), all drawn again from their objects once the context
// is back.
const parts = w.sprite(8, 1, [
  w.place({ depth: 1, character: 2 }),
  w.place({ depth: 2, character: 2, matrix: { tx: 200, ty: 150 } }),
  w.showFrame(),
]);
const layered = w.swf({
  width: 400,
  height: 300,
  frameCount: 1,
  tags: [
    w.fileAttributes(false),
    large,
    small,
    parts,
    w.place({ depth: 1, character: 1, matrix: { a: 2, d: 2, tx: 4000, ty: 3000 } }),
    w.place({
      depth: 2,
      character: 8,
      matrix: { tx: 800, ty: 800 },
      glows: [{ color: 0xffff00, blur: 8, strength: 2 }],
    }),
    w.place({ depth: 3, character: 8, matrix: { tx: 2400, ty: 800 }, blendMode: 13 }),
    w.place({ depth: 4, character: 8, matrix: { tx: 4000, ty: 800 }, blendMode: 4 }),
    w.place({
      depth: 5,
      character: 8,
      matrix: { tx: 5600, ty: 800 },
      blendMode: 13,
      glows: [{ color: 0x00ffff, blur: 4, strength: 1 }],
    }),
    w.showFrame(),
    w.end(),
  ],
});
assert.equal(await playLosingContext(layered, 4), null, "kept filter outputs and blend layers");
// Lost midway through a frame's filter passes, and again at the restore's links.
for (const plan of ["ttdtrtt", "ttlkrtt"]) {
  assert.equal(await playLosingContextPlan(layered, plan), null, `layered ${plan}`);
}

assert.equal(await playLosingContext(swf, 4), null, "drawn again");
assert.equal(await playLosingContext(swf, 4, true), null, "with objects turned in 3D");
// Lost for frames that draw into nothing, lost twice, and resized while lost and after: every
// frame drawn with a context matches a renderer that kept its own.
for (const plan of ["tttltttrtt", "ttltrtltrtt", "ttlstrtstt", "tltttrsttltrt"]) {
  assert.equal(await playLosingContextPlan(swf, plan), null, plan);
}

// A bitmap written in part, uploaded so by the renderer that kept its context, and whole by the
// other after a loss: written before it, while lost, and in the frames after.
for (const plan of ["tetetltetrtetet", "teetleterettetltrett"]) {
  assert.equal(await playLosingContextPlan(swf, plan), null, `edited ${plan}`);
}

// Lost inside the renderer's own work, where a program that would not link threw: at the first
// frame's links as the SWF starts, flagged lost at once (k), or as a GPU process that dies, its
// statuses false and its logs empty a task before the context is flagged lost (c); at the
// restore's links, before it finishes, once and twice; midway through a frame's filter passes
// (d); while the frames after a restore link the passes ahead; and many times in a row.
for (const plan of [
  "ktrtt",
  "ctrtt",
  "ttlkrtt",
  "ttlcrtt",
  "ttlkkrtt",
  "ttdtrtt",
  "ttltrktttrtt",
  "tltrtltrtlcrtlkrtdtrtt",
]) {
  assert.equal(await playLosingContextPlan(swf, plan), null, plan);
}

// Made on a context lost already: nothing drawn or thrown till it is back, then the same.
assert.equal(await playLostAtStart(swf, 3), null, "made lost");

// A filter pass failing saying nothing on a context that is never lost: waited out as a loss
// not flagged yet, making nothing on the GPU, then thrown as the shaders' fault.
assert.equal(await playShaderFault(swf), null, "a failure that says nothing, never lost");

// Long runs use cached merged buffers after their first frame. Restoration must discard those
// buffers and rebuild them from the live geometry before reusing the batch.
const batched = w.swf({
  width: 400,
  height: 300,
  frameCount: 1,
  tags: [
    w.fileAttributes(false),
    small,
    moving,
    ...Array.from({ length: 128 }, (_, i) =>
      w.place({
        depth: i + 1,
        character: 5,
        matrix: { tx: (i % 16) * 450, ty: Math.floor(i / 16) * 450 },
      }),
    ),
    w.showFrame(),
    w.end(),
  ],
});
assert.equal(await playLosingContextPlan(batched, "tttltttrtt"), null, "merged buffers restored");
assert.equal(await playLosingContextPlan(batched, "ttlstrtstt"), null, "merged buffers resized");

// Large shapes added frame after frame, each its own, for which the geometry atlas is made larger
// again and again, its buffers copied into new ones. The renderer that lost its context has an
// atlas filled at once after the restore, the other's has grown: both draw the same, lost before
// a growth, while it goes on, and after it.
const GROWN = 12;
const growing = w.swf({
  width: 400,
  height: 300,
  frameCount: GROWN,
  tags: [
    w.fileAttributes(false),
    ...Array.from({ length: GROWN * 4 }, (_, i) =>
      w.shape({
        id: i + 1,
        bounds: [-1400, 1400, -1400, 1400],
        fills: [0x203040 + i * 0x040302],
        lines: [{ width: 30, color: 0x801020 + i * 0x0204 }],
        paths: [{ fill1: 1, line: 1, commands: ring(0, 0, 900 + i * 5, 150 + i) }],
      }),
    ),
    ...Array.from({ length: GROWN }, (_, frame) => [
      ...Array.from({ length: 4 }, (_, k) => {
        const i = frame * 4 + k;
        return w.place({
          depth: i + 1,
          character: i + 1,
          matrix: { a: 0.45, d: 0.45, tx: 600 + (i % 8) * 960, ty: 600 + Math.floor(i / 8) * 960 },
        });
      }),
      w.showFrame(),
    ]).flat(),
    w.end(),
  ],
});
for (const plan of ["tttttttttttt", "ttltrttttttt", "ttttltttrttt", "ttttttttltrtltrt"]) {
  assert.equal(await playLosingContextPlan(growing, plan), null, `growing ${plan}`);
}

console.log("context-loss: ok");
