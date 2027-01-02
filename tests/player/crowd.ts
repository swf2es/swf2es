// The crowd: figures of limbs that turn and sway a little each frame, dressed in parts that glow, are blurred
// or toned by a colour matrix, or are blended (add, overlay, multiply, screen), some within others, with
// clips of 7, 24 and 90 frames playing inside them: what makes a renderer draw thousands of small layers a
// frame, though most hold what they held the frame before and have only moved or turned. bench.ts --crowd
// plays it.
//
// A figure has about 70 filtered and blended parts, some 40 of them within no other. From one frame to the
// next about a sixth are still, two fifths have moved by fractions of a pixel, a quarter have turned or been
// scaled, and the rest hold a clip that played on, in a state it was in a loop ago.
//
// `restless` is the crowd nothing kept of a part helps: each filtered or blended part holds two specks, on
// rounds of 89 and of 97 frames, so that it holds something new on each of 8,633, and no two figures are
// dressed alike.
import * as w from "../swf-writer.ts";

/** The stage, which the figures fill in rows. */
export const CROWD_WIDTH = 1600;
export const CROWD_HEIGHT = 1000;

const TWIPS = 20;
const LIMBS = 12;
/** The clips' loops, in frames: a flicker, the limbs' step, a slow turn. */
const FLICKER = 7;
const STEP = 24;
const SLOW = 90;

const ADD = 8;
const MULTIPLY = 3;
const SCREEN = 4;
const OVERLAY = 13;

/** Toned warmer, and a little less saturated: a colour matrix's 20 numbers. */
const TONE = [1.1, 0.1, 0, 0, 6, 0.05, 0.95, 0.05, 0, 2, 0.1, 0.1, 0.8, 0, 0, 0, 0, 0, 1, 0];

type Placed = Omit<w.PlaceSpec, "depth">;

