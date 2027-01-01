// Pictures kept of parts that stand (RenderViewOptions' keepPictures): what stands still is drawn
// from them as it is without, and figures that sway and turn nearly so, with fewer draws; what they
// hold stays under the pages they were given.
//
//   node tests/player/pictures.ts
import assert from "node:assert/strict";
import * as w from "../swf-writer.ts";
import { benchPlayer, runPlayer } from "./chrome.ts";
import { crowdSwf } from "./crowd.ts";
import { compareImages, decodePng, type Image } from "./image.ts";

const TWIPS = 20;
const SIZE = 60;
const ACROSS = 7;

/** A cross of two bars, one over the other, about (0, 0). */
function cross(id: number, a: number, b: number): Uint8Array {
  const bar = (x: number, y: number): w.ShapeSpec["paths"][0]["commands"] => [
    { move: [-x, -y] },
    { line: [x, -y] },
    { line: [x, y] },
    { line: [-x, y] },
    { line: [-x, -y] },
  ];
  return w.shape({
    id,
    version: 3,
    bounds: [-400, 400, -400, 400],
    fills: [a, b],
    paths: [
      { fill1: 1, commands: bar(380, 140) },
      { fill1: 2, commands: bar(120, 390) },
    ],
  });
}

/** Parts in every way they are drawn, on a striped ground, standing still between pixels. */
function still(): Uint8Array {
  const parts: Omit<w.PlaceSpec, "depth">[] = [
    { character: 2, glows: [{ color: 0xffcc00, blur: 6, strength: 2 }] },
    { character: 2, blurs: [5], blendMode: 8 },
    { character: 2, shadows: [{ blur: 4, distance: 5, angle: 45 }] },
    // Normal in a layer (2), then multiply, screen, lighten and so on to hard light.
    ...Array.from({ length: 13 }, (_, i) => ({ character: 3, blendMode: i + 2 })),
    // Coloured whole, which is the same where nothing in it blends past white.
    { character: 2, blendMode: 8, colorTransform: { mult: [0.5, 1, 0.5, 1] } },
  ];
  const tags = [
    w.fileAttributes(false),
    w.backgroundColor(0x405060),
    cross(1, 0xffb08040, 0xff3070a0),
    cross(2, 0xffd04020, 0x8030c050),
    // A clip that blends within: its picture holds what it makes.
    w.sprite(3, 1, [
      w.place({ depth: 1, character: 2 }),
      w.place({
        depth: 2,
        character: 1,
        matrix: { a: 0.5, d: 0.5, tx: 90, ty: 50 },
        blendMode: 8,
      }),
      w.showFrame(),
      w.end(),
    ]),
  ];
  for (let i = 0; i < parts.length; i++) {
    const x = ((i % ACROSS) + 0.5) * SIZE;
    const y = (Math.floor(i / ACROSS) + 0.5) * SIZE;
    const matrix = {
      a: 0.9,
      b: 0.2,
      c: -0.3,
      d: 0.8,
      tx: x * TWIPS + 7,
      ty: y * TWIPS + 13,
    };
    tags.push(
      w.place({ depth: i * 2 + 1, character: 1, matrix: { ...matrix, b: 0, c: 0 } }),
      w.place({ depth: i * 2 + 2, matrix, ...parts[i] }),
    );
  }

  return w.swf({
    width: ACROSS * SIZE,
    height: Math.ceil(parts.length / ACROSS) * SIZE,
    frameRate: 24,
    frameCount: 1,
    tags: [...tags, w.showFrame(), w.end()],
  });
}

