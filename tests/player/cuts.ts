// A long animation with hard scene cuts: every scene is art of its own, all
// of it shown for the first time on the scene's first frame, as a cartoon's
// is. That frame so reads, fills and strokes every one of its shapes, adds
// them to the atlas, and draws a font and a bitmap not seen before.
// bench.ts --cuts plays it, and work-counts.ts counts what the cuts take.
//
// The shapes are as those of such an animation, most of a few dozen edges,
// some of hundreds in many contours, and a backdrop of thousands a scene,
// two edges straight for each that is curved, two shapes in five outlined.
// They are placed under figures two and three clips deep, which turn and
// slide as they play, and each figure's mouth is a shape a few frames, so
// that a few new ones are due between the cuts too.
import { zlibCompress } from "../../packages/format/dist/index.js";
import * as w from "../swf-writer.ts";
import { FIRST_SHOWN_PARTS } from "./first-shown.ts";

export const CUTS_WIDTH = 800;
export const CUTS_HEIGHT = 600;
export const CUTS_RATE = 24;

const TWIPS = 20;
/** The shapes a figure shows at once: 4 of its body, 2 of each arm, 2 of its head, the mouth among them. */
const FIGURE_SHAPES = 10;
/** The loop a figure's arms turn in, and how many frames each of its mouths stays. */
const TURN = 12;
const MOUTHS = 4;
/** The characters of each scene's line of text, in a font of its own. */
const LETTERS = "ABCDEFGH";

export interface Cuts {
  swf: Uint8Array;
  /** The frames the scenes begin on, 1 the first. */
  at: number[];
}

/** Numbers from 0 up to 1, the same for the same seed on any machine. */
function numbers(seed: number): () => number {
  let state = Math.imul(seed + 1, 0x9e3779b1) >>> 0;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) / 2 ** 32;
  };
}

/** A closed contour of `edges` edges about (x, y), `rx` by `ry` twips, every third of them curved. */
function contour(
  x: number,
  y: number,
  rx: number,
  ry: number,
  edges: number,
  next: () => number,
): w.PathCommand[] {
  const turn = next() * Math.PI * 2;
  const rough = Array.from({ length: edges }, () => 0.8 + 0.4 * next());
  const at = (k: number, out: number): [number, number] => {
    const t = turn + (2 * Math.PI * k) / edges;
    return [Math.round(x + rx * out * Math.cos(t)), Math.round(y + ry * out * Math.sin(t))];
  };
  const commands: w.PathCommand[] = [{ move: at(0, rough[0]) }];
  for (let k = 0; k < edges; k++) {
    const to = at(k + 1, rough[(k + 1) % edges]);
    commands.push(k % 3 === 0 ? { curve: [...at(k + 0.5, 1.15), ...to] } : { line: to });
  }

  return commands;
}

const colorOf = (next: () => number) => (0xff000000 | Math.floor(next() * 0x1000000)) >>> 0;

/** A part of a figure: an outline of `edges` edges, outlined or not, with `spots` in a second colour on it. */
function part(
  id: number,
  rx: number,
  ry: number,
  edges: number,
  spots: number,
  outlined: boolean,
  next: () => number,
): Uint8Array {
  const line = outlined ? 1 : 0;
  const paths: w.ShapeSpec["paths"] = [
    { fill1: 1, line, commands: contour(0, 0, rx, ry, edges, next) },
  ];
  for (let k = 0; k < spots; k++) {
    const [x, y] = [(next() - 0.5) * rx, (next() - 0.5) * ry];
    const size = Math.max(20, (Math.min(rx, ry) / 6) * (0.5 + next()));
    paths.push({
      fill1: 2,
      fill0: 1,
      line: 0,
      commands: contour(x, y, size, size, 6 + Math.floor(next() * 8), next),
    });
  }

  return w.shape({
    id,
    version: 3,
    bounds: [-1.4 * rx, 1.4 * rx, -1.4 * ry, 1.4 * ry].map(Math.round) as w.ShapeSpec["bounds"],
    fills: [colorOf(next), colorOf(next)],
    lines: outlined ? [{ width: 20 + Math.floor(next() * 40), color: 0xff101018 }] : [],
    paths,
  });
}

