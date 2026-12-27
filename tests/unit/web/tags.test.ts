import assert from "node:assert/strict";
import { test } from "node:test";
import { isFlash } from "../../../packages/web/dist/tags.js";

type Tag = Parameters<typeof isFlash>[0];

/** As much of an element as isFlash reads. */
function element(
  localName: string,
  attributes: Record<string, string> = {},
  children: Tag[] = [],
): Tag {
  return {
    localName,
    children,
    getAttribute: (name: string) => attributes[name] ?? null,
  } as unknown as Tag;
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
