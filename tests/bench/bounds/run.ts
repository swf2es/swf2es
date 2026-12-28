// Times what scripts read of an object's size, AS3's width, getBounds of
// its own space and of its parent's, pixelBounds and a width set, and the
// same of AVM1's clips: of one square in a container, of twelve containers
// of eight squares each that are only moved, of the same all turned, of the
// moved ones with one of them moved before each read, and of the turned ones
// with each of them turned before each, which is timed too: to and fro between
// two matrices, and on to one that never returns. Then the width of trees of
// containers in containers, turned on before each read, which none of the boxes
// kept helps, and with one of them moved before each. No rendering.
//
//   node tests/bench/bounds/run.ts [--runs N, 5] [--before DIR] [--version 15]
//
// Each run is a node process of its own. With --before, a built checkout
// of another tree runs in turn with this one. Medians across runs, in
// microseconds a call.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { flashAssembler, script } from "../../avm1-script.ts";
import { compiler } from "../../player/scripts.ts";
import * as w from "../../swf-writer.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));

/** Bounds.as and SOURCE run a phase a frame, each scene's calls in turn. */
const CALLS = 2000;
const SCENES = [
  "one square",
  "plain",
  "turned",
  "plain, a part moved",
  "turned, all parts to and fro",
  "turned, all parts turned on",
];
const TESTS = ["width", "getBounds, own", "getBounds, parent", "pixelBounds", "width set"];
const PHASES = SCENES.length * TESTS.length;
/** Frames of each phase that are timed, and those before that warm it up. */
const ROUNDS = 20;
const WARM = 10;
const FRAMES = WARM + ROUNDS;
/** The trees, each turned and then a part of it moved, after all of those: how many containers, of how many, and the calls. */
const TREES = [
  [12, 8, 400],
  [100, 3, 100],
  [400, 3, 30],
  [2000, 3, 6],
];

/** Bounds.as in AVM1. */
const SOURCE = `
function square(p, name, depth) {
  var s = p.createEmptyMovieClip(name, depth);
  s.beginFill(0x336699, 100);
  s.moveTo(0, 0); s.lineTo(20, 0); s.lineTo(20, 20); s.lineTo(0, 20); s.lineTo(0, 0);
  s.endFill();
  return s;
}
function placed(d, i, turned) {
  d._x = i * 7.35; d._y = i * 3.6;
  if (turned) { d._rotation = 13 + i * 17; d._xscale = 90; }
  return d;
}
var scenes = [], partsOf = [];
for (var kind = 0; kind < 6; kind++) {
  var turned = kind == 2 || kind >= 4, o = placed(_root.createEmptyMovieClip("s" + kind, kind + 1), 1, turned), parts = [];
  if (kind == 0) { square(o, "q", 1); }
  for (var i = 0; kind > 0 && i < 12; i++) {
    var p = placed(o.createEmptyMovieClip("p" + i, i + 1), i, turned);
    for (var j = 0; j < 8; j++) {
      var s = square(p, "q" + j, j + 1);
      s._x = j * 2.4;
      if (turned) { s._rotation = j * 11; }
    }
    parts.push(p);
  }
  scenes.push(o); partsOf.push(parts);
}
var frame = 0, sum = 0, trees = ${JSON.stringify(TREES)};
function grow(outer, inner) {
  var o = _root.createEmptyMovieClip("tree", 100);
  for (var i = 0; i < outer; i++) {
    var p = placed(o.createEmptyMovieClip("p" + i, i + 1), i, false);
    for (var j = 0; j < inner; j++) { square(placed(p.createEmptyMovieClip("c" + j, j + 1), j, false), "q", 1); }
  }
}
function measureTree(frame) {
  var of = trees[Math.floor(frame / ${2 * FRAMES})], moved = Math.floor(frame / ${FRAMES}) % 2 == 1;
  if (frame % ${2 * FRAMES} == 0) { grow(of[0], of[1]); }
  var o = _root.tree;
  for (var i = 0; i < of[2]; i++) {
    if (moved) { o["p" + i % of[0]]._x = i; } else { o._rotation += 1.37; }
    sum += o._width;
  }
}
onEnterFrame = function() {
  if (frame >= ${PHASES * FRAMES}) { measureTree(frame - ${PHASES * FRAMES}); frame++; return; }
  var phase = frame % ${PHASES}, test = phase % ${TESTS.length}, kind = Math.floor(phase / ${TESTS.length});
  frame++;
  var o = scenes[kind], parts = partsOf[kind], t = o.transform;
  for (var i = 0; i < ${CALLS}; i++) {
    if (kind == 3) { parts[i % 12]._x += (i / 12) & 1 ? -1 : 1; }
    if (kind >= 4) { for (var j = 0; j < 12; j++) { parts[j]._rotation += kind == 5 ? 1.37 : i & 1 ? -1 : 1; } }
    if (test == 0) { sum += o._width; }
    else if (test == 1) { sum += o.getBounds(o).xMax; }
    else if (test == 2) { sum += o.getBounds(_root).xMax; }
    else if (test == 3) { sum += t.pixelBounds.width; }
    else { o._width = 100 + (i & 15); }
  }
  if (test == 4) { o._xscale = 100; o._yscale = 100; }
};
stop();`;

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "5" },
    before: { type: "string" },
    version: { type: "string", default: "15" },
    child: { type: "string" },
    abc: { type: "string" },
    libraries: { type: "string" },
  },
});
const version = Number(values.version);