/** Creases and hair: open lines alone, `lines` of them of a few curves each. */
function creases(id: number, r: number, lines: number, next: () => number): Uint8Array {
  const paths: w.ShapeSpec["paths"] = [];
  for (let k = 0; k < lines; k++) {
    let [x, y] = [(next() - 0.5) * r, (next() - 0.5) * r].map(Math.round);
    const commands: w.PathCommand[] = [{ move: [x, y] }];
    for (let e = 0; e < 5; e++) {
      const [cx, cy] = [x + (next() - 0.3) * r * 0.3, y + (next() - 0.5) * r * 0.3];
      [x, y] = [cx + (next() - 0.3) * r * 0.3, cy + (next() - 0.5) * r * 0.3].map(Math.round);
      commands.push({ curve: [Math.round(cx), Math.round(cy), x, y] });
    }

    paths.push({ fill1: 0, line: 1, commands });
  }

  return w.shape({
    id,
    version: 3,
    bounds: [-2 * r, 2 * r, -2 * r, 2 * r].map(Math.round) as w.ShapeSpec["bounds"],
    fills: [],
    lines: [{ width: 15, color: 0xff101018 }],
    paths,
  });
}

/** A scene's backdrop: a sky, hills, and leaves and stones in some hundreds of contours. */
function backdrop(id: number, next: () => number): Uint8Array {
  const [width, height] = [CUTS_WIDTH * TWIPS, CUTS_HEIGHT * TWIPS];
  const paths: w.ShapeSpec["paths"] = [
    {
      fill1: 1,
      commands: [
        { move: [0, 0] },
        { line: [width, 0] },
        { line: [width, height] },
        { line: [0, height] },
        { line: [0, 0] },
      ],
    },
  ];
  for (let k = 0; k < 6; k++) {
    const [x, y] = [next() * width, height * (0.6 + 0.1 * k)];
    paths.push({
      fill1: 2 + k,
      line: k % 2,
      commands: contour(x, y, width * (0.2 + 0.2 * next()), height * 0.15, 60, next),
    });
  }

  for (let k = 0; k < 220; k++) {
    const [x, y] = [next() * width, height * (0.5 + 0.5 * next())];
    const size = 60 + next() * 160;
    paths.push({ fill1: 2 + (k % 6), commands: contour(x, y, size, size, 10, next) });
  }

  return w.shape({
    id,
    version: 3,
    bounds: [-width, 2 * width, -height, 2 * height],
    fills: [
      {
        type: 0x10,
        matrix: { a: width / 32768, d: height / 32768, tx: width / 2, ty: height / 2 },
        stops: [
          [0, colorOf(next)],
          [255, colorOf(next)],
        ],
      },
      ...Array.from({ length: 6 }, () => colorOf(next)),
    ],
    lines: [{ width: 20, color: 0xff203020 }],
    paths,
  });
}

/** A lossless bitmap of 64 by 64 in bands of the scene's own, and the square it fills. */
function picture(bitmap: number, id: number, next: () => number): Uint8Array[] {
  const SIDE = 64;
  const raw = new Uint8Array(SIDE * SIDE * 4);
  const [r, g, b] = [next() * 256, next() * 256, next() * 256];
  for (let p = 0; p < SIDE * SIDE; p++) {
    const band = ((p % SIDE) >> 3) + ((p / SIDE) >> 3);
    raw.set([255, (r + band * 23) & 0xff, (g + band * 41) & 0xff, (b + band * 7) & 0xff], p * 4);
  }

  const side = SIDE * 2 * TWIPS;
  return [
    w.tag(
      36,
      Uint8Array.from([bitmap & 0xff, bitmap >> 8, 5, SIDE, 0, SIDE, 0, ...zlibCompress(raw)]),
      true,
    ),
    w.shape({
      id,
      version: 3,
      bounds: [0, side, 0, side],
      fills: [{ bitmap, type: 0x41, matrix: { a: 2 * TWIPS, d: 2 * TWIPS } }],
      paths: [
        {
          fill1: 1,
          commands: [
            { move: [0, 0] },
            { line: [side, 0] },
            { line: [side, side] },
            { line: [0, side] },
            { line: [0, 0] },
          ],
        },
      ],
    }),
  ];
}

