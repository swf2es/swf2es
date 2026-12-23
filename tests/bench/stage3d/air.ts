// Runs a Stage3D benchmark in AIR: as an application of its own, whose
// content the SWF is, in a window drawn on by the GPU (`renderMode` direct),
// which the oracle's harness is not (oracle/flash.ts). adl is the one the
// oracles take (oracle/air-tools.ts): SWF2ES_ADL's, on the host's display,
// or the container's, which draws on the CPU unless SWF2ES_FLASH_GPU names
// a GPU's render node.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { describeAdl, readyAirTool } from "../../../oracle/air-tools.ts";

/**
 * The application's descriptor, for a SWF beside it. Its namespace is AIR
 * 33.1's, so that every AIR since HARMAN's first reads it, and its content's
 * SWF version is not above that one's.
 */
export function airDescriptor(content: string, id: string): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<application xmlns="http://ns.adobe.com/air/application/33.1">
  <id>${id}</id>
  <filename>${id}</filename>
  <versionNumber>1.0.0</versionNumber>
  <initialWindow>
    <content>${content}</content>
    <visible>true</visible>
    <width>1040</width>
    <height>807</height>
    <renderMode>direct</renderMode>
    <depthAndStencil>true</depthAndStencil>
  </initialWindow>
  <supportedProfiles>extendedDesktop</supportedProfiles>
</application>
`;
}

export interface AirRun {
  lines: string[];
  /** The adl, and whether nvidia-smi saw it on an NVIDIA GPU, if it is the host's. */
  adl: string;
  /** Whether it drew on a GPU for certain: AIR's Direct3D does not say, on the CPU either. */
  onGpu: boolean;
}

/** Whether nvidia-smi lists adl among the programs that draw on the NVIDIA GPU. */
function onNvidia(): boolean {
  const { stdout } = spawnSync("nvidia-smi", { encoding: "utf8", timeout: 5000 });
  return /adl(64)?\.exe/.test(stdout ?? "");
}

/**
 * How long AIR may trace nothing, in ms: over twice what the slowest scene takes on the CPU. An
 * adl that dies under Wine leaves its launcher running, so its end does not tell.
 */
const SILENCE = 180_000;

/** Play `swf` until it traces `done`, in a window of its own that closes then. */
export async function runAir(swf: Uint8Array, dir: string, done: string): Promise<AirRun> {
  const adl = readyAirTool("adl");
  // AIR runs one instance of an application id at a time.
  const id = `swf2es-stage3d-${process.pid}-${Date.now()}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/${id}.swf`, swf);
  writeFileSync(`${dir}/${id}.xml`, airDescriptor(`${id}.swf`, id));

  // The debugger slows AIR's JIT (oracle/flash.ts); traces come on stderr without it too.
  const child = spawn(adl.command, [...adl.args, "-nodebug", `${id}.xml`, ".", "--", "exit"], {
    cwd: dir,
    detached: true,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let output = "";
  let nvidia: boolean | null = null;
  try {
    await new Promise<void>((ended) => {
      const timer = setTimeout(ended, SILENCE);
      const finish = () => {
        clearTimeout(timer);
        ended();
      };
      child.stderr.setEncoding("utf8").on("data", (text: string) => {
        output += text;
        timer.refresh();
        // Once its first scene is drawn, whose time is the first it gives.
        if (!adl.image && nvidia === null && output.includes("time: ")) {
          nvidia = onNvidia();
        }
        if (output.includes(done)) {
          // A moment to close its window by itself.
          setTimeout(finish, 3000);
        }
      });
      child.once("error", finish);
      child.once("close", finish);
    });
  } finally {
    try {
      process.kill(-(child.pid as number), "SIGKILL");
    } catch {
      // Closed already.
    }

    rmSync(`${dir}/${id}.swf`, { force: true });
    rmSync(`${dir}/${id}.xml`, { force: true });
  }

  return {
    lines: output.split("\n").map((line) => line.replace(/\r+$/, "")),
    adl: `${describeAdl(adl)}${nvidia ? ", on the NVIDIA GPU" : ""}`,
    onGpu: adl.image ? Boolean(process.env.SWF2ES_FLASH_GPU) : nvidia === true,
  };
}
