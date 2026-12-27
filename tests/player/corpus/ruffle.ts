// Ruffle's test corpus (https://github.com/ruffle-rs/ruffle, tests/tests/swfs,
// Apache-2.0 or MIT): SWFs with the output Flash Player traced for them,
// and for some the frames it drew, with Ruffle's tolerances for comparing
// them. Fetched at RUFFLE_COMMIT by fetch-ruffle.ts, not committed.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readSwf } from "../../../packages/format/dist/index.js";

/** The corpus's commit: its tests and expected outputs as of it. */
export const RUFFLE_COMMIT = "9a3d56da9e3eedc37b02083102d157d4ecad9bda";

const here = fileURLToPath(new URL(".", import.meta.url));

/** Where the corpus is: SWF2ES_RUFFLE, else what fetch-ruffle.ts checks out. */
export const corpus = process.env.SWF2ES_RUFFLE ?? join(here, "ruffle/tests/tests/swfs");

/** A frame to compare, and how closely. */
export interface ImageCheck {
  name: string;
  /** The frame it is drawn at, 1 the first; the test's last by default. */
  frame: number;
  tolerance: number;
  maxOutliers: number;
  /** The PNG Ruffle expects, as Flash drew it or as Ruffle accepts it. */
  expected: string;
  knownFailure: boolean;
}

/** A SharedObject a test starts from, or leaves, or both. */
export interface SolFile {
  /** Its key as Ruffle's storage has it: "localhost/<path>/<name>". */
  key: string;
  /** The .sol file there before the test runs, or null for none. */
  load: string | null;
  /**
   * The .sol file Flash wrote for it, which the player's must be byte for
   * byte; null where the test compares none, or has Ruffle's alone, as
   * Flash's differs from run to run (`nondeterministic`).
   */
  expected: string | null;
}

/** What Flash's allowNetworking lets a SWF reach. */
export type AllowNetworking = "all" | "internal" | "none";

export interface RuffleTest {
  /**
   * Its directory, relative to the corpus: "avm2/add", "timeline/...". One
   * SWF played several ways has a test for each, the way's name after a #:
   * "avm1/allow_networking#none".
   */
  path: string;
  /** Its directory on disk, with what its SWF loads by relative URL. */
  dir: string;
  swf: string;
  /** How many frames it runs. */
  frames: number;
  /** What Flash traced, or null if the test compares none. */
  output: string | null;
  images: ImageCheck[];
  /** Ruffle's own known failure: the output is still Flash's. */
  knownFailure: boolean;
  /** Stage quality its renderer runs at: "low", "medium", "high" or "best". */
  quality: string;
  /** Tests Ruffle skips, or that need what this runner does not do yet (audio, video, fonts). */
  ignore: boolean;
  /** Its input.json, the input Ruffle plays into it (replay.ts), if it has one. */
  input: string | null;
  /**
   * The window Ruffle plays it in, in the screen's pixels, `scaleFactor`
   * of them to one of the window's, where the test gives one: the stage
   * shown in it whole.
   */
  viewport: { width: number; height: number; scaleFactor: number } | null;
  /** How long Ruffle gives it, in ms, where the test says so (`max_execution_duration`). */
  maxDuration: number | null;
  /** Whether Ruffle traces its navigator's requests into the output. */
  logFetch: boolean;
  /** Its socket.json, what the server of each connection it makes does, if it has one. */
  socket: string | null;
  /** Whether Ruffle plays it as AIR does, its traces adl's (`runtime = "AIR"`). */
  air: boolean;
  allowNetworking: AllowNetworking;
  sharedObjects: SolFile[];
}

/**
 * The tests played a frame more than their test.toml says, as Flash Player
 * 32 takes longer over the same trace. The last setInterval of the first
 * two, longer than a frame, falls due as the last frame's time is over,
 * where Ruffle fires it; in Flash it comes with the next frame (24 times of
 * 24 at their rate and intervals). The third wants seven calls of the
 * shortest interval, and at its 10 frames a second Flash makes six a frame.
 */
