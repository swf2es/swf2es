// TextFormat's own limits, and Vectors through AMF as a player writes them
// (Flash Player 32 and AIR alike).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";
import { qualifiedClassName } from "../../../../../../packages/runtime/dist/avm2/natives/object.js";
import { libraryAbcs } from "../../../../../player/libraries.ts";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

async function runtime() {
  const s = new Scripting(await createCodegen(wasm));
  await s.loadLibraries(libraryAbcs());
  const rt = s.rt;
  return {
    rt,
    make: (name: string, ...args: avm2.Value[]) =>
      rt.construct(rt.classNamed(name), ...args) as avm2.AsObject,
    get: (o: avm2.AsObject, name: string) => rt.getProperty(o, rt.publicName(name)),
    set: (o: avm2.AsObject, name: string, value: avm2.Value) =>
      rt.setProperty(o, rt.publicName(name), value),
    call: (o: avm2.AsObject, name: string, ...args: avm2.Value[]) =>
      rt.callProperty(o, rt.publicName(name), ...args),
  };
}

test("a TextFormat keeps 64 characters of a font's name, and no number past an int", async () => {
  const { make, get, set } = await runtime();
  const long = "0123456789".repeat(7);
  const format = make("flash.text::TextFormat", long);
  assert.equal(get(format, "font"), long.slice(0, 64));
  set(format, "font", `${long}x`);
  assert.equal(get(format, "font"), long.slice(0, 64));

  const least = -2147483648;
  for (const [size, kept] of [
    [2147483647, 2147483647],
    [2147483647.5, least],
    [2147483648, least],
    [4294967297, least],
    [1e20, least],
    [-2147483648, least],
    [-2147483649, least],
    [Number.NaN, least],
    [2.5, 2],
    [-3.5, -4],
  ]) {
    set(format, "size", size);
    assert.equal(get(format, "size"), kept, `size ${size}`);
  }
});

test("AMF names no class for a Vector of anything, which reads as one of Object", async () => {
  const { rt, make, get, set, call } = await runtime();
  const vector = rt.construct(rt.resolve(rt.vector(null))) as avm2.AsObject;
  const bytes = make("flash.utils::ByteArray");
  call(bytes, "writeObject", vector);
  const length = get(bytes, "length") as number;
  set(bytes, "position", 0);
  const written = Array.from({ length }, () => call(bytes, "readUnsignedByte"));
  assert.deepEqual(written, [16, 1, 0, 1]);

  set(bytes, "position", 0);
  const back = call(bytes, "readObject");
  assert.equal(qualifiedClassName(rt, back), "__AS3__.vec::Vector.<Object>");
});
