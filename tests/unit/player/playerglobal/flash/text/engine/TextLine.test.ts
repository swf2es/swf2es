import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createCodegen } from "@swf2es/codegen";
import {
  builtinLibrary,
  playerglobalLibrary,
} from "../../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../../packages/player/dist/scripting.js";

async function runtime() {
  const wasm = await WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const s = new Scripting(await createCodegen(wasm));
  await s.loadLibraries([builtinLibrary, playerglobalLibrary]);
  return s.rt;
}

test("a removal callback can release the line before the one being recreated", async () => {
  const rt = await runtime();
  const format = rt.construct(rt.classNamed("flash.text.engine::ElementFormat"));
  const text = rt.construct(rt.classNamed("flash.text.engine::TextElement"), "a\nb\nc", format);
  const block = rt.construct(rt.classNamed("flash.text.engine::TextBlock"), text);
  const create = rt.publicName("createTextLine");
  const release = rt.publicName("releaseLines");
  const first = rt.callProperty(block, create);
  const middle = rt.callProperty(block, create, first);
  const last = rt.callProperty(block, create, middle);
  const child = rt.construct(rt.classNamed("flash.display::Sprite"));
  rt.callProperty(last, rt.publicName("addChild"), child);
  rt.callProperty(child, rt.publicName("addEventListener"), "removed", {
    $f: () => rt.callProperty(block, release, middle, middle),
  });

  rt.callProperty(block, rt.publicName("recreateTextLine"), last, middle);
  assert.ok(rt.getProperty(first, rt.publicName("nextLine")) === last);
  assert.equal(rt.getProperty(last, rt.publicName("validity")), "valid");
  rt.callProperty(block, release, first, first);
  assert.ok(rt.getProperty(block, rt.publicName("firstInvalidLine")) === last);
  assert.equal(rt.getProperty(last, rt.publicName("validity")), "invalid");
});

test("a graphic assigned its own holder reports #2024 after detaching the old child", async () => {
  const rt = await runtime();
  const child = rt.construct(rt.classNamed("flash.display::Sprite"));
  const element = rt.construct(rt.classNamed("flash.text.engine::GraphicElement"), child);
  const holder = rt.getProperty(child, rt.publicName("parent"));
  const graphic = rt.publicName("graphic");
  assert.throws(
    () => rt.setProperty(element, graphic, holder),
    (error) => rt.toString(error).includes("#2024"),
  );
  assert.ok(rt.getProperty(element, graphic) === holder);
  assert.equal(rt.getProperty(child, rt.publicName("parent")), null);
});
