// Plays the player's scripted cases in node, with no browser and no
// renderer, and checks their traces against Flash's in references/: the
// cases built as run.ts builds them (jobs.ts), played as the test page
// plays them (play.ts), each frame left undrawn, as a host leaves a frame
// it does not draw. Every traced case runs but those in NOT_IN_NODE, whose
// traces depend on what node lacks; the CPU drawer's slices take cases off
// it as node learns to draw them (docs/cpu-raster.md, section 6).
//
// The runner checks itself too: each case that passes is checked again
// against its reference changed on purpose, a line altered, one dropped
// and one added, each of which must fail.
//
//   node tests/player/node.ts [case...]   check the cases, or those named
//   node tests/player/node.ts --all       NOT_IN_NODE's too, to see which pass now
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { readSwf } from "@swf2es/format";
import {
  Avm1,
  airLibrary,
  type FetchHost,
  Player,
  responseBytes,
  Scripting,
  type SocketHost,
} from "@swf2es/player";
import { nodeWorkerHost } from "@swf2es/player-hosts/node";
import { cases } from "./cases.ts";
import { buildJobs, type CaseJob, traced, traceLines, traceMismatch } from "./jobs.ts";
import { libraryAbcs } from "./libraries.ts";
import {
  avm1Options,
  describe,
  playFrames,
  playsAvm1,
  playsAvm2,
  scriptingOptions,
} from "./play.ts";

const DRAWS =
  "draws display objects into bitmaps: AS3's BitmapData.draw throws without a renderer, until the CPU drawer (slice 1d on)";
const AVM1_DRAWS =
  "traces pixels AVM1's BitmapData.draw drew, which draws nothing without a renderer, until the CPU drawer";
const IMAGES =
  "decodes PNG, GIF or JPEG images, which the player does with the browser's decoders (bitmap/images.ts): node has none";
const SOUND =
  "waits for a sound's end: node has no audio host (browserAudioHost needs AudioContext), so the sound never ends";

/** The traced cases node does not play as Chrome does, each with why. */
const NOT_IN_NODE: Record<string, string> = {
  "bitmap-placement": DRAWS,
  "bitmap-rects": DRAWS,
  "blend-nested-invert": DRAWS,
  "displacement-draw": DRAWS,
  "draw-erase": DRAWS,
  "draw-idle": DRAWS,
  "draw-objects": DRAWS,
  "draw-root-blend": DRAWS,
  "draw-scroll": DRAWS,
  "draw-triangles": DRAWS,
  "draw-triangles-culling": DRAWS,
  "filter-distances": DRAWS,
  "filter-masks": DRAWS,
  "filtered-colors": DRAWS,
  "hidden-render-groups": DRAWS,
  "hidden-strokes": DRAWS,
  "line-close": DRAWS,
  "line-close-probes": DRAWS,
  "line-order": DRAWS,
  "scale9-changes": DRAWS,
  "text-advanced-draw": DRAWS,
  "text-autosize-text-later": DRAWS,
  "three-d-mixed": DRAWS,
  "avm1-draw-erase": AVM1_DRAWS,
  "avm1-drawing-swf8": AVM1_DRAWS,
  "bitmap-encode-jpeg": IMAGES,
  "bitmap-symbols": IMAGES,
  "loader-image-alpha": IMAGES,
  "loader-image-formats": IMAGES,
  "loader-images": IMAGES,
  "avm1-sound-lockroot": SOUND,
};

const args = process.argv.slice(2);
const all = args.includes("--all");
const names = args.filter((a) => !a.startsWith("--"));
for (const name of [...Object.keys(NOT_IN_NODE), ...names]) {
  const c = cases.find((c) => c.name === name);
  if (!c || !traced(c)) {
    throw new Error(`${name}: no traced case of that name`);
  }
}

// As run.ts: a known gap runs only when named.
const chosen = cases.filter((c) =>
  names.length ? names.includes(c.name) : traced(c) && !c.gap && (all || !(c.name in NOT_IN_NODE)),
);
const { jobs } = buildJobs(chosen);

// As the page has it under SWF2ES_CHECKED (chrome.ts): the player checks its own shortcuts too.
if (process.env.SWF2ES_CHECKED) {
  Scripting.checkRounds = true;
  Scripting.checkPicks = true;
}