/** A colour of `seed`'s, 0xAARRGGBB. */
function tone(seed: number, alpha = 0xff): number {
  const r = 70 + ((seed * 53) % 170);
  const g = 60 + ((seed * 97) % 150);
  const b = 60 + ((seed * 31) % 180);
  return ((alpha << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

/** A closed outline of `points` curves about (0, 0), `rx` by `ry` twips, wobbling by `seed`. */
function blob(
  rx: number,
  ry: number,
  points: number,
  seed: number,
): w.ShapeSpec["paths"][0]["commands"] {
  const at = (k: number, grow = 1): [number, number] => {
    const t = (2 * Math.PI * k) / points;
    const wobble = (1 + 0.12 * Math.sin(3 * t + seed)) * grow;
    return [Math.round(rx * wobble * Math.cos(t)), Math.round(ry * wobble * Math.sin(t))];
  };
  const commands: w.ShapeSpec["paths"][0]["commands"] = [{ move: at(0) }];
  for (let k = 0; k < points; k++) {
    commands.push({ curve: [...at(k + 0.5, 1.08), ...at(k + 1)] });
  }

  return commands;
}

/** A gradient `r` twips about the middle, from `inner` to `outer`. */
function gradient(r: number, inner: number, outer: number, radial = true): w.GradientFillSpec {
  return {
    type: radial ? 0x12 : 0x10,
    matrix: { a: r / 16384, d: r / 16384 },
    stops: [
      [0, inner],
      [255, outer],
    ],
  };
}

/** A part's art: a body in a colour or a gradient, outlined, and a detail on it. */
function art(id: number, rx: number, ry: number, seed: number): Uint8Array {
  const r = Math.max(rx, ry) * 1.3;
  return w.shape({
    id,
    version: 3,
    bounds: [-r, r, -r, r],
    fills: [
      seed % 2 ? tone(seed) : gradient(r, tone(seed), tone(seed + 5), seed % 4 === 0),
      tone(seed + 9),
    ],
    lines: [{ width: 20, color: 0xff181418 }],
    paths: [
      { fill1: 1, line: 1, commands: blob(rx, ry, 9, seed) },
      { fill1: 2, commands: blob(rx * 0.4, ry * 0.4, 6, seed + 2) },
    ],
  });
}

/** Light: a spot fading out from the middle, or one of a flat colour. */
function light(id: number, r: number, color: number, flat = false): Uint8Array {
  return w.shape({
    id,
    version: 3,
    bounds: [-r * 1.2, r * 1.2, -r * 1.2, r * 1.2],
    fills: [flat ? color : gradient(r * 1.1, color, color & 0xffffff)],
    paths: [{ fill1: 1, commands: blob(r, r * 0.8, 8, r) }],
  });
}

/** A clip of `frames` frames, `parts` placed on each as `of` says, from the back. */
function clip(id: number, frames: number, parts: number, of: (k: number, f: number) => Placed) {
  const tags: Uint8Array[] = [];
  for (let f = 0; f < frames; f++) {
    for (let k = 0; k < parts; k++) {
      const { character, ...spec } = of(k, f);
      if (f === 0) {
        tags.push(w.place({ depth: k + 1, character, ...spec }));
      } else {
        // Its place alone: filters, blend modes and colours stay as they were first given.
        tags.push(w.place({ depth: k + 1, move: true, matrix: spec.matrix }));
      }
    }

    tags.push(w.showFrame());
  }

  return w.sprite(id, frames, [...tags, w.end()]);
}

/** Turned by `angle` radians and scaled, at (x, y) in pixels. */
function turned(angle: number, scale: number, x: number, y: number): w.PlaceSpec["matrix"] {
  const cos = Math.cos(angle) * scale;
  const sin = Math.sin(angle) * scale;
  return { a: cos, b: sin, c: -sin, d: cos, tx: Math.round(x * TWIPS), ty: Math.round(y * TWIPS) };
}

/** A speck that wanders about, back where it was after `frames` frames. */
function wanderer(id: number, speck: number, frames: number): Uint8Array {
  return clip(id, frames, 1, (_, f) => {
    const t = (2 * Math.PI * f) / frames;
    return { character: speck, matrix: turned(t, 0.5, 5 * Math.cos(t), 4 * Math.sin(2 * t)) };
  });
}

/**
 * An outfit's characters from `next` on, its figure's the last, its filtered and blended parts with
 * `restless` in them too; the next free id.
 */
function outfit(tags: Uint8Array[], next: number, seed: number, restless: number[]): number {
  /** A part that is filtered or blended where it is placed: a clip of one frame. */
  const part = (id: number, parts: number, of: (k: number) => Placed) =>
    clip(id, 1, parts + restless.length, (k) =>
      k < parts ? of(k) : { character: restless[k - parts] },
    );
  const limbs: number[] = [];
  for (let k = 0; k < LIMBS; k++) {
    const s = seed * 17 + k * 7;
    const rx = 130 + ((s * 13) % 160);
    const ry = 180 + ((s * 29) % 260);
    const id = next;
    next += 16;
    const [body, trim, spot, flat, base] = [id, id + 1, id + 2, id + 3, id + 4];
    const [inner, gem, sheen, flicker, ember, slow, halo, limb] = Array.from(
      { length: 8 },
      (_, i) => id + 5 + i,
    );
    tags.push(
      art(body, rx, ry, s),
      art(trim, rx * 0.45, ry * 0.3, s + 3),
      light(spot, 150, tone(s + 11, 0xd0)),
      light(flat, 110, tone(s + 4, 0x90), true),
      // The limb's own art: a body and trims in a clip of one frame.
      part(base, 10, (p) => ({
        character: p ? trim : body,
        matrix: p ? turned(p, 0.6 + p * 0.06, (p % 3) * 5 - 5, p * 3 - 15) : undefined,
      })),
      // A lit stone, which never changes: art with light added and a soft edge within.
      clip(inner, 1, 3, (p) =>
        p === 2 && k % 2 && !restless.length
          ? { character: trim, matrix: turned(1, 0.5, 2, 2), blurs: [3] }
          : { character: p === 1 ? spot : trim, blendMode: p === 1 && !restless.length ? ADD : 1 },
      ),
      part(gem, 2, (p) => ({
        character: p ? inner : trim,
        matrix: turned(p * 0.7, 0.7, p * 3 - 3, p * 2),
      })),
      // What an overlay shades with: two flat patches, one half over the other.
      part(sheen, 2, (p) => ({ character: flat, matrix: turned(p, 1.3, p * 5, p * 6 - 3) })),
      // A light that flickers, in a state of its own on each of 7 frames.
      clip(flicker, FLICKER, 2, (p, f) => ({
        character: spot,
        matrix: turned(
          (2 * Math.PI * f) / FLICKER + p,
          0.5 + 0.06 * ((f * 3) % FLICKER),
          p * 4,
          -p * 3,
        ),
      })),
      part(ember, 2, (p) => ({ character: p ? flicker : flat, blendMode: p ? ADD : 1 })),
      // A light turning slowly in one that stands.
      clip(slow, SLOW, 2, (p, f) => ({
        character: p ? spot : flat,
        matrix: turned(p ? (2 * Math.PI * f) / SLOW : 0, 1, p * 4, 0),
      })),
      part(halo, 1, () => ({ character: spot, matrix: turned(0, 1.5, 0, 0) })),
      clip(limb, 1, 8, (p) => {
        const at = (x: number, y: number, turn = 0, scale = 1) =>
          turned(turn, scale, x + (k % 3) - 1, y + (k % 4) * 2 - 3);
        const glows = [{ color: tone(s + p) & 0xffffff, blur: 5 + (p % 3) * 2, strength: 1.5 }];
        switch (p) {
          case 0:
            return k % 4 === 1
              ? { character: base, colorMatrices: [TONE] }
              : {
                  character: base,
                  colorTransform: {
                    mult: [0.6 + (seed % 5) * 0.1, 0.9, 0.7 + (seed % 3) * 0.1, 1],
                  },
                };
          case 1:
            return { character: gem, matrix: at(-4, -8, 0.3, 0.9), glows };
          case 2:
            return {
              character: halo,
              matrix: at(3, 4, 0.5),
              blendMode: ADD,
              blurs: k % 3 ? [4] : [],
            };
          case 3:
            return k % 3 === 2
              ? {
                  character: k % 2 || restless.length ? sheen : trim,
                  matrix: at(0, 2),
                  blendMode: MULTIPLY,
                }
              : { character: sheen, matrix: at(2, -2, 0.2), blendMode: OVERLAY };
          case 4:
            return k % 2
              ? { character: ember, matrix: at(4, -12), glows }
              : { character: flat, matrix: at(5, 7) };
          case 5:
            return { character: trim, matrix: at(-2, 12, 0.8) };
          case 6:
            return k === 5
              ? { character: restless.length ? halo : slow, matrix: at(0, 0), blendMode: SCREEN }
              : { character: trim, matrix: at(4, 0, 1.2, 0.8) };
          default:
            return { character: trim, matrix: at(-5, 5, 2, 0.7) };
        }
      }),
    );
    limbs.push(limb);
  }

  // The figure: a sixth of its limbs stand, some sway by fractions of a pixel, the others turn.
  const figure = next++;
  const phase = (seed * 5) % STEP;
  tags.push(
    clip(figure, STEP, LIMBS, (k, f) => {
      const t = (2 * Math.PI * (f + phase)) / STEP;
      const x = 24 * Math.cos(k * 2.1);
      const y = (k - LIMBS / 2) * 10;
      const swing = k % 3 === 0 ? 0.3 * Math.sin(t + k) : 0;
      const sway = k % 6 === 5 ? 0 : 2.2 * Math.sin(t + k * 0.6);
      return { character: limbs[k], matrix: turned(swing + k * 0.4, 1, x + sway, y + sway * 0.6) };
    }),
  );
  return next;
}

/**
 * `count` figures in rows over the stage, two of each outfit, each other one of them mirrored; or,
 * `restless`, an outfit each and no part twice the same.
 */
export function crowdSwf(count: number, restless = false): Uint8Array {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0x8898a8)];
  const outfits = restless ? count : Math.ceil(count / 2);
  const figures: number[] = [];
  let next = 1;
  const specks: number[] = [];
  if (restless) {
    tags.push(light(1, 90, 0xd0fff0c0), wanderer(2, 1, 89), wanderer(3, 1, 97));
    specks.push(2, 3);
    next = 4;
  }

  for (let i = 0; i < outfits; i++) {
    next = outfit(tags, next, i, specks);
    figures.push(next - 1);
  }

  const across = Math.max(1, Math.ceil(Math.sqrt((count * CROWD_WIDTH * 1.6) / CROWD_HEIGHT)));
  const down = Math.ceil(count / across);
  for (let i = 0; i < count; i++) {
    const x = ((i % across) + 0.5) * (CROWD_WIDTH / across) + 0.3;
    const y = (Math.floor(i / across) + 0.5) * (CROWD_HEIGHT / down) + 0.4;
    const scale = 0.9;
    tags.push(
      w.place({
        depth: i + 1,
        character: figures[i % outfits],
        matrix: {
          a: i % 3 === 2 ? -scale : scale,
          d: scale,
          tx: Math.round(x * TWIPS),
          ty: Math.round(y * TWIPS),
        },
      }),
    );
  }

  tags.push(w.showFrame(), w.end());
  return w.swf({
    width: CROWD_WIDTH,
    height: CROWD_HEIGHT,
    frameRate: 24,
    frameCount: 1,
    tags,
  });
}