/** A clip of four fills that cover each other, moving and turning over 30 frames, as `alpha` fades it. */
function moving(alpha: number): Uint8Array {
  const tags = [
    w.fileAttributes(false),
    w.backgroundColor(0x405060),
    cross(1, 0xffb08040, 0xff3070a0),
    cross(2, 0xffd04020, 0x8030c050),
    w.sprite(3, 1, [
      ...[0, 1, 2, 3].map((k) =>
        w.place({
          depth: k + 1,
          character: 1 + (k % 2),
          matrix: { a: 0.6, d: 0.6, tx: k * 90 - 130, ty: (k % 2) * 160 - 80 },
        }),
      ),
      w.showFrame(),
      w.end(),
    ]),
  ];
  for (let f = 0; f < 30; f++) {
    const [b, c] = [Math.sin(f / 10), -Math.sin(f / 10)];
    const matrix = { a: Math.cos(f / 10), b, c, d: Math.cos(f / 10), tx: 600 + f * 13, ty: 700 };
    const first = { character: 3, colorTransform: { mult: [1, 0.8, 1, alpha] } };
    tags.push(w.place({ depth: 1, matrix, ...(f ? { move: true } : first) }), w.showFrame());
  }

  return w.swf({ width: 80, height: 70, frameRate: 24, frameCount: 30, tags: [...tags, w.end()] });
}

/** `swf`'s frame `frame`, the frames before drawn too, whether anything changed in them or not. */
async function shown(
  swf: Uint8Array,
  frame: number,
  pictures: boolean,
  antialias = false,
): Promise<Image> {
  const capture = Array.from({ length: frame }, (_, i) => i + 1);
  const job = { swf, frames: frame, capture, draw: true, antialias };
  const [result] = await runPlayer([job], { pictures: pictures && "all" });
  assert.equal(result.error, null);
  return decodePng(result.images.get(frame) as Uint8Array);
}

const parts = still();
const { counts, error } = await benchPlayer(parts, 40, { pictures: "all" });
assert.equal(error, null);
// All 17 but the one blended ALPHA, which clears its box, as a picture's is another.
assert.equal(counts.picturesShown, 16, "each part from its picture");
const same = compareImages(await shown(parts, 40, true), await shown(parts, 40, false), 2);
assert.equal(same.outliers, 0, `still parts differ by up to ${same.maxDifference}`);

// One neither filtered nor blended, once it moves, on a multisampled stage: from its picture, but
// for one faded, as Flash fades each of its fills by itself.
for (const alpha of [1, 0.5]) {
  const swf = moving(alpha);
  const plain = await benchPlayer(swf, 28, { pictures: "all", antialias: true });
  assert.equal(plain.error, null);
  assert.equal(plain.counts.picturesShown, alpha === 1 ? 1 : 0, `one of alpha ${alpha}`);
  const near = compareImages(
    await shown(swf, 28, true, true),
    await shown(swf, 28, false, true),
    48,
  );
  assert.equal(near.outliers, 0, `alpha ${alpha}: differs by up to ${near.maxDifference}`);
  if (alpha < 1) {
    assert.equal(near.maxDifference, 0);
  }
}

// Figures that move, turn and flicker.
const crowd = crowdSwf(4);
const on = await benchPlayer(crowd, 60, { pictures: "all", clock: true, metered: true });
const off = await benchPlayer(crowd, 60, { clock: true, metered: true });
assert.equal(on.error ?? off.error, null);
const binds = [on, off].map((r) => r.meters[r.meters.length - 1].bindFramebuffer);
assert.ok(on.counts.picturesShown > 100, `${on.counts.picturesShown} pictures shown`);
assert.ok(on.counts.pictureMB <= 128, `${on.counts.pictureMB} MB of pictures`);
assert.ok(binds[0] < binds[1] * 0.7, `${binds[0]} framebuffers bound, ${binds[1]} without`);

const a = await shown(crowd, 60, true);
const b = await shown(crowd, 60, false);
const near = compareImages(a, b, 48);
const share = near.outliers / a.data.length;
assert.ok(share < 0.001, `${(share * 100).toFixed(3)}% of the figures' channels differ by over 48`);
console.log(
  `pictures: still parts the same; figures ${(share * 100).toFixed(3)}% apart, ` +
    `${binds[1]} framebuffers bound a frame made ${binds[0]}`,
);
