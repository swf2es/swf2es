// What an AS3 script beside a test traces, played in node.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../oracle/oracle.ts";
import { Player } from "../../packages/player/dist/player.js";
import { Scripting } from "../../packages/player/dist/scripting.js";
import { libraryAbcs } from "../player/libraries.ts";
import { compileScripts } from "../player/scripts.ts";
import * as w from "../swf-writer.ts";

/** Why no script can be compiled here, or false. */
export const skip: string | false = (() => {
  try {
    containerEngine();
    return false;
  } catch (e) {
    return (e as Error).message;
  }
})();

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/**
 * The lines the document class `name`, of the .as beside `test` (a test's
 * import.meta.url), traces in a SWF of `version` as it is made, and its
 * first frame run with what the tags `placed` place, in a debugger's
 * player, whose errors have their texts.
 */
export async function as3Traces(
  test: string,
  name: string,
  version = 32,
  placed: Uint8Array[] = [],
): Promise<string[]> {
  const source = readFileSync(new URL(`./${name}.as`, test), "utf8");
  // Its own: node runs test files at once, and a compile writes its job list into `out`.
  const out = fileURLToPath(new URL(`./out/as3-${name}/`, import.meta.url));
  const [abc] = compileScripts([{ name, source }], out).values();
  const swf = w.swf({
    version,
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.doAbc(abc, name),
      w.symbolClass([[0, name]]),
      ...placed,
      w.showFrame(),
      w.end(),
    ],
  });

  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    debugger: true,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  await new Player(swf, scripting).start();
  return lines;
}
