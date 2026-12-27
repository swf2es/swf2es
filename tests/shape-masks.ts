// Shapes of a SWF drawn, and masking a panel in each way there is: a
// timeline's mask layer by itself and in a sprite, and a script's mask, as
// it is and turned (the shape-masks cases). A mask's edges are summed, so
// most of the shapes cover otherwise than they draw.
import { flashAssembler, script } from "./avm1-script.ts";
import type { PathCommand } from "./swf-writer.ts";
import * as w from "./swf-writer.ts";

const [CELL_WIDTH, CELL_HEIGHT] = [44, 34];
const ROWS = ["drawn", "layer", "layered", "masked", "turned"];

type Side = { fill0?: number; fill1: number; line?: number; commands: PathCommand[] };

/** A path through `points`, x y each, in pixels. */
function path(...points: [number, number][]): PathCommand[] {
  return points.map(([x, y], i) =>
    i === 0 ? { move: [x * 20, y * 20] } : { line: [x * 20, y * 20] },
  );
}

/** A rectangle's path, clockwise on the screen or `back`, the other way. */
function box(x: number, y: number, width: number, height: number, back = false): PathCommand[] {
  const [r, b] = [x + width, y + height];
  return back
    ? path([x, y], [x, b], [r, b], [r, y], [x, y])
    : path([x, y], [r, y], [r, b], [x, b], [x, y]);
}

const outer = box(3, 3, 20, 20);
const inner = box(8, 8, 10, 10);

/** The shapes' names and paths, of fills 1 and 2 and line 1; `morph` makes a morph of one. */
const MASKS: { name: string; paths: Side[]; morph?: boolean }[] = [
  {
    // Two contours drawn one way: a hole, but not in a mask.
    name: "nested",
    paths: [
      { fill1: 1, commands: outer },
      { fill1: 1, commands: inner },
    ],
  },
  // Its fill on both sides, which draws nothing, covers in a mask, and is hit in none.
  { name: "both", paths: [{ fill0: 1, fill1: 1, commands: outer }] },
  {
    // Drawn the other way, the inner one leaves a hole in both.
    name: "back",
    paths: [
      { fill1: 1, commands: outer },
      { fill1: 1, commands: box(8, 8, 10, 10, true) },
    ],
  },
  {
    // As nested, the inner one's fill on its outside: the side makes no difference.
    name: "hole",
    paths: [
      { fill1: 1, commands: outer },
      { fill0: 1, fill1: 0, commands: inner },
    ],
  },
  {
    // Two fills drawn opposite ways cancel where they overlap.
    name: "two",
    paths: [
      { fill1: 1, commands: box(3, 3, 12, 20) },
      { fill1: 2, commands: box(9, 8, 14, 10, true) },
    ],
  },
  {
    // Two that share a side, drawn once, sum to 0 in the second and on past it to the right.
    name: "sides",
    paths: [
      { fill1: 1, commands: path([13, 23], [3, 23], [3, 3], [13, 3]) },
      { fill0: 2, fill1: 1, commands: path([13, 3], [13, 23]) },
      { fill1: 2, commands: path([13, 3], [23, 3], [23, 23], [13, 23]) },
    ],
  },
  // A line covers nothing, but is hit in a timeline's sprite.
  { name: "lined", paths: [{ fill1: 1, line: 1, commands: outer }] },
  {
    name: "morph",
    paths: [
      { fill0: 1, fill1: 0, commands: outer },
      { fill0: 1, fill1: 0, commands: inner },
    ],
    morph: true,
  },
];

/**
 * Where each cell is asked for a hit and a pixel, as x, on its middle line: on a line, in a ring,
 * the middle, the ring again, past it.
 */
const ASKED = [3, 6, 12, 21, 31];
const ASKED_Y = 14;