/** A line of text in a font of its own, its glyphs of 24 points. */
function words(font: number, id: number, next: () => number): Uint8Array[] {
  const glyphs = [...LETTERS].map((char) => ({
    char,
    advance: 700,
    boxes: [],
    contours: [
      Array.from({ length: 24 }, (_, k): [number, number] => {
        const t = (2 * Math.PI * k) / 24;
        const out = 200 + 130 * next();
        return [Math.round(330 + out * Math.cos(t)), Math.round(-400 + out * Math.sin(t))];
      }),
    ],
  }));
  const size = 40 * TWIPS;
  return [
    w.font3({ id: font, name: `Scene${font}`, ascent: 900, descent: 200, glyphs }),
    w.staticText({
      id,
      bounds: [0, LETTERS.length * size, -size, size],
      records: [
        {
          font,
          height: size,
          color: 0x181010,
          x: 0,
          y: 0,
          glyphs: glyphs.map((_, k) => [k, Math.round((size * 700) / 1024)]),
        },
      ],
    }),
  ];
}

const turned = (angle: number, tx: number, ty: number, scale = 1) => ({
  a: scale * Math.cos(angle),
  b: scale * Math.sin(angle),
  c: -scale * Math.sin(angle),
  d: scale * Math.cos(angle),
  tx: Math.round(tx),
  ty: Math.round(ty),
});

/** A figure's clips and shapes, from character `id`; its own clip is the last. */
function figure(id: number, next: () => number): { tags: Uint8Array[]; last: number } {
  const tags: Uint8Array[] = [];
  let free = id;
  const shape = (rx: number, ry: number, edges: number, spots: number, outlined: boolean) => {
    tags.push(part(free, rx, ry, edges, spots, outlined, next));
    return free++;
  };
  const clip = (frames: number, contents: Uint8Array[]) => {
    tags.push(w.sprite(free, frames, [...contents, w.end()]));
    return free++;
  };
  const many = next();
  // One in ten of much detail, as a face close by.
  const detail = many < 0.1 ? 40 : many < 0.4 ? 6 : 1;
  const torso = [
    shape(900, 1300, 48 + Math.floor(next() * 40), detail, true),
    shape(500, 700, 24 + Math.floor(next() * 30), 3, false),
    shape(300, 200, 12 + Math.floor(next() * 20), 0, false),
  ];
  tags.push(creases(free, 1200, 8, next));
  torso.push(free++);

  const arms = [0, 1].map(() => {
    const upper = shape(220, 600, 30 + Math.floor(next() * 16), 0, true);
    const hand = shape(200, 200, 36 + Math.floor(next() * 30), 2, true);
    return clip(1, [
      w.place({ depth: 1, character: upper, matrix: { tx: 0, ty: 500 } }),
      w.place({ depth: 2, character: hand, matrix: { tx: 0, ty: 1100 } }),
      w.showFrame(),
    ]);
  });
  const face = shape(560, 620, 40 + Math.floor(next() * 40), detail * 2, true);
  const mouths: Uint8Array[] = [];
  for (let k = 0; k < MOUTHS; k++) {
    const mouth = shape(200, 90, 14 + Math.floor(next() * 12), 1, false);
    mouths.push(
      ...(k > 0 ? [w.remove(1)] : []),
      w.place({ depth: 1, character: mouth }),
      ...Array.from({ length: 5 }, () => w.showFrame()),
    );
  }

  const mouth = clip(MOUTHS * 5, mouths);
  const head = clip(1, [
    w.place({ depth: 1, character: face }),
    w.place({ depth: 2, character: mouth, matrix: { tx: 0, ty: 250 } }),
    w.showFrame(),
  ]);

  const frames: Uint8Array[] = [];
  for (let f = 0; f < TURN; f++) {
    const swing = Math.sin((2 * Math.PI * f) / TURN);
    if (f === 0) {
      frames.push(...torso.map((character, k) => w.place({ depth: 2 + k, character })));
    }

    const limb = (depth: number, character: number, matrix: w.PlaceSpec["matrix"]) =>
      w.place(f === 0 ? { depth, character, matrix } : { depth, move: true, matrix });
    frames.push(
      limb(1, arms[0], turned(0.5 + 0.4 * swing, -800, -700)),
      limb(8, arms[1], turned(-0.5 - 0.3 * swing, 800, -700)),
      limb(9, head, turned(0.08 * swing, 0, -1800)),
      w.showFrame(),
    );
  }

  return { tags, last: clip(TURN, frames) };
}