const FRAME_MORE = new Set([
  "avm1/loadmovie_var_persistence",
  "avm1/string_paths_eval2",
  "avm1/timer_run_actions",
]);

/**
 * The subset of TOML test.toml uses: tables, arrays of tables, and keys
 * with numbers, strings, booleans and inline tables as values. An array of
 * tables' entries are numbered, as "checks.0".
 */
function readToml(text: string): Map<string, string> {
  const values = new Map<string, string>();
  const counts = new Map<string, number>();
  let table = "";
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const array = /^\[\[(.+)\]\]$/.exec(line);
    if (array) {
      const name = unquote(array[1]);
      const n = counts.get(name) ?? 0;
      counts.set(name, n + 1);
      table = `${name}.${n}`;
      continue;
    }

    const section = /^\[(.+)\]$/.exec(line);
    if (section) {
      table = unquote(section[1]);
      continue;
    }

    const eq = line.indexOf("=");
    if (eq > 0) {
      const key = unquote(line.slice(0, eq).trim());
      values.set(table ? `${table}.${key}` : key, line.slice(eq + 1).trim());
    }
  }

  return values;
}

/** A dotted key's parts without their quotes: image_comparisons."output" as image_comparisons.output. */
function unquote(key: string): string {
  return key
    .split(/\.(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((part) => part.trim().replace(/^"(.*)"$/, "$1"))
    .join(".");
}

/** A string value without its quotes. */
function text(v: string | undefined): string | null {
  return v === undefined ? null : v.replace(/^"|"$/g, "");
}

function number(v: string | undefined, fallback: number): number {
  return v === undefined ? fallback : Number(v);
}

/**
 * The tests of a directory: one, or one for each of its test.toml's
 * subtests, whose own values stand in for the common ones; null where it
 * holds none.
 */
function testsOf(path: string): RuffleTest[] | null {
  const dir = join(corpus, path);
  const toml = join(dir, "test.toml");
  if (!existsSync(join(dir, "test.swf")) || !existsSync(toml)) {
    return null;
  }

  const common = new Map<string, string>();
  const subtests = new Map<string, Map<string, string>>();
  for (const [key, value] of readToml(readFileSync(toml, "utf8"))) {
    const m = /^subtests\.([^.]+)\.(.+)$/.exec(key);
    if (!m) {
      common.set(key, value);
      continue;
    }

    const own = subtests.get(m[1]) ?? new Map<string, string>();
    own.set(m[2], value);
    subtests.set(m[1], own);
  }

  if (subtests.size === 0) {
    return [test(path, dir, common)];
  }

  return [...subtests].map(([name, own]) =>
    test(`${path}#${name}`, dir, new Map([...common, ...own])),
  );
}

/**
 * How many frames `ticks` of `rate` ms come to: a tick is a frame, but
 * where a test gives its ticks a length of their own.
 */
function framesOf(swf: string, ticks: number, rate: string | undefined): number {
  if (rate === undefined) {
    return ticks;
  }

  const { frameRate } = readSwf(new Uint8Array(readFileSync(swf)));
  return Math.ceil((ticks * Number(rate) * frameRate) / 1000);
}

function test(path: string, dir: string, values: Map<string, string>): RuffleTest {
  const swf = join(dir, "test.swf");
  const ticks = number(values.get("num_frames") ?? values.get("num_ticks"), 1);
  const frames = framesOf(swf, ticks, values.get("tick_rate")) + (FRAME_MORE.has(path) ? 1 : 0);
  const outputPath = text(values.get("output_path")) ?? "output.txt";
  const output = existsSync(join(dir, outputPath))
    ? readFileSync(join(dir, outputPath), "utf8")
    : null;

  const names = new Set<string>();
  for (const key of values.keys()) {
    const m = /^image_comparisons\.(.+?)\.(?:\w+|checks\.\d+\.\w+)$/.exec(key);
    if (m) {
      names.add(m[1]);
    }
  }

  const images: ImageCheck[] = [];
  for (const name of names) {
    const get = (k: string) => values.get(`image_comparisons.${name}.${k}`);
    // A frame the SWF asks for itself, by fscommand, is not captured yet.
    const trigger = get("trigger");
    if (trigger !== undefined && !/^\d+$/.test(trigger)) {
      continue;
    }

    // Without its expected image a comparison has nothing to compare.
    if (!existsSync(join(dir, `${name}.expected.png`))) {
      continue;
    }

    // With several checks, the loosest: a frame matches when any of them passes.
    let tolerance = number(get("tolerance"), 0);
    let maxOutliers = number(get("max_outliers"), 0);
    for (let i = 0; get(`checks.${i}.tolerance`) !== undefined; i++) {
      tolerance = Math.max(tolerance, number(get(`checks.${i}.tolerance`), 0));
      maxOutliers = Math.max(maxOutliers, number(get(`checks.${i}.max_outliers`), 0));
    }

    images.push({
      name,
      frame: number(get("trigger"), frames),
      tolerance,
      maxOutliers,
      expected: join(dir, `${name}.expected.png`),
      knownFailure: get("known_failure") === "true",
    });
  }

  // [shared_objects."localhost/test.swf/name"], whose name may hold dots.
  const sharedObjects: SolFile[] = [];
  for (const key of new Set(
    [...values.keys()].map((k) => /^shared_objects\.(.+)\.\w+$/.exec(k)?.[1]),
  )) {
    if (key === undefined) {
      continue;
    }

    const get = (k: string) => values.get(`shared_objects.${key}.${k}`);
    const file = (name: string | null) => (name === null ? null : join(dir, `${name}.sol`));
    sharedObjects.push({
      key,
      load: file(text(get("load"))),
      expected: get("nondeterministic") === "true" ? null : file(text(get("expected"))),
    });
  }

  const needs = ["with_audio", "with_video", "with_default_font"].some(
    (k) => values.get(`player_options.${k}`) === "true",
  );
  const input = join(dir, "input.json");
  const socket = join(dir, "socket.json");
  const quality = /quality\s*=\s*"(\w+)"/.exec(values.get("player_options.with_renderer") ?? "");
  const viewport = values.get("player_options.viewport_dimensions") ?? "";
  const width = /width\s*=\s*([\d.]+)/.exec(viewport);
  const height = /height\s*=\s*([\d.]+)/.exec(viewport);
  const scale = /scale_factor\s*=\s*([\d.]+)/.exec(viewport);
  const seconds = /secs\s*=\s*(\d+)/.exec(
    values.get("player_options.max_execution_duration") ?? "",
  );
  return {
    path,
    dir,
    swf,
    frames,
    output,
    images,
    knownFailure: values.get("known_failure") === "true",
    quality: quality?.[1] ?? "high",
    ignore: values.get("ignore") === "true" || needs,
    input: existsSync(input) ? input : null,
    viewport:
      width && height
        ? {
            width: Number(width[1]),
            height: Number(height[1]),
            scaleFactor: Number(scale?.[1] ?? 1),
          }
        : null,
    maxDuration: seconds ? Number(seconds[1]) * 1000 : null,
    logFetch: values.get("log_fetch") === "true",
    socket: existsSync(socket) ? socket : null,
    air: text(values.get("player_options.runtime")) === "AIR",
    allowNetworking: (text(values.get("player_options.allow_networking")) ??
      "all") as AllowNetworking,
    sharedObjects,
  };
}

/** The corpus's tests under the given prefixes, or all of them, in path order. */
export function collectRuffle(prefixes: string[] = []): RuffleTest[] {
  const tests: RuffleTest[] = [];
  const walk = (path: string) => {
    const found = testsOf(path);
    if (found) {
      tests.push(...found);
      return;
    }

    for (const name of readdirSync(join(corpus, path)).sort()) {
      if (statSync(join(corpus, path, name)).isDirectory()) {
        walk(path ? `${path}/${name}` : name);
      }
    }
  };
  walk("");
  return prefixes.length ? tests.filter((t) => prefixes.some((p) => t.path.startsWith(p))) : tests;
}
