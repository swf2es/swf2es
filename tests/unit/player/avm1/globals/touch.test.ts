// Which properties a script sets keep the timeline from moving what it set
// them on, each as Flash Player 32's projector has it.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as w from "../../../../swf-writer.ts";
import { actions, files, frames, playSwf, take } from "../network.ts";

const CLIP = w.sprite(1, 1, [w.showFrame(), w.end()]);

/** What Flash Player 8 brought, each set on `X`. */
const BROUGHT: [string, string][] = [
  ["blendMode", "X.blendMode = 3;"],
  ["blendMode null", "X.blendMode = null;"],
  ["filters", "X.filters = [];"],
  ["cacheAsBitmap", "X.cacheAsBitmap = false;"],
  ["scrollRect", "X.scrollRect = new flash.geom.Rectangle(0, 0, 5, 5);"],
  ["no scrollRect", "X.scrollRect = undefined;"],
  ["opaqueBackground", "X.opaqueBackground = 255;"],
  ["matrix", "X.transform.matrix = X.transform.matrix;"],
  ["colorTransform", "X.transform.colorTransform = X.transform.colorTransform;"],
  ["transform", "X.transform = X.transform;"],
];

const placed = (character: number, count: number) =>
  Array.from({ length: count }, (_, i) =>
    w.place({ depth: i + 1, character, name: `c${i}`, matrix: { tx: 0 } }),
  );
const moved = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    w.place({ depth: i + 1, move: true, matrix: { tx: 400 } }),
  );

/** What of `sets` keeps `character` of a SWF of `version` where it is, as the next frame moves it. */
async function kept(version: number, sets: [string, string][], character: Uint8Array) {
  const all = sets.map(([, set], i) => set.replaceAll("X", `c${i}`)).join("\n");
  const told = sets.map((_, i) => `trace(c${i}._x);`).join("\n");
  const played = await playSwf(
    frames(version, [
      [CLIP, character, ...placed(2, sets.length)],
      [actions(all, version)],
      moved(sets.length),
      [actions(`${told} stop();`, version)],
    ]),
  );
  for (let i = 0; i < 4; i++) {
    played.player.tick();
  }

  const xs = take(played);
  assert.equal(xs.length, sets.length);
  return sets.filter((_, i) => xs[i] === "0").map(([name]) => name);
}

test("what Flash Player 8 brought to a clip keeps the timeline from moving it from SWF 9 on", async () => {
  const others: [string, string][] = [
    ["_x", "X._x = 0;"],
    ["Color", "new Color(X).setRGB(255);"],
    ["no blendMode", "X.blendMode = 'none such';"],
    ["a scrollRect of no rectangle", "X.scrollRect = 5;"],
    ["_visible", "X._visible = true;"],
    ["nothing", ""],
  ];
  const clip = w.sprite(2, 1, [w.showFrame(), w.end()]);
  assert.deepEqual(await kept(8, [...BROUGHT, ...others], clip), ["_x", "Color"]);
  const names = BROUGHT.map(([name]) => name);
  assert.deepEqual(await kept(9, [...BROUGHT, ...others], clip), [...names, "_x", "Color"]);
});

test("a text field's filters keep the timeline from moving it from SWF 9 on", async () => {
  const field = w.editText(2, "", 200, 200);
  const sets: [string, string][] = [
    ["filters", "X.filters = [];"],
    ["nothing", ""],
  ];
  assert.deepEqual(await kept(8, sets, field), []);
  assert.deepEqual(await kept(9, sets, field), ["filters"]);
});

test("whether it does goes by the SWF the clip is of, or the one loaded into it, not by the code's", async () => {
  const n = BROUGHT.length;
  for (const root of [8, 9]) {
    for (const child of [8, 9]) {
      const set = (on: string) => BROUGHT.map(([, s]) => s.replaceAll("X", on)).join("\n");
      const each = BROUGHT.map(([, s], i) => s.replaceAll("X", `h.c${i}`)).join("\n");
      const told = BROUGHT.map((_, i) => `s += h.c${i}._x + " ";`).join("\n");
      const kid = frames(child, [
        [CLIP, ...placed(1, n), actions("stop();", child)],
        [...moved(n), actions("stop();", child)],
      ]);
      const played = await playSwf(
        frames(root, [
          [
            CLIP,
            w.place({ depth: 1, character: 1, name: "h" }),
            actions(`h.loadMovie("child.swf");`, root),
          ],
          // The load arrives over these.
          [],
          [],
          [],
          [actions(`${each}\n${set("h")}\nh.gotoAndStop(2);`, root)],
          moved(1),
          [actions(`s = ""; ${told} trace(s + h._x); stop();`, root)],
        ]),
        { fetch: files({ "child.swf": kid }) },
      );
      for (let i = 0; i < 7; i++) {
        await played.deliver();
        played.player.tick();
      }

      const x = child >= 9 ? "0" : "20";
      assert.deepEqual(
        take(played),
        [
          Array(n + 1)
            .fill(x)
            .join(" "),
        ],
        `${child} in ${root}`,
      );
    }
  }
});
