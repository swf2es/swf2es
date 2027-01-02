// The work the player does in small scenes of what games do, held to a
// baseline that may only go down: drawings into bitmaps and their pixels
// read, text that changes, a stage that stands still, many objects
// moved, tested and pointed at, and an animation's hard cuts, of which the
// most in any one frame is held too. A change that has the player do far
// more of it draws the same pixels, so no other test sees it. Never time:
// the page's clock moves by the frames and by what each scene says its
// draws and waits take (page.ts, startWork), on which the automatic drawer
// then chooses, so that a slow or busy machine counts what a fast one does.
//
//   node tests/player/work-counts.ts [--update] [--runs N] [scene...]
//
// --update writes the counts as the new baseline, work-counts.json; --runs
// plays each scene N times and fails if a count but the calls differs between them.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as w from "../swf-writer.ts";
import { Baseline, type Counts } from "./baseline.ts";
import { probeFont } from "./cases/common.ts";
import { withPage } from "./chrome.ts";
import { cutsSwf } from "./cuts.ts";
import { libraryAbcs } from "./libraries.ts";
import { compileScripts } from "./scripts.ts";
import type { WorkCosts, WorkOptions } from "./work-options.ts";

/** What the baseline holds of a scene's counted frames, all of them together. */
const KEYS = [
  // Draws into bitmaps, by which side the automatic drawer gave them to.
  "cpuDraws",
  "gpuDraws",
  // Waits for the GPU, a read of its pixels each, and the pixels read; the
  // bitmaps a wait brought besides the one asked for, and those nobody came for.
  "readbacks",
  "readbackPixels",
  "readTogether",
  "readForNothing",
  // Sent to the GPU: textures, and buffers.
  "texUploads",
  "texUploadBytes",
  "sentBytes",
  // Made on the CPU: glyphs drawn for the atlas, contours filled, numbers of lines.
  "glyphs",
  "fillContours",
  "lineNumbers",
  // Asked of the GPU.
  "calls",
  "subDraws",
  "clears",
  "bitmapSamples",
];
/**
 * The JavaScript functions called, of the player's and the SWF's: what is
 * walked on the CPU. Any refactoring moves them a little, and a collection
 * adds a few, so that only a scene that takes half as many again fails.
 */
const CALLS = "jsCalls";
const HEADROOM = { [CALLS]: 1.5 };

/**
 * For a scene with `peaks`, of these also the most in any one frame: what
 * the page's own thread prepares and sends at once, which is a cut's
 * stutter, and which the same work spread over more frames lowers.
 */
const PEAKS = ["fillContours", "lineNumbers", "sentBytes"];

interface Scene extends Partial<WorkOptions> {
  /** The label of WorkScenes.as's scene; its own name by default, "tiles" being BenchTiles'. */
  label?: string;
  tags?: Uint8Array[];
  /** A SWF of its own in place of one of WorkScenes.as's. */
  swf?: Uint8Array;
  peaks?: boolean;
  /** Frames played before those counted, 0 where how the player begins is what counts. */
  warmUp: number;
  frames: number;
}

const COSTS: WorkCosts = { wait: 8, samples: 20, entries: 20 };

/** A field of 12 pixels, that wraps, in the device font or in one the SWF has. */
const field = (embedded: boolean): Uint8Array[] => [
  embedded ? probeFont(1) : w.fontName(1, "_sans"),
  w.editText(2, "", 6000, 4000, 0, {
    font: 1,
    fontHeight: 240,
    color: 0,
    multiline: true,
    wordWrap: true,
    useOutlines: embedded,
    readOnly: true,
  }),
  w.place({ depth: 1, character: 2 }),
];

