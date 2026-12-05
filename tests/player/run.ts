// Plays the cases in cases.ts in the player, in headless Chrome, and checks
// their frames against Flash's in references/. Where a frame differs, its
// image, Flash's and their difference go to out/<case>/.
//
// A case marked `gap`, a known gap, is neither checked nor drawn unless
// named, though the default run still builds its SWF: named, it is checked
// and expected to fail, and one that passes is reported for its mark to
// come off.
//
// Flash runs everything at its root SWF's API version, and the oracle's
// harness is every case's root but a `root` case's: the player plays each
// case at the harness's version, a `root` case at its own, which Flash ran
// it at as the application's content, and the player takes from its
// header (apiVersion "root"). adl runs it in AIR's series, the page in
// Flash Player's unless the case is `air`.
//
//   node tests/player/run.ts [--shard i/n] [case...]   check (the i-th of n parts)
//   node tests/player/run.ts --update [case...]   draw the references again in Flash
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { plainFileName, runFlash } from "../../oracle/flash.ts";
import { isAs3, readSwf } from "../../packages/format/dist/index.js";
import { cases } from "./cases.ts";
import { runPlayer } from "./chrome.ts";
import { compareImages, decodePng, differenceImage, encodePng } from "./image.ts";
import { buildJobs, traced, traceLines, traceMismatch, traceReference } from "./jobs.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const args = process.argv.slice(2);
const update = args.includes("--update");
const shardAt = args.indexOf("--shard");
const [shard, shards] =
  shardAt < 0 ? [1, 1] : (args[shardAt + 1] ?? "").split("/").map((n) => Number(n || NaN));
if (!(Number.isInteger(shard) && Number.isInteger(shards) && shard >= 1 && shard <= shards)) {
  throw new Error(`--shard takes i/n, whole numbers with 1 <= i <= n, not ${args[shardAt + 1]}`);
}

const names = args.filter((a, i) => !a.startsWith("--") && (shardAt < 0 || i !== shardAt + 1));
// A case marked as a known gap runs only when named; left out, its SWF is
// still built, so that a gap case that no longer builds is noticed. Shards
// take every n-th case, which mixes slow and fast ones alike.
const chosen = cases
  .filter((c) => (names.length ? names.includes(c.name) : !c.gap))
  .filter((_, i) => i % shards === shard - 1);
const gaps = update || names.length || shard > 1 ? [] : cases.filter((c) => c.gap);
const reference = (name: string, frame: number) => `${here}references/${name}/frame-${frame}.png`;

const { jobs, scripts } = buildJobs(chosen, gaps);
/** Whether `swf` is an AVM1 SWF; one that does not read is not. */
const isAvm1 = (swf: Uint8Array): boolean => {
  try {
    return !isAs3(readSwf(swf));
  } catch {
    return false;
  }
};

if (update) {
  // The harness loads each SWF with a Loader, where an AVM1 SWF runs as an
  // AVM1Movie, whose first frame's traces adl prints only with its second:
  // it is given two frames at least.
  const results = await runFlash(
    jobs.map((job, i) => {
      const flash = chosen[i].flash;
      const swf =
        typeof flash === "function"
          ? flash(scripts.get(chosen[i].script ?? "") as Uint8Array)
          : (flash ?? job.swf);
      const frames = !job.root && isAvm1(swf) ? Math.max(job.frames, 2) : job.frames;
      return { ...job, swf, frames };
    }),
  );
  for (const [i, c] of chosen.entries()) {
    const r = results[i];
    if (r.incomplete) {
      console.log(`${c.name}: Flash did not finish`);
      process.exitCode = 1;
      continue;
    }

    rmSync(`${here}references/${c.name}`, { recursive: true, force: true });
    mkdirSync(`${here}references/${c.name}`, { recursive: true });
    for (const [frame, png] of r.images) {
      writeFileSync(reference(c.name, frame), png);
    }

    if (traced(c)) {
      writeFileSync(traceReference(c.name), `${r.output.join("\n")}\n`);
    }

    console.log(
      `${c.name}: ${r.images.size} frames${traced(c) ? `, ${r.output.length} lines traced` : ""}`,
    );
  }
} else {
  const files = `${here}out/files/`;
  for (const c of chosen) {
    if (c.files) {
      rmSync(`${files}${c.name}`, { recursive: true, force: true });
      mkdirSync(`${files}${c.name}`, { recursive: true });
      for (const [name, bytes] of Object.entries(c.files)) {
        writeFileSync(`${files}${c.name}/${plainFileName(name)}`, bytes);
      }
    }
  }

  const results = await runPlayer(jobs, { mounts: [["/files/", files]] });
  let failed = 0;
  for (const [i, c] of chosen.entries()) {
    const r = results[i];
    const problems: string[] = [];
    if (r.error) {
      problems.push(r.error);
    }

    rmSync(`${here}out/${c.name}`, { recursive: true, force: true });
    const traceDiffers = traced(c) ? traceMismatch(traceLines(c.name), r.trace) : null;
    if (traceDiffers) {
      problems.push(traceDiffers);
    }

    for (const frame of c.capture) {
      const actual = r.images.get(frame);
      if (!actual) {
        problems.push(`frame ${frame}: not drawn`);
        continue;
      }

      const expected = readFileSync(reference(c.name, frame));
      const a = decodePng(actual);
      const e = decodePng(expected);
      const d = compareImages(a, e, c.tolerance);
      if (d.outliers <= c.maxOutliers) {
        continue;
      }

      problems.push(
        d.sizeDiffers
          ? `frame ${frame}: ${a.width}×${a.height}, not ${e.width}×${e.height}`
          : `frame ${frame}: ${d.outliers} outliers (allowed ${c.maxOutliers}), max difference ${d.maxDifference}`,
      );
      const out = `${here}out/${c.name}`;
      mkdirSync(out, { recursive: true });
      writeFileSync(`${out}/frame-${frame}.png`, actual);
      writeFileSync(`${out}/frame-${frame}.flash.png`, expected);
      if (!d.sizeDiffers) {
        writeFileSync(`${out}/frame-${frame}.difference.png`, encodePng(differenceImage(a, e)));
      }
    }

    if (problems.length) {
      failed++;
      console.log(`FAIL ${c.name}\n  ${problems.join("\n  ")}`);
    } else if (c.gap) {
      console.log(`${c.name} draws as Flash does: its gap (${c.gap}) is closed, take the mark off`);
    }
  }

  console.log(`${chosen.length - failed} of ${chosen.length} cases as Flash drew them`);
  if (failed) {
    process.exitCode = 1;
  }
}
