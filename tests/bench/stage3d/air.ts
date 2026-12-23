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
  /** Whether Direct3D drew on the CPU, as in a container without a GPU. */
  software: boolean;
}

/** What nvidia-smi says of where adl draws, as AIR names no GPU, only a version of Direct3D. */
function whichGpu(): string {
  const { stdout } = spawnSync("nvidia-smi", { encoding: "utf8", timeout: 5000 });
  return /adl(64)?\.exe/.test(stdout ?? "")
    ? ", on the NVIDIA GPU, as nvidia-smi lists it"
    : ", on what GPU is not known, as nvidia-smi does not list it";
}

/** Play `swf` until it traces `done`, in a window of its own that closes then, or for `timeout` ms. */
export async function runAir(
  swf: Uint8Array,
  dir: string,
  done: string,
  timeout: number,
): Promise<AirRun> {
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
  let gpu = "";
  try {
    await new Promise<void>((ended) => {
      const timer = setTimeout(ended, timeout);
      const finish = () => {
        clearTimeout(timer);
        ended();
      };
      child.stderr.setEncoding("utf8").on("data", (text: string) => {
        output += text;
        // Once its first scene is drawn, whose time is the first it gives.
        if (!adl.image && !gpu && output.includes("time: ")) {
          gpu = whichGpu();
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
    adl: `${describeAdl(adl)}${gpu}`,
    software: adl.image !== null && !process.env.SWF2ES_FLASH_GPU,
  };
}
