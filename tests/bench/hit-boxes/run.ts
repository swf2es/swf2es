// Times a script's hit tests by bounds, AS3's hitTestPoint and
// hitTestObject and AVM1's hitTest(x, y) and hitTest(clip), that miss, as
// most of a game's do, and that hit: of squares on the stage, squares in
// eight containers that are only moved or in four turned and scaled,
// containers of twenty turned squares, the same with one of them moved
// after every ten tests, and squares moved before each. No rendering.
//
//   node tests/bench/hit-boxes/run.ts [--runs N, 5] [--before DIR] [--version 15]
//
// Each run is a node process of its own. With --before, a built checkout
// of another tree runs in turn with this one. The SWFs are of --version,
// as Flash takes the edges to whole pixels from 11 on. Medians across
// runs, in microseconds a call.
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

/** HitBoxes.as and SOURCE run a phase a frame, each scene's calls in turn. */
const CALLS = 20_000;
const SCENES = ["flat", "deep", "turned", "children", "moving parts", "moved"];
const TESTS = ["point misses", "object misses", "point hits", "object hits"];
const PHASES = SCENES.length * TESTS.length;
/** Frames of each phase that are timed, and those before that warm it up. */
const ROUNDS = 12;
const WARM = 4;

/** HitBoxes.as in AVM1. */
const SOURCE = `
function square(p, name, depth) {
  var s = p.createEmptyMovieClip(name, depth);
  s.beginFill(0x336699, 100);
  s.moveTo(0, 0); s.lineTo(20, 0); s.lineTo(20, 20); s.lineTo(0, 20); s.lineTo(0, 0);
  s.endFill();
  return s;
}
function make(kind, i) {
  var p = _root.createEmptyMovieClip("s" + kind + "_" + i, kind * 40 + i + 1);
  var above = kind == 1 ? 8 : kind == 2 ? 4 : 0;
  for (var level = 0; level < above; level++) {
    p = p.createEmptyMovieClip("p", 1);
    p._x = 1.35; p._y = -0.4;
    if (kind == 2) { p._rotation = 13; p._xscale = 90; }
  }
  var parts = kind == 3 || kind == 4;
  var o = parts ? p.createEmptyMovieClip("o", 1) : square(p, "o", 1);
  o._x = (i % 8) * 200 + 0.35; o._y = Math.floor(i / 8) * 200 + 0.6;
  if (parts) {
    for (var c = 0; c < 20; c++) {
      var part = square(o, "c" + c, c + 1);
      part._x = c * 3; part._y = c * 2; part._rotation = c * 17;
    }
  }
  return o;
}
var scenes = [], places = [];
for (var kind = 0; kind < 6; kind++) {
  var objects = [], middles = [];
  for (var i = 0; i < 40; i++) {
    var o = make(kind, i), b = o.getBounds(_root);
    objects.push(o);
    middles.push({ x: (b.xMin + b.xMax) / 2, y: (b.yMin + b.yMax) / 2 });
  }
  scenes.push(objects); places.push(middles);
}
var frame = 0, hits = 0;
onEnterFrame = function() {
  var phase = frame % ${PHASES}, test = phase & 3;
  frame++;
  var objects = scenes[phase >> 2], middles = places[phase >> 2];
  for (var i = 0; i < ${CALLS}; i++) {
    if (phase >> 2 == 4 && i % 400 == 0) {
      for (var k = 0; k < 40; k++) {
        var part = objects[k]["c" + (i % 7)];
        part._x += part._x % 3 < 1 ? 1 : -1;
      }
    }
    var at = i % 40, o = objects[at], hit;
    if (phase >> 2 == 5) { o._x += (i / 40) & 1 ? -1 : 1; }
    if (test == 0) { hit = o.hitTest(-300, i & 255, false); }
    else if (test == 1) { hit = o.hitTest(objects[(at + 1 + (i >> 5) % 39) % 40]); }
    else if (test == 2) { hit = o.hitTest(middles[at].x, middles[at].y, false); }
    else { hit = o.hitTest(o); }
    if (hit) { hits++; }
  }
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
        w.doAbc(new Uint8Array(readFileSync(abc)), "HitBoxes"),
        w.symbolClass([[0, "bench.HitBoxes"]]),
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
  const times: number[][] = Array.from({ length: PHASES }, () => []);
  for (let i = 0; i < PHASES * (WARM + ROUNDS); i++) {
    const begin = performance.now();
    player.tick(false);
    if (i >= PHASES * WARM) {
      times[i % PHASES].push(((performance.now() - begin) * 1000) / CALLS);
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
compiler(out)("HitBoxes", readFileSync(`${here}HitBoxes.as`, "utf8"));
const builds: [string, string][] = [["now", root]];
if (values.before) {
  builds.unshift(["before", resolve(values.before)]);
}

const results = new Map<string, number[][]>(builds.map(([name]) => [name, []]));
for (let run = 0; run < Number(values.runs); run++) {
  for (const [name, checkout] of run % 2 ? [...builds].reverse() : builds) {
    const args = ["--child", checkout, "--abc", `${out}/scripts/HitBoxes.abc`];
    args.push("--libraries", libraryFiles().join(","), "--version", String(version));
    const lines = execFileSync(process.execPath, [fileURLToPath(import.meta.url), ...args], {
      encoding: "utf8",
    });
    results.get(name)?.push(JSON.parse(lines.trim().split("\n").at(-1) as string));
  }
}

console.log(`SWF ${version}, µs a call: ${builds.map(([name]) => name).join(", ")}`);
for (const [v, vm] of ["AS3", "AVM1"].entries()) {
  for (let phase = 0; phase < PHASES; phase++) {
    const label = `${vm} ${SCENES[phase >> 2]}, ${TESTS[phase & 3]}`;
    const cells = builds.map(([name]) => {
      const runs = results.get(name) as number[][];
      return median(runs.map((r) => r[v * PHASES + phase])).toFixed(3);
    });
    console.log(`${label.padEnd(36)} ${cells.join("  ")}`);
  }
}