/** Microseconds a call of each phase, AS3's (`abc` its ABC) or AVM1's. */
async function played(checkout: string, abc: string | null): Promise<number[]> {
  const load = (path: string) => import(pathToFileURL(join(checkout, "packages", path)).href);
  const { createCodegen } = (await load(
    "codegen/dist/index.js",
  )) as typeof import("../../../packages/codegen/dist/index.js");
  const { Player } = (await load(
    "player/dist/player.js",
  )) as typeof import("../../../packages/player/dist/player.js");
  const codegen = await createCodegen(
    await WebAssembly.compile(readFileSync(join(checkout, "packages/codegen/dist/codegen.wasm"))),
  );
  const host = {
    print() {},
    onUncaught(error: unknown) {
      throw error;
    },
    realTime: null,
    audio: null,
  };
  const swf = (tags: Uint8Array[]) =>
    w.swf({ version, width: 1600, height: 1000, frameCount: 1, tags: [...tags, w.end()] });

  let player: InstanceType<typeof Player>;
  if (abc !== null) {
    const { Scripting } = (await load(
      "player/dist/scripting.js",
    )) as typeof import("../../../packages/player/dist/scripting.js");
    const scripting = new Scripting(codegen, host);
    await scripting.loadLibraries(
      (values.libraries as string).split(",").map((f) => new Uint8Array(readFileSync(f))),
    );
    player = new Player(
      swf([
        w.fileAttributes(true),
        w.doAbc(new Uint8Array(readFileSync(abc)), "Bounds"),
        w.symbolClass([[0, "bench.Bounds"]]),
        w.showFrame(),
      ]),
      scripting,
    );
  } else {
    const { Avm1 } = (await load(
      "player/dist/avm1/avm1.js",
    )) as typeof import("../../../packages/player/dist/avm1/avm1.js");
    const code = script(SOURCE, version)(flashAssembler()).end().bytes();
    player = new Player(swf([w.doAction([...code]), w.showFrame()]), null, new Avm1(codegen, host));
  }

  await player.start();
  const times: number[][] = Array.from({ length: PHASES + 2 * TREES.length }, () => []);
  const timed = (phase: number, calls: number, warm: boolean) => {
    const begin = performance.now();
    player.tick(false);
    if (!warm) {
      times[phase].push(((performance.now() - begin) * 1000) / calls);
    }
  };
  for (let i = 0; i < PHASES * FRAMES; i++) {
    timed(i % PHASES, CALLS, i < PHASES * WARM);
  }

  for (const [t, [, , calls]] of TREES.entries()) {
    for (let i = 0; i < 2 * FRAMES; i++) {
      timed(PHASES + 2 * t + Math.floor(i / FRAMES), calls, i % FRAMES < WARM);
    }
  }

  return times.map(median);
}

function median(v: number[]): number {
  return [...v].sort((a, b) => a - b)[v.length >> 1];
}

if (values.child) {
  const as3 = await played(values.child, values.abc as string);
  const avm1 = await played(values.child, null);
  console.log(JSON.stringify([...as3, ...avm1]));
  process.exit(0);
}

const { libraryFiles } = await import("../../player/libraries.ts");
const out = `${here}out`;
compiler(out)("Bounds", readFileSync(`${here}Bounds.as`, "utf8"));
const builds: [string, string][] = [["now", root]];
if (values.before) {
  builds.unshift(["before", resolve(values.before)]);
}

const results = new Map<string, number[][]>(builds.map(([name]) => [name, []]));
for (let run = 0; run < Number(values.runs); run++) {
  for (const [name, checkout] of run % 2 ? [...builds].reverse() : builds) {
    const args = ["--child", checkout, "--abc", `${out}/scripts/Bounds.abc`];
    args.push("--libraries", libraryFiles().join(","), "--version", String(version));
    const lines = execFileSync(process.execPath, [fileURLToPath(import.meta.url), ...args], {
      encoding: "utf8",
    });
    results.get(name)?.push(JSON.parse(lines.trim().split("\n").at(-1) as string));
  }
}

console.log(`SWF ${version}, µs a call: ${builds.map(([name]) => name).join(", ")}`);
const labels = SCENES.flatMap((scene) => TESTS.map((t) => `${scene}: ${t}`));
labels.push(
  ...TREES.flatMap(([outer, inner]) =>
    ["turned", "a part moved"].map((way) => `${outer} of ${inner} clips, ${way}: width`),
  ),
);
for (const [v, vm] of ["AS3", "AVM1"].entries()) {
  for (const [phase, label] of labels.entries()) {
    const cells = builds.map(([name]) => {
      const runs = results.get(name) as number[][];
      return median(runs.map((r) => r[v * labels.length + phase])).toFixed(3);
    });
    console.log(`${`${vm} ${label}`.padEnd(46)} ${cells.join("  ")}`);
  }
}