/** `scenes` scenes of `frames` frames each, `shapes` shapes new to each shown on its first. */
export function cutsSwf(scenes: number, shapes: number, frames: number): Cuts {
  const tags: Uint8Array[] = [w.fileAttributes(true), w.backgroundColor(0xffffff)];
  const at: number[] = [];
  const figures = Math.max(1, Math.round((shapes - 2) / FIGURE_SHAPES));
  const across = Math.ceil(Math.sqrt((figures * CUTS_WIDTH) / CUTS_HEIGHT));
  const down = Math.ceil(figures / across);
  const cell = [(CUTS_WIDTH * TWIPS) / across, (CUTS_HEIGHT * TWIPS) / down];
  let id = 1;
  for (let s = 0; s < scenes; s++) {
    const next = numbers(s);
    // Defined where they are first shown, as authoring tools write them.
    const shown: number[] = [];
    tags.push(backdrop(id, next));
    shown.push(id++);
    tags.push(...picture(id, id + 1, next));
    shown.push(id + 1);
    id += 2;
    tags.push(...words(id, id + 1, next));
    shown.push(id + 1);
    id += 2;
    for (let k = 0; k < figures; k++) {
      const made = figure(id, next);
      tags.push(...made.tags);
      shown.push(made.last);
      id = made.last + 1;
    }

    if (s > 0) {
      // The depths are the scene's before, which all of it leaves at once.
      tags.push(...shown.map((_, k) => w.remove(k + 1)));
    }

    at.push(s * frames + 1);
    const placed = shown.map((_, k) => {
      const f = k - 3;
      if (f < 0) {
        return {
          scale: 1,
          x: k === 0 ? 0 : 1000,
          y: k === 0 ? 0 : 1400 * k,
          moves: false,
          grows: 0,
        };
      }

      return {
        scale: (cell[1] / 4600) * (0.7 + 0.5 * next()),
        x: cell[0] * ((f % across) + 0.5),
        y: cell[1] * (Math.floor(f / across) + 0.6),
        moves: f % 3 === 0,
        grows: f % 4 === 1 ? 0.01 : 0,
      };
    });
    for (let f = 0; f < frames; f++) {
      for (const [k, character] of shown.entries()) {
        const { scale, x, y, moves, grows } = placed[k];
        const matrix = turned(0, x + (moves ? f * 30 : 0), y, scale * (1 + grows * f));
        if (f === 0) {
          tags.push(w.place({ depth: k + 1, character, matrix }));
        } else if (moves || grows) {
          tags.push(w.place({ depth: k + 1, move: true, matrix }));
        }
      }

      tags.push(w.showFrame());
    }
  }

  tags.push(w.end());
  return {
    swf: w.swf({
      width: CUTS_WIDTH,
      height: CUTS_HEIGHT,
      frameRate: CUTS_RATE,
      frameCount: scenes * frames,
      tags,
    }),
    at,
  };
}

/** A step of a play (page.ts, PlayedStep), as far as the report reads it. */
interface Step {
  frames: number;
  played: number;
  advance: number;
  draw: number;
  gl: number;
  work: Record<string, number>;
  split?: Record<string, number>;
}