const codegenWasm = await WebAssembly.compile(
  readFileSync(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const libraries = libraryAbcs();
const QUALITIES = ["LOW", "MEDIUM", "HIGH", "BEST"];

/**
 * A case's fetch: the files served beside its SWF, asked for at its disk's
 * root as Flash played it from disk, answered with their bytes as the
 * page's server serves them; anything else as a path that server has no
 * file for.
 */
function caseFetch(job: CaseJob): FetchHost {
  return async (request, _signal, progress) => {
    const url = new URL(request.url);
    const bytes = url.protocol === "file:" ? job.files?.[url.pathname.slice(1)] : undefined;
    if (!bytes) {
      return { status: 404, headers: [["content-type", "text/plain"]], local: false, bytes: null };
    }

    const response = new Response(bytes.slice(), {
      headers: { "content-length": String(bytes.length) },
    });
    const head = {
      status: 200,
      headers: [["content-length", String(bytes.length)]] as [string, string][],
      local: false,
    };
    return { ...head, bytes: await responseBytes(response, head, progress) };
  };
}

/** Sockets that never answer, as the page's are without a server's script. */
const silentSockets: SocketHost = { connect: () => ({ send() {}, close() {} }) };

let avm1Codegen: ReturnType<typeof createCodegen> | null = null;

/** What `job` traced in node, and what stopped it, if anything. */
async function play(job: CaseJob): Promise<{ trace: string[]; error: string | null }> {
  const trace: string[] = [];
  const uncaught: unknown[] = [];
  const stop = () => {
    if (uncaught.length > 0) {
      throw uncaught[0];
    }
  };
  // As the page has it: Flash played the SWF from disk, beside its files.
  const fileName = job.url?.split("/").pop();
  const fileUrl = fileName === undefined ? undefined : `file:///${fileName}`;
  let scripting: Scripting | null = null;
  try {
    const swf = readSwf(job.swf);
    if (playsAvm2(swf)) {
      const s: Scripting = new Scripting(await createCodegen(codegenWasm), {
        ...scriptingOptions(job.swf, trace, uncaught, () => s, fileUrl, job.air ?? false),
        air: job.air,
        apiVersion: job.apiVersion,
        swfVersion: swf.header.version,
        realTime: null,
        fetch: caseFetch(job),
        workerHost: nodeWorkerHost({ codegen: codegenWasm }),
      });
      scripting = s;
      await s.loadLibraries(job.air ? [...libraries, airLibrary] : libraries);
    }

    let avm1: Avm1 | null = null;
    if (playsAvm1(swf)) {
      avm1Codegen ??= createCodegen(codegenWasm);
      avm1 = new Avm1(await avm1Codegen, {
        ...avm1Options(job.swf, trace, uncaught, fileName),
        fetch: caseFetch(job),
        socket: silentSockets,
        navigate: null,
      });
    }

    const player = new Player(job.swf, scripting, avm1);
    player.quality = QUALITIES[["low", "medium", "high", "best"].indexOf(job.quality ?? "high")];
    await player.start();
    stop();
    await playFrames(player, scripting, job.frames, stop, () => player.undrawn());
    return { trace, error: null };
  } catch (e) {
    return { trace, error: describe(e, scripting) };
  }
}

/** Whether the trace comparison fails `got` against its reference changed on purpose, each way. */
function catchesChanges(name: string, got: string[]): boolean {
  const expected = traceLines(name);
  const middle = expected.length >> 1;
  const changed = [
    expected.map((line, i) => (i === middle ? `${line} (changed)` : line)),
    expected.slice(0, -1),
    [...expected, "(added)"],
  ];
  return changed.every(
    (lines) => lines.join("\n") === expected.join("\n") || traceMismatch(lines, got) !== null,
  );
}

let failed = 0;
for (const job of jobs) {
  const { trace, error } = await play(job);
  const problems: string[] = [];
  if (error) {
    problems.push(error);
  }

  const mismatch = traceMismatch(traceLines(job.name), trace);
  if (mismatch) {
    problems.push(mismatch);
  } else if (!catchesChanges(job.name, trace)) {
    problems.push("its reference, changed on purpose, still passes: the comparison is broken");
  }

  if (problems.length) {
    failed++;
    console.log(`FAIL ${job.name}\n  ${problems.join("\n  ")}`);
  } else if (job.name in NOT_IN_NODE) {
    console.log(`${job.name} passes in node: take it off NOT_IN_NODE`);
  }
}

console.log(`${jobs.length - failed} of ${jobs.length} cases traced as Flash traced them, in node`);
// Workers' threads and the player's timers may still hold the process.
process.exit(failed ? 1 : 0);