/** A timeline of 400 clips of a shape each, twenty to a clip, that stand still by themselves. */
function crowd(): Uint8Array[] {
  // Of 25 contours, so that a test that goes through them all is seen.
  const squares = Array.from({ length: 25 }, (_, i): w.PathCommand[] => {
    const [x, y] = [(i % 5) * 40, Math.floor(i / 5) * 40];
    return [
      { move: [x, y] },
      { line: [x + 36, y] },
      { line: [x + 36, y + 36] },
      { line: [x, y + 36] },
      { line: [x, y] },
    ];
  });
  const across = (id: number, count: number, tx: number, ty: number) =>
    Array.from({ length: count }, (_, i) =>
      w.place({ depth: i + 1, character: id, matrix: { tx: i * tx, ty: i * ty } }),
    );
  const clip = (id: number, tags: Uint8Array[]) =>
    w.sprite(id, 1, [...tags, w.showFrame(), w.end()]);
  return [
    w.shape({
      id: 1,
      bounds: [0, 200, 0, 200],
      fills: [0x305070],
      paths: [{ fill1: 1, commands: squares.flat() }],
    }),
    clip(2, across(1, 1, 0, 0)),
    clip(3, across(2, 20, 300, 0)),
    ...across(3, 20, 0, 230),
  ];
}

const SCENES: Record<string, Scene> = {
  // A large scene captured a tile at a time, its first waits long, as while a GPU's clock is low.
  tiles: {
    warmUp: 0,
    frames: 6,
    costs: { wait: 8, firstWaits: [40, 40, 40], samples: 60, entries: 100 },
  },
  "icons-later": { warmUp: 0, frames: 80 },
  "icons-at-once": { warmUp: 0, frames: 40 },
  "icons-again": { warmUp: 0, frames: 20 },
  "canvas-shown": { warmUp: 10, frames: 40 },
  "canvas-read": { warmUp: 10, frames: 40 },
  "canvas-scratched": { warmUp: 10, frames: 40 },
  "bitmap-edited": { warmUp: 10, frames: 40 },
  // Warmed up until each of the texts has been shown.
  "text-retyped-device": { tags: field(false), warmUp: 16, frames: 40 },
  "text-retyped-embedded": { tags: field(true), warmUp: 16, frames: 40 },
  "text-appended-device": { tags: field(false), warmUp: 100, frames: 40 },
  "text-appended-embedded": { tags: field(true), warmUp: 100, frames: 40 },
  // Many lines of text, one of them written on.
  "text-long-device": { tags: field(false), warmUp: 20, frames: 40 },
  "text-long-embedded": { tags: field(true), warmUp: 20, frames: 40 },
  "text-new-glyphs": { tags: field(false), warmUp: 20, frames: 40 },
  still: { tags: crowd(), warmUp: 20, frames: 60, element: true },
  "still-metered": {
    label: "still",
    tags: crowd(),
    warmUp: 20,
    frames: 60,
    element: true,
    meter: true,
  },
  moved: { tags: crowd(), warmUp: 10, frames: 20 },
  tested: { tags: crowd(), warmUp: 10, frames: 20 },
  pointed: { label: "still", tags: crowd(), warmUp: 10, frames: 20, pointer: true },
  // Five scenes of eight frames, played from within the first to the last frame: four cuts.
  cuts: { swf: cutsSwf(5, 62, 8).swf, warmUp: 4, frames: 35, peaks: true },
};

const args = process.argv.slice(2);
const update = args.includes("--update");
const runsAt = args.indexOf("--runs");
const runs = runsAt >= 0 ? Number(args[runsAt + 1]) : 1;
const wanted = args.filter((a, i) => !a.startsWith("--") && (runsAt < 0 || i !== runsAt + 1));
const unknown = wanted.filter((name) => !(name in SCENES));
if (unknown.length > 0) {
  throw new Error(`no scene ${unknown.join(", ")}`);
}

const here = fileURLToPath(new URL(".", import.meta.url));
// The libraries the scenes play on, served to the page.
libraryAbcs();
const TILES = "WorkTiles";
const abcs = compileScripts([
  "WorkScenes",
  {
    name: TILES,
    source: readFileSync(`${here}scripts/BenchTiles.as.template`, "utf8")
      .replaceAll("PARTS", "240")
      .replaceAll("EVERY", "1")
      .replaceAll("SCALE", "0.5")
      .replaceAll("TILE", "100"),
  },
]);

