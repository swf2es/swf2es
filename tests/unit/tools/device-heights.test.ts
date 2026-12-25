// The player's table of device fonts' line heights is what
// tools/device-heights.ts makes of the measurements beside it, and gives
// each of them back.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { flashHeights } from "../../../packages/player/dist/text/device-heights.js";
import { measured, parse, table } from "../../../tools/device-heights.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

test("the table is what the measurements give", () => {
  const [path, text] = table();
  assert.equal(
    readFileSync(`${root}${path}`, "utf8"),
    text,
    `${path} is stale: run node tools/device-heights.ts --update`,
  );
});

test("the table gives every height measured", () => {
  const fonts = measured();
  assert.ok(fonts.size >= 15);
  for (const [font, styles] of fonts) {
    for (const [style, heights] of styles.entries()) {
      const read = heights.map((_, i) => {
        const line = flashHeights(font, i + 1, (style & 1) !== 0, (style & 2) !== 0);
        return [line?.ascent, line?.descent];
      });
      assert.deepEqual(read, heights, `${font}, style ${style}`);
    }
  }
});

test("a probe's output is read among other lines, and refused where it is not whole", () => {
  const sizes = Array.from({ length: 127 }, (_, i) => `${i + 1}+${i >> 2}`).join(" ");
  const lines = (last = "as bold", series = sizes) =>
    [
      "Warning: valueOf is not a function",
      "font|Some Font|listed",
      `heights|Some Font|regular|${series}`,
      `heights|Some Font|bold|${sizes.replace("1+0 ", "0+1 ")}`,
      "heights|Some Font|italic|as regular",
      `heights|Some Font|bold italic|${last}`,
      "chinese|Some Font|12=12+3",
      "font|Another|missing",
      "end",
    ].join("\r\n");
  const fonts = parse(lines(), "test");
  assert.deepEqual([...fonts.keys()], ["some font"]);
  const [regular, bold, italic, both] = fonts.get("some font") ?? [];
  assert.deepEqual(regular[11], [12, 2]);
  assert.deepEqual(bold[0], [0, 1]);
  assert.equal(italic, regular);
  assert.equal(both, bold);

  assert.throws(() => parse(lines("as underlined"), "test"), /not before it/);
  assert.throws(
    () => parse(lines("as bold", sizes.slice(0, sizes.lastIndexOf(" "))), "test"),
    /126 sizes, not 127/,
  );
  assert.throws(() => parse(lines("as bold", `${sizes}+1=160`), "test"), /not an ascent/);
  assert.throws(() => parse(lines().split("heights|Some Font|bold i")[0], "test"), /3 styles/);
  assert.throws(() => parse(lines().replace("|italic|", "|bold|"), "test"), /its style belongs/);
});
