import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { playerNatives } from "../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/** What setting method to each of `values` gives: the method read back, or the error's number. */
async function methods(air: boolean, values: (string | null)[]): Promise<(string | number)[]> {
  const scripting = new Scripting(await createCodegen(wasm), { air });
  const key = "flash.net::URLRequest#";
  const natives = playerNatives(scripting);
  const get = natives[`${key}get:method`](scripting.rt);
  const set = natives[`${key}flash.net:URLRequest::setMethod`](scripting.rt);
  const request = {} as avm2.AsObject;
  return values.map((value) => {
    set.call(request, "GET");
    try {
      set.call(request, value);
    } catch (error) {
      assert.equal(get.call(request), "GET");
      return Number(/#(\d+)/.exec((error as Error).message)?.[1]);
    }

    return get.call(request) as string;
  });
}

// As Flash Player 32's projector and adl answered each.
const asked = ["get", "POST", "Get", "PUT", "delete", "HEAD", "PATCH", "x-y", "", " ", "a/b", null];

test("Flash Player's URLRequest.method takes GET and POST in one case alone", async () => {
  assert.deepEqual(await methods(false, asked), [
    "get",
    "POST",
    ...[2008, 2008, 2008, 2008, 2008, 2008],
    ...[2004, 2004, 2004, 2007],
  ]);
});

test("AIR's takes any HTTP method", async () => {
  assert.deepEqual(await methods(true, asked), [
    ...["get", "POST", "Get", "PUT", "delete", "HEAD", "PATCH", "x-y"],
    ...[2004, 2004, 2004, 2007],
  ]);
});