function sceneSwf(label: string, tags: Uint8Array[] = []): Uint8Array {
  const [script, main] = label === "tiles" ? [TILES, "Main"] : ["WorkScenes", "WorkScenes"];
  return w.swf({
    width: 320,
    height: 240,
    frameRate: 30,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.frameLabel(label),
      ...tags,
      w.doAbc(abcs.get(script) as Uint8Array),
      w.symbolClass([[0, main]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** V8's count of each function's calls since the last. */
interface Coverage {
  result: { url: string; functions: { functionName: string; ranges: { count: number }[] }[] }[];
}

/** The calls of all but the test's own page, and the functions with the most. */
function callsOf({ result }: Coverage): { calls: number; most: string } {
  const functions: { name: string; count: number }[] = [];
  let calls = 0;
  for (const { url, functions: own } of result) {
    if (url === "" || url.includes("/page/")) {
      continue;
    }

    for (const { functionName, ranges } of own) {
      const { count } = ranges[0];
      calls += count;
      functions.push({ name: `${url.split("/").pop()} ${functionName || "(anonymous)"}`, count });
    }
  }

  functions.sort((a, b) => b.count - a.count);
  const most = functions
    .slice(0, 8)
    .map(({ name, count }) => `${name} ${count}`)
    .join(", ");
  return { calls, most };
}

const baseline = new Baseline("work-counts", `${here}work-counts.json`, update);
const names = Object.keys(SCENES).filter((name) => wanted.length === 0 || wanted.includes(name));
// On the drawer players have, which chooses the side of each draw into a bitmap.
await withPage(
  "startWork",
  async (evaluate, send, fresh) => {
    const ask = async <T>(name: string, expression: string): Promise<T> => {
      const { value, exception } = await evaluate<T>(expression);
      if (exception) {
        throw new Error(`${name}: ${exception}`);
      }

      return value as T;
    };
    let played = false;
    const play = async (name: string): Promise<{ counts: Counts; most: string }> => {
      const { label = name, tags, swf, peaks, warmUp, frames, ...given } = SCENES[name];
      const { costs = COSTS, ...options } = given;
      const bytes = Buffer.from(swf ?? sceneSwf(label, tags)).toString("base64");
      // A document of its own, so that a scene counts the same whichever were played before.
      if (played) {
        await fresh();
      }

      played = true;
      const error = await ask<string | null>(
        name,
        `startWork(${JSON.stringify(bytes)}, ${JSON.stringify({ costs, ...options })})`,
      );
      if (error) {
        throw new Error(`${name}: ${error}`);
      }

      await send("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
      await ask(name, `playWork(${warmUp})`);
      await send("Profiler.takePreciseCoverage");
      const work = await ask<{ all: Counts; most: Counts }>(name, `playWork(${frames})`);
      const { calls, most } = callsOf(await send<Coverage>("Profiler.takePreciseCoverage"));
      await send("Profiler.stopPreciseCoverage");
      const counts = Object.fromEntries(KEYS.map((key) => [key, work.all[key] ?? 0]));
      for (const key of peaks ? PEAKS : []) {
        counts[`${key}InAFrame`] = work.most[key] ?? 0;
      }

      return { counts: { ...counts, [CALLS]: calls }, most };
    };

    await send("Profiler.enable");
    for (const name of names) {
      const { frames } = SCENES[name];
      const { counts, most } = await play(name);
      const shown = Object.entries(counts).filter(([, count]) => count > 0);
      console.log(
        `work-counts: ${name}: ${shown.map(([key, count]) => `${key} ${count}`).join(", ")} in ${frames} frames`,
      );
      for (let run = 2; run <= runs; run++) {
        const again = (await play(name)).counts;
        for (const [key, count] of Object.entries(again)) {
          if (count !== counts[key] && key !== CALLS) {
            baseline.fail(`${name}: ${key} ${count} in run ${run}, ${counts[key]} in run 1`);
          }
        }
      }

      if (!baseline.hold(name, counts, `in ${frames} frames`, HEADROOM)) {
        console.log(`work-counts: ${name}: the functions called most: ${most}`);
      }
    }
  },
  false,
  { drawer: "auto" },
);
baseline.finish("more work than the baseline's, or counts that differ between runs");
