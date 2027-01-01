// The references of a case that adl cannot play, from Flash Player's
// projector (oracle/projector.ts): H.264, on which adl in its container
// crashes. The projector counts no frames: its window, without the menu bar,
// is captured `seconds` after it opens, in place of the case's one frame.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FlashResult } from "../../oracle/flash.ts";
import { readSwf } from "../../packages/format/dist/index.js";
import { decodeImage, type NativeImage } from "../../packages/native/dist/image/index.js";
import { encodePng } from "./image.ts";
import type { CaseJob } from "./jobs.ts";

const projector = fileURLToPath(new URL("../../oracle/projector.ts", import.meta.url));

export function runProjector(job: CaseJob, seconds: number): FlashResult {
  const dir = fileURLToPath(new URL(`./out/projector/${job.name}/`, import.meta.url));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of Object.entries({ ...job.files, "main.swf": job.swf })) {
    writeFileSync(dir + name, bytes);
  }

  const { stdout } = spawnSync(
    process.execPath,
    [
      projector,
      "fp32-debug",
      `${dir}main.swf`,
      ...["--timeout", String(seconds + 3), "--capture", `${seconds}:${dir}window.png`],
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  const window = decodeImage(readFileSync(`${dir}window.png`), "png") as NativeImage;
  const { width } = window;
  const { frameSize } = readSwf(job.swf);
  const height = (frameSize.yMax - frameSize.yMin) / 20;
  const stage = { width, height, data: window.rgba.slice((window.height - height) * width * 4) };
  return {
    output: stdout.split(/\r?\n/).filter((line) => line && !line.startsWith("Warning: ")),
    errors: [],
    images: new Map([[job.capture[0], encodePng(stage)]]),
    incomplete: false,
  };
}