/** The masks' SWF, its scripts AS3's of `abc` (scripts/ShapeMasks.as), or AVM1's for null. */
export function shapeMaskSwf(abc: Uint8Array | null): Uint8Array {
  const tags: Uint8Array[] = abc ? [w.fileAttributes(true)] : [];
  tags.push(w.backgroundColor(0xffffff));
  const bounds: [number, number, number, number] = [0, 520, 0, 520];
  for (const [i, { paths, morph }] of MASKS.entries()) {
    tags.push(
      morph
        ? w.morphShape({
            id: i + 1,
            startBounds: bounds,
            endBounds: bounds,
            fills: [{ start: 0xffcc3300, end: 0xffcc3300 }],
            start: paths,
            end: paths.map(({ commands }) => commands),
          })
        : w.shape({
            id: i + 1,
            bounds,
            fills: [0xcc3300, 0x33aa00],
            lines: [{ width: 40, color: 0x000000 }],
            paths,
          }),
      sprite(20 + i, w.place({ depth: 1, character: i + 1 })),
    );
  }

  const panel = 40;
  tags.push(
    w.shape({
      id: panel,
      bounds: [0, 720, 0, 520],
      fills: [0x0033cc],
      paths: [{ fill1: 1, commands: box(0, 0, 36, 26) }],
    }),
    sprite(panel + 1, w.place({ depth: 1, character: panel })),
  );

  const placed: Uint8Array[] = [];
  for (const [row, way] of ROWS.entries()) {
    for (const [i, { name }] of MASKS.entries()) {
      const id = 50 + row * MASKS.length + i;
      const turned = way === "turned" ? { a: 0, b: 1, c: -1, d: 0, tx: 520, ty: 0 } : undefined;
      const scripted = way === "masked" || way === "turned";
      const mask = w.place({
        depth: 1,
        character: way === "layer" || way === "drawn" ? i + 1 : 20 + i,
        clipDepth: way === "layer" || way === "layered" ? 2 : undefined,
        matrix: turned,
        name: scripted ? "m" : undefined,
      });
      const shown = scripted
        ? w.place({ depth: 2, character: panel + 1, name: "p" })
        : w.place({ depth: 2, character: panel });
      tags.push(way === "drawn" ? sprite(id, mask) : sprite(id, mask, shown));
      placed.push(
        w.place({
          depth: id,
          character: id,
          name: `${way}_${name}`,
          matrix: { tx: 20 * (4 + i * CELL_WIDTH), ty: 20 * (4 + row * CELL_HEIGHT) },
        }),
      );
    }
  }

  if (abc) {
    tags.push(w.doAbc(abc, "ShapeMasks"), w.symbolClass([[0, "ShapeMasks"]]), ...placed);
  } else {
    tags.push(...placed, action(avm1Masks()));
  }

  tags.push(w.showFrame());
  tags.push(...(abc ? [] : [action(avm1Hits())]), w.showFrame(), w.end());
  return w.swf({
    version: abc ? 15 : 8,
    width: 4 + MASKS.length * CELL_WIDTH,
    height: 4 + ROWS.length * CELL_HEIGHT,
    frameCount: 2,
    tags,
  });
}

function sprite(id: number, ...tags: Uint8Array[]): Uint8Array {
  return w.sprite(id, 1, [...tags, w.showFrame(), w.end()]);
}

function action(source: string): Uint8Array {
  return w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);
}

function avm1Masks(): string {
  return ["masked", "turned"]
    .flatMap((way) => MASKS.map(({ name }) => `${way}_${name}.p.setMask(${way}_${name}.m);`))
    .join("\n");
}

/** Each cell's hits, and what it draws into a bitmap, traced as AS3's script has them. */
function avm1Hits(): string {
  const cells = ROWS.flatMap((way) => MASKS.map(({ name }) => `${way}_${name}`));
  const hit = (cell: string) =>
    ASKED.map(
      (x) => `(${cell}.hitTest(${cell}._x + ${x}, ${cell}._y + ${ASKED_Y}, true) ? "x" : ".")`,
    );
  const drawn = (cell: string) =>
    ASKED.map((x) => `(shown.getPixel32(${cell}._x + ${x}, ${cell}._y + ${ASKED_Y}) ? "x" : ".")`);
  return [
    "var lines = [];",
    ...cells.map((cell, i) => `lines[${i}] = "${cell} " + ${hit(cell).join(" + ")};`),
    "var shown = new flash.display.BitmapData(356, 174, true, 0);",
    "shown.draw(_root);",
    ...cells.map((cell, i) => `trace(lines[${i}] + " " + ${drawn(cell).join(" + ")});`),
    "stop();",
  ].join("\n");
}
