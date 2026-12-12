import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import {
  builtinLibrary,
  playerglobalLibrary,
} from "../../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../../packages/player/dist/scripting.js";

test("group edits refuse cycles and read deep or shared content without expanding it", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(new URL(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const s = new Scripting(await createCodegen(wasm));
  await s.loadLibraries([builtinLibrary, playerglobalLibrary]);
  const rt = s.rt;
  const cls = rt.classNamed("flash.text.engine::GroupElement");
  const vector = rt.applyType(rt.classNamed("__AS3__.vec::Vector"), [
    rt.classNamed("flash.text.engine::ContentElement"),
  ]);
  const list = (...items: avm2.Value[]) => {
    const v = vector.$it.instance();
    v.$a = items;
    return v;
  };
  const group = (...items: avm2.Value[]) => rt.construct(cls, list(...items));
  const set = (g: avm2.Value, v: avm2.Value) => rt.callProperty(g, rt.publicName("setElements"), v);
  const ungroup = (g: avm2.Value) => rt.callProperty(g, rt.publicName("ungroupElements"), 0);
  const invalid = (e: unknown) => rt.toString(e as avm2.Value).includes("#2004");

  const child = group();
  const parent = group(child);
  assert.throws(() => set(child, list(child)), invalid);
  assert.throws(() => set(child, list(parent)), invalid);
  // Clearing with setElements leaves the parent link in place.
  set(parent, null);
  assert.throws(() => set(child, list(parent)), invalid);

  // The detached group has a downward link but no matching upward one.
  const leaf = group();
  const view = group(leaf);
  const owner = group(view);
  ungroup(owner);
  assert.throws(() => set(leaf, list(view)), invalid);
  assert.equal(rt.getProperty(leaf, rt.publicName("elementCount")), 0);

  const graphic = rt.allocate(rt.classNamed("flash.text.engine::GraphicElement"));
  const graphics = group(graphic);
  assert.equal(rt.getProperty(graphics, rt.publicName("rawText")), "\ufdef");
  rt.setProperty(graphic, rt.publicName("graphic"), null);
  assert.equal(rt.getProperty(graphics, rt.publicName("rawText")), "\ufdef");

  const text = rt.construct(rt.classNamed("flash.text.engine::TextElement"), "");
  let nested = text;
  for (let i = 0; i < 12000; i++) {
    nested = group(nested);
  }

  assert.equal(rt.getProperty(nested, rt.publicName("text")), "");
  // Each pair now exposes the same subtree twice. Walking every path
  // would visit the empty text 2^32 times.
  for (let i = 0; i < 32; i++) {
    const shared = group(nested);
    const outer = group(shared);
    ungroup(outer);
    nested = group(shared, outer);
  }

  assert.equal(rt.getProperty(nested, rt.publicName("rawText")), "");
  rt.setProperty(text, rt.publicName("text"), "x");
  const root = group(nested);
  assert.equal(rt.callProperty(root, rt.publicName("getElementAtCharIndex"), 0x7fffffff), nested);

  const end = group();
  rt.callProperty(root, rt.publicName("replaceElements"), 1, 1, list(end));
  rt.construct(rt.classNamed("flash.text.engine::TextBlock"), root);
  assert.equal(rt.getProperty(end, rt.publicName("textBlockBeginIndex")), 0x7fffffff);
});
