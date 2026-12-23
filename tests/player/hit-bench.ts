// Times scripts' shape hit tests, and the moves they go by, in node with
// nothing drawn: squares moved on every frame, each by its x and its y,
// with and without hitTestPoint(x, y, true) asked in the same frame, and a
// level of them scrolled and asked whole. Prints each scene's median time
// and allocation a frame; with --before, another built checkout's too, and
// the ratios. Each checkout is then played in processes of its own, the two
// in turn: in one, whichever is loaded second runs slower. The scenes that
// test nothing are the ones to hold level: a move notes where its object
// was drawn (display/picture.ts), which content that never tests pays for
// nothing.
//
//   node --expose-gc --min-semi-space-size=256 --max-semi-space-size=256 tests/player/hit-bench.ts
//     [--before DIR] [--squares N] [--frames N] [--runs N] [scene...]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bare } from "./cases/common.ts";
import { libraryAbcs } from "./libraries.ts";
import { compiler } from "./scripts.ts";

const args = process.argv.slice(2);
const names: string[] = [];
const options = new Map([
  ["before", ""],
  // The checkout a process of --before's plays, its figures printed as JSON.
  ["of", ""],
  ["squares", "2000"],
  ["frames", "1000"],
  ["runs", "7"],
]);
for (let i = 0; i < args.length; i++) {
  const name = args[i].replace(/^--/, "");
  if (name === args[i]) {
    names.push(name);
  } else if (options.has(name)) {
    options.set(name, args[++i]);
  } else {
    throw new Error(`no option --${name}`);
  }
}

const squares = Number(options.get("squares"));
const frames = Number(options.get("frames"));
const runs = Number(options.get("runs"));

/** Each scene's squares moved, whether the level is scrolled, and its tests a frame. */
const SCENES: Record<string, [moved: number, scrolled: boolean, tests: number]> = {
  moving: [squares, false, 0],
  "still-tested": [0, false, 1000],
  "moving-tested": [squares, false, 1000],
  "scrolled-tested": [0, true, 20],
};

const here = fileURLToPath(new URL("../../", import.meta.url));
const swf = bare(compiler()("HitBench"), 1, "HitBench", 600, 450);
const abcs = libraryAbcs();
const gc = globalThis.gc;

/** One checkout's player, of its own built modules. */
async function checkout(root: string) {
  const load = (path: string) => import(pathToFileURL(`${root}/packages/${path}`).href);
  const { createCodegen } = await load("codegen/dist/index.js");
  const { Player, Scripting } = await load("player/dist/index.js");
  const wasm = await WebAssembly.compile(
    readFileSync(`${root}/packages/codegen/dist/codegen.wasm`),
  );

  /** The scene played: its time a frame in microseconds, its bytes a frame and its hits. */
  return async (scene: string): Promise<[number, number, number]> => {
    const scripting = new Scripting(await createCodegen(wasm), { realTime: null });
    await scripting.loadLibraries(abcs);
    const player = new Player(swf, scripting);
    await player.start();
    const { rt } = scripting;
    const [moved, scrolled, tests] = SCENES[scene];
    const { object } = player.root;
    rt.callProperty(object, rt.publicName("scene"), squares, moved, scrolled, tests);
    for (let i = 0; i < 60; i++) {
      player.tick();
    }

    gc?.();
    const heap = process.memoryUsage().heapUsed;
    const from = performance.now();
    for (let i = 0; i < frames; i++) {
      player.tick();
    }

    const time = ((performance.now() - from) * 1000) / frames;
    const bytes = (process.memoryUsage().heapUsed - heap) / frames;
    const hits = rt.getProperty(object, rt.publicName("hits"));
    player.destroy();
    return [time, bytes, hits];
  };
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];

/** Each scene's median time, bytes and hits a frame, of one checkout played in this process. */
async function played(root: string): Promise<[number, number, number][]> {
  const play = await checkout(root);
  const figures: [number, number, number][] = [];
  for (const scene of scenes) {
    const all: [number, number, number][] = [];
    for (let run = 0; run < 5; run++) {
      all.push(await play(scene));
    }

    figures.push([median(all.map(([t]) => t)), median(all.map(([, b]) => b)), all[0][2]]);
  }

  return figures;
}

/** The same, in a process of its own. */
function apart(root: string): [number, number, number][] {
  const given = ["--squares", `${squares}`, "--frames", `${frames}`, "--of", root, ...scenes];
  const script = fileURLToPath(import.meta.url);
  const printed = execFileSync(process.execPath, [...process.execArgv, script, ...given], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return JSON.parse(printed);
}

const scenes = names.length ? names : Object.keys(SCENES);
const of = options.get("of");
const before = options.get("before");
if (of) {
  console.log(JSON.stringify(await played(of)));
} else {
  const roots = before ? [before, here] : [here];
  const found: [number, number, number][][][] = roots.map(() => []);
  for (let run = 0; run < runs; run++) {
    // In turn, and each first every other time.
    const order = run % 2 ? [...roots.keys()].reverse() : [...roots.keys()];
    for (const i of order) {
      found[i].push(apart(roots[i]));
    }
  }

  for (const [k, scene] of scenes.entries()) {
    const times = found.map((figures) => median(figures.map((of) => of[k][0])));
    const said = found.map((figures, i) => {
      const bytes = median(figures.map((of) => of[k][1])) / 1024;
      const name = i < found.length - 1 ? "before" : "now";
      return `${name} ${times[i].toFixed(1)} us ${bytes.toFixed(1)} KB, ${figures[0][k][2]} hits`;
    });
    const ratio = before ? `; ratio ${(times[1] / times[0]).toFixed(3)}` : "";
    console.log(`${scene}, a frame: ${said.join("; ")}${ratio}`);
  }
}
