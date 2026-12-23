import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { playerNatives } from "../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/** What System.exit(3) throws under a host, or null. */
async function exit(options: ConstructorParameters<typeof Scripting>[1]): Promise<string | null> {
  const scripting = new Scripting(await createCodegen(wasm), options);
  try {
    playerNatives(scripting)["flash.system::System.exit"](scripting.rt).call(null, 3);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

// Flash Player 32's projector refuses a SWF it does not trust so, and adl every one.
test("System.exit is refused but where a host that is not AIR can end the player", async () => {
  const codes: number[] = [];
  const end = (code: number) => {
    codes.push(code);
  };
  assert.equal(await exit({}), "SecurityError: Error #2017");
  assert.equal(await exit({ air: true, exit: end }), "SecurityError: Error #2018");
  assert.deepEqual(codes, []);
  assert.equal(await exit({ exit: end }), null);
  assert.deepEqual(codes, [3]);
});