interface Group {
  steps: number;
  median: number;
  p90: number;
  p99: number;
  max: number;
  /** The means of each part of a step's time, and of what was made in it, with --split. */
  parts: Record<string, number>;
}

/**
 * The steps of a play that show a cut, one of the frames `at`, those of the
 * two frames after it, which merge what it added (webgl/batches.ts), and all
 * others that played or drew: the page's ms in each. What a cut no longer
 * costs must not turn up in the rest. The step that showed the first frame
 * is in none, as starting costs it more than its shapes.
 */
export function cutReport(
  steps: Step[],
  at: number[],
): { cuts: Group; after: Group; others: Group; worst: string[] } {
  const cuts: Step[] = [];
  const after: Step[] = [];
  const others: Step[] = [];
  const begun = steps.findIndex((s) => s.draw > 0);
  for (const [k, step] of steps.entries()) {
    if (k <= begun || (step.frames === 0 && step.draw === 0)) {
      continue;
    }

    const to = shownAfter(step);
    const from = to - step.frames;
    const within = (late: number) => at.some((cut) => cut + late > from && cut <= to);
    (within(0) ? cuts : within(2) ? after : others).push(step);
  }

  const shown = [...cuts, ...after, ...others].sort((a, b) => took(b) - took(a)).slice(0, 12);
  return {
    cuts: groupOf(cuts),
    after: groupOf(after),
    others: groupOf(others),
    worst: shown.map(
      (step) => `${shownAfter(step)}${cuts.includes(step) ? "*" : ""} ${took(step).toFixed(1)}`,
    ),
  };
}

/** The frame shown after `step`: the player starts on the first, and then plays as many more. */
const shownAfter = (step: Step) => step.played + step.frames + 1;

const took = (step: Step) => step.advance + step.draw + step.gl;

function groupOf(steps: Step[]): Group {
  const ms = steps.map(took).sort((a, b) => a - b);
  const quantile = (q: number) => ms[Math.min(ms.length - 1, Math.floor(ms.length * q))] ?? 0;
  const parts: Record<string, number> = {};
  for (const { split } of steps) {
    for (const [name, value] of Object.entries(split ?? {})) {
      parts[name] = (parts[name] ?? 0) + value / steps.length;
    }
  }

  return {
    steps: steps.length,
    median: quantile(0.5),
    p90: quantile(0.9),
    p99: quantile(0.99),
    max: ms[ms.length - 1] ?? 0,
    parts,
  };
}

/** The report's lines, the parts of the groups side by side where they were timed. */
export function formatCuts({ worst, ...groups }: ReturnType<typeof cutReport>): string[] {
  const ms = (v: number) => v.toFixed(2).padStart(7);
  const named = Object.entries(groups);
  const lines = named.map(
    ([name, g]) =>
      `  ${name.padEnd(7)} ${String(g.steps).padStart(5)} steps: median ${ms(g.median)}  p90 ${ms(g.p90)}  p99 ${ms(g.p99)}  worst ${ms(g.max)} ms`,
  );
  lines.push(`  worst   by frame, a cut's with a star: ${worst.join(", ")}`);
  if (Object.keys(groups.cuts.parts).length === 0) {
    return lines;
  }

  lines.push("  the means of a step's parts at the cuts, after them and elsewhere, in ms:");
  for (const [part, what] of Object.entries(FIRST_SHOWN_PARTS)) {
    const means = named.map(([, g]) => ms(g.parts[part] ?? 0)).join(" ");
    lines.push(`    ${part.padEnd(11)}${means}  ${what}`);
  }

  for (const [name, { parts }] of named) {
    const made = Object.entries(parts).filter(([part]) => !(part in FIRST_SHOWN_PARTS));
    lines.push(`  made    ${name}: ${made.map(([n, v]) => `${n} ${v.toFixed(1)}`).join(", ")}`);
  }

  return lines;
}
