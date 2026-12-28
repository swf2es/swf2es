import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attributesOf,
  cssLength,
  flashAttributes,
  isFlash,
  isOutermostFlash,
} from "../../../packages/web/dist/tags.js";

type Tag = Parameters<typeof isFlash>[0];

/** As much of an element as tags.ts reads, its fallbacks its children alone. */
function element(
  localName: string,
  attributes: Record<string, string> = {},
  children: Tag[] = [],
): Tag {
  const made = {
    localName,
    children,
    parentElement: null,
    getAttribute: (name: string) => attributes[name] ?? null,
    querySelectorAll: () => children.filter((child) => /^(object|embed)$/.test(child.localName)),
    closest: () => made,
  } as unknown as Tag;
  for (const child of children) {
    Object.assign(child, { parentElement: made });
  }

  return made;
}

const param = (name: string, value: string) => element("param", { name, value });

test("a Flash tag is known by its type, its ActiveX class or its movie", () => {
  for (const [tag, flash] of [
    [element("embed", { type: " Application/X-Shockwave-Flash " }), true],
    [element("embed", { src: "movie.SWF?v=1#top" }), true],
    [element("embed", { src: "movie.svg", type: "image/svg+xml" }), false],
    [element("embed"), false],
    [element("object", { type: "application/futuresplash" }), true],
    [element("object", { classid: "clsid:D27CDB6E-AE6D-11cf-96B8-444553540000" }), true],
    [element("object", { classid: "clsid:CFCDAA03-8BE4-11cf-B84B-0020AFBBCCFA" }), false],
    [element("object", { data: "movie.swf" }), true],
    [element("object", { data: "page.html?next=movie.swf" }), false],
    [element("object", {}, [param("Movie", "movie.swf")]), true],
    [element("object", {}, [param("quality", "high"), param("src", "movie.swf")]), true],
    [element("object", {}, [param("movie", "clip.mov")]), false],
    // Only an <object> or <embed> is one, whatever it names.
    [element("a", { type: "application/x-shockwave-flash", src: "movie.swf" }), false],
    [element("swf2es-player", { src: "movie.swf" }), false],
  ] as const) {
    assert.equal(isFlash(tag), flash, `${tag.localName} ${tag.getAttribute("type")}`);
  }
});

test("a tag tells the player's attributes, the outer of nested ones first", () => {
  const embed = element("embed", {
    src: "inner.swf",
    type: "application/x-shockwave-flash",
    quality: "low",
    allownetworking: "none",
    onclick: "x()",
  });
  const object = element("object", { data: "data.swf", width: "550", id: "a", wmode: "opaque" }, [
    param("Movie", "outer.swf"),
    param("FlashVars", "a=1"),
    param("allowScriptAccess", "never"),
    param("quality", "high"),
    param("quality", "best"),
    param("unknown", "1"),
    embed,
  ]);
  assert.deepEqual(Object.fromEntries(flashAttributes(object)), {
    src: "outer.swf",
    flashvars: "a=1",
    wmode: "opaque",
    allowscriptaccess: "never",
    allownetworking: "none",
    quality: "high",
    id: "a",
    width: "550",
  });
  assert.equal(isOutermostFlash(object), true);
  assert.equal(isOutermostFlash(embed), false, "the <object>'s fallback");
  assert.equal(isOutermostFlash(element("embed", { src: "a.swf" })), true);
  // One that names its movie in an attribute that is not an <embed>'s.
  assert.equal(attributesOf([element("embed", { data: "a.swf" })]).has("src"), false);
});

test("Ruffle's elements tell what the tags they stand for do", () => {
  const told = (tag: Tag) => Object.fromEntries(attributesOf([tag]));
  for (const name of ["ruffle-embed", "ruffle-embed-2"]) {
    assert.deepEqual(told(element(name, { src: "a.swf", base: "." })), { src: "a.swf", base: "." });
  }

  for (const name of ["ruffle-object", "ruffle-object-1"]) {
    const tag = element(name, { data: "a.swf" }, [param("allowNetworking", "internal")]);
    assert.deepEqual(told(tag), { src: "a.swf", allownetworking: "internal" });
  }
});

test("cssLength accepts valid CSS values and rejects rule or declaration separators", () => {
  assert.equal(cssLength("550"), "550px");
  assert.equal(cssLength(" 12.5 "), "12.5px");
  assert.equal(cssLength("100%"), "100%");
  assert.equal(cssLength("auto"), "auto");
  assert.equal(cssLength("calc(100% - 20px)"), "calc(100% - 20px)");
  assert.equal(cssLength("min(100%, 800px)"), "min(100%, 800px)");
  assert.equal(cssLength("max(200px, 50%)"), "max(200px, 50%)");
  assert.equal(cssLength("clamp(200px, 50vw, 800px)"), "clamp(200px, 50vw, 800px)");
  assert.equal(cssLength("var(--w, 400px)"), "var(--w, 400px)");
  assert.equal(cssLength("50dvw"), "50dvw");
  assert.equal(cssLength(""), null);
  assert.equal(cssLength("   "), null);
  assert.equal(cssLength(null), null);
  assert.equal(cssLength("100px; background: red"), null);
  assert.equal(cssLength("100px} :host { background: red"), null);
  assert.equal(cssLength("100px\nbackground: red"), null);
});
