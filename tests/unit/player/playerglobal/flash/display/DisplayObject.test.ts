// flash.display.DisplayObject's hitTestPoint and hitTestObject by bounds,
// as Flash Player 32's projector answers.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../../../oracle/oracle.ts";
import { Player } from "../../../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";
import { libraryAbcs } from "../../../../../player/libraries.ts";
import { compiler } from "../../../../../player/scripts.ts";
import * as w from "../../../../../swf-writer.ts";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../../../out/player-display-object/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

type Edges = [x0: number, y0: number, x1: number, y1: number];
interface Place {
  x?: number;
  y?: number;
  scaleX?: number;
  scaleY?: number;
  rotation?: number;
  width?: number;
  height?: number;
}

/** An AS3 movie of `version`, 200 by 200, of the code of `abc` if any, whose document class is Main. */
const as3Movie = (version: number, abc?: Uint8Array): Uint8Array =>
  w.swf({
    version,
    width: 200,
    height: 200,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      ...(abc ? [w.doAbc(abc, "Main"), w.symbolClass([[0, "Main"]])] : []),
      w.showFrame(),
      w.end(),
    ],
  });

/** An empty AS3 movie of `version`, and what the tests ask of its objects as AS3 does. */
async function stageOf(version: number) {
  const s = new Scripting(await createCodegen(wasm), { audio: null, realTime: null });
  await s.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(as3Movie(version), s);
  await player.start();
  const rt = s.rt;
  const call = (o: unknown, name: string, ...args: unknown[]) =>
    rt.callProperty(o, rt.publicName(name), ...args);
  const place = (o: avm2.AsObject, at: Place) => {
    for (const [name, value] of Object.entries(at)) {
      rt.setProperty(o, rt.publicName(name), value);
    }

    return o;
  };
  const sprite = (at: Place = {}) =>
    place(rt.construct(rt.classNamed("flash.display::Sprite")) as avm2.AsObject, at);
  const box = ([x0, y0, x1, y1]: Edges, at: Place = {}) => {
    const o = sprite(at);
    const graphics = rt.getProperty(o, rt.publicName("graphics"));
    call(graphics, "beginFill", 0);
    call(graphics, "drawRect", x0, y0, x1 - x0, y1 - y0);
    return o;
  };
  const hits = (o: avm2.AsObject, x: number, y: number) => {
    const range = (down: boolean) => {
      const hit: number[] = [];
      for (let i = -400; i < 400; i++) {
        const at = ((down ? y : x) * 20 + i) / 20;
        if (call(o, "hitTestPoint", down ? x : at, down ? at : y)) {
          hit.push(at);
        }
      }

      return hit.length === 0 ? "none" : `${hit[0]} to ${hit[hit.length - 1]}`;
    };
    return `${range(false)}, ${range(true)}`;
  };
  return { s, player, root: player.root.object as avm2.AsObject, call, place, sprite, box, hits };
}

test("hitTestPoint by bounds takes the box on the stage, in whole pixels from SWF 11 on", async () => {
  const answers = async (version: number) => {
    const { player, root, call, place, sprite, box, hits } = await stageOf(version);
    const add = (o: avm2.AsObject, on = root) => call(on, "addChild", o) as avm2.AsObject;
    const lines = [
      hits(add(box([100.85, 50.9, 110.15, 60.95])), 105, 55),
      hits(add(box([-110.85, -60.9, -100.15, -50.95])), -105, -55),
      hits(add(box([0, 0, 10, 10], { x: 100.35, y: 50.95, scaleX: 1.3, rotation: 31 })), 104, 58),
    ];
    // A child of two moved parents, and off the display list.
    const top = sprite({ x: 60.6, y: 40.35, scaleX: 1.1 });
    const child = add(box([0.55, 0.55, 10.4, 10.85], { x: 30.6, y: 10.35, scaleX: 0.9 }), top);
    lines.push(hits(child, 99, 56), hits(add(top), 99, 56));
    // Nothing wide, it is its line all the same.
    lines.push(hits(add(box([100, 50, 110, 60], { x: 105, scaleX: 0 })), 105, 55));

    // The point goes with the main root, what is off the list does not.
    const on = add(box([100, 50, 120, 70]));
    const off = box([100, 50, 120, 70]);
    place(root, { x: 40, y: -20, scaleX: 1.5, rotation: 20 });
    lines.push(hits(on, 110, 60), hits(off, 62, 51));
    player.destroy();
    return lines;
  };

  const exact = [
    "100.85 to 110.15, 50.9 to 60.95",
    "-110.85 to -100.15, -60.9 to -50.95",
    "95.2 to 111.5, 50.95 to 66.2",
    "94.8 to 104.55, 51.25 to 61.55",
    "94.8 to 104.55, 51.25 to 61.55",
    "105 to 105, 50 to 60",
    "97.55 to 122.4, 44.55 to 75.45",
    "54.95 to 69.1, 40.65 to 61.95",
  ];
  const whole = [
    "100 to 110, 51 to 61",
    "-110 to -100, -61 to -51",
    "95 to 111, 51 to 66",
    "94 to 104, 51 to 61",
    "94 to 104, 51 to 61",
    "105 to 105, 50 to 60",
    "97.55 to 122.4, 44.25 to 75.1",
    "54.95 to 69.1, 40.65 to 61.95",
  ];
  assert.deepEqual(await answers(10), exact, "SWF 10");
  assert.deepEqual(await answers(11), whole, "SWF 11");
});

test("a box by bounds joins the corners of all an object holds, each through its whole matrix", async () => {
  // Flash Player 32's projector, SWF 10 and 15: not a turned child's box turned again.
  const answers = async (version: number) => {
    const { s, player, root, call, place, sprite, box, hits } = await stageOf(version);
    const { rt } = s;
    const make = (name: string, ...args: unknown[]) =>
      rt.construct(rt.classNamed(name), ...args) as avm2.AsObject;
    const add = (o: avm2.AsObject, on = root) => call(on, "addChild", o) as avm2.AsObject;

    const a = add(sprite({ x: 100, y: 100, rotation: 45 }));
    const b = add(box([0, 0, 20, 10], { rotation: 45 }), a);
    const lines = [hits(a, 95, 110), hits(b, 95, 110)];

    const body = add(sprite({ x: 100.35, y: 100.6, rotation: 37 }));
    add(box([-3, -4, 3, 6], { x: -5.05, y: 1.7, rotation: 200 }), body);
    const limb = add(box([-2, 0, 2, 10], { x: 4.3, y: -2.15, rotation: 71 }), body);
    add(box([-1, 0, 1, 7], { y: 10, rotation: -48 }), limb);
    lines.push(hits(body, 100, 100));

    // A Bitmap goes by whole pixels in any SWF, one of no pixels is a point; what holds it does not.
    const holder = add(sprite({ x: 1.25, y: 0.3 }));
    const pixels = make("flash.display::BitmapData", 10, 10);
    const bitmap = add(
      place(make("flash.display::Bitmap", pixels), { x: 20.35, y: 30.85 }),
      holder,
    );
    const none = add(place(make("flash.display::Bitmap", null), { x: 40.6, y: 50.35 }));
    lines.push(hits(bitmap, 25, 35), hits(holder, 25, 35), hits(none, 40, 50));

    // In 3D, by what its plane shows.
    const flat = add(sprite({ x: 120, y: 120 }));
    const turned = add(box([-8, -8, 8, 8]), flat);
    rt.setProperty(turned, rt.publicName("rotationY"), 50);
    rt.setProperty(turned, rt.publicName("z"), 40);
    lines.push(hits(flat, 120, 120), hits(turned, 120, 120));

    // Scrolled, the scroll's size where the object is, not what the scroll shows moved.
    const outer = add(sprite({ x: 10.35, y: 5.6 }));
    const scrolled = add(box([0, 0, 90, 90], { x: 50, y: 50, scaleX: 1.37, scaleY: 1.37 }), outer);
    const scroll = make("flash.geom::Rectangle", 3.3, 2.7, 13.45, 9.6);
    rt.setProperty(scrolled, rt.publicName("scrollRect"), scroll);
    player.tick();
    lines.push(hits(scrolled, 65, 60), hits(outer, 65, 60));
    place(scrolled, { rotation: 30 });
    lines.push(hits(scrolled, 65, 60), hits(outer, 65, 60));
    player.destroy();
    return lines;
  };

  assert.deepEqual(
    await answers(10),
    [
      "90 to 100, 100 to 120",
      "90 to 100, 100 to 120",
      "89.05 to 105.7, 93.1 to 103.6",
      "21 to 31, 31 to 41",
      "21.6 to 31.6, 31.15 to 41.15",
      "40 to 40, 50 to 50",
      "112 to 122, 109 to 124",
      "112 to 122, 109 to 124",
      "60.35 to 79.55, 55.6 to 67.95",
      "60.35 to 79.55, 55.6 to 67.95",
      "54.2 to 76.95, 55.6 to 75.85",
      "54.2 to 76.95, 55.6 to 75.85",
    ],
    "SWF 10",
  );
  assert.deepEqual(
    await answers(15),
    [
      "90 to 100, 100 to 120",
      "90 to 100, 100 to 120",
      "89 to 105, 93 to 103",
      "21 to 31, 31 to 41",
      "21 to 31, 31 to 41",
      "40 to 40, 50 to 50",
      "112 to 122, 109 to 124",
      "112 to 122, 109 to 124",
      "60 to 79, 55 to 67",
      "60 to 79, 55 to 67",
      "54 to 76, 55 to 75",
      "54 to 76, 55 to 75",
    ],
    "SWF 15",
  );
});

test("an object's box by bounds follows all that moves or changes it between two tests", async () => {
  // Flash Player 32's projector, SWF 10; each line a container's box and its first child's.
  const { s, player, root, call, place, sprite, box, hits } = await stageOf(10);
  const add = (on: avm2.AsObject, o: avm2.AsObject) => call(on, "addChild", o) as avm2.AsObject;
  const graphics = (o: avm2.AsObject) => s.rt.getProperty(o, s.rt.publicName("graphics"));
  const lines: string[] = [];
  const show = (a: avm2.AsObject, b: avm2.AsObject, x: number, y: number) =>
    lines.push(hits(a, x, y), hits(b, x, y));

  const o = add(root, sprite({ x: 60, y: 60 }));
  const c = add(o, box([0, 0, 10, 10]));
  show(o, c, 65, 65);
  place(c, { x: 2.25 });
  show(o, c, 65, 65);
  place(o, { rotation: 45 });
  show(o, c, 60, 65);
  place(c, { rotation: 45 });
  show(o, c, 60, 65);
  call(graphics(c), "drawRect", 0, 0, 16, 4);
  show(o, c, 60, 65);
  const e = add(o, box([-3, -3, 3, 3]));
  show(o, c, 60, 65);
  call(o, "removeChild", c);
  show(o, c, 60, 60);
  lines.push(hits(c, 5, 5));
  const other = add(root, sprite({ x: 1.25, y: 0.3, scaleX: 0.5 }));
  add(other, o);
  show(o, e, 31, 60);
  place(other, { x: 4.25 });
  show(o, e, 34, 60);
  call(graphics(e), "clear");
  show(o, e, 34, 60);
  player.destroy();

  assert.deepEqual(lines, [
    ...["60 to 70, 60 to 70", "60 to 70, 60 to 70"],
    ...["62.25 to 72.25, 60 to 70", "62.25 to 72.25, 60 to 70"],
    ...["54.55 to 68.65, 61.6 to 75.75", "54.55 to 68.65, 61.6 to 75.75"],
    ...["51.6 to 61.6, 61.6 to 71.6", "51.6 to 61.6, 61.6 to 71.6"],
    ...["51.6 to 61.6, 61.6 to 77.6", "51.6 to 61.6, 61.6 to 77.6"],
    ...["51.6 to 64.25, 55.75 to 77.6", "51.6 to 61.6, 61.6 to 77.6"],
    ...["55.75 to 64.25, 55.75 to 64.25", "none, none"],
    "-4.8 to 13.55, 0 to 18.4",
    ...["29.15 to 33.35, 56.05 to 64.55", "29.15 to 33.35, 56.05 to 64.55"],
    ...["32.15 to 36.35, 56.05 to 64.55", "32.15 to 36.35, 56.05 to 64.55"],
    ...["none, none", "none, none"],
  ]);
});

test("a text field's box by bounds follows its autoSize, set after a test", async () => {
  const { s, player, root, call, place, sprite, hits } = await stageOf(10);
  const field = () => {
    const holder = call(root, "addChild", sprite({ x: 60, y: 60 })) as avm2.AsObject;
    const text = s.rt.construct(s.rt.classNamed("flash.text::TextField")) as avm2.AsObject;
    place(text, { width: 5, height: 5 });
    s.rt.setProperty(text, s.rt.publicName("text"), "Text");
    call(holder, "addChild", text);
    return { holder, text };
  };
  const { holder, text } = field();
  const other = field();
  assert.equal(hits(holder, 62, 62), "60 to 65, 60 to 65");
  assert.equal(hits(text, 62, 62), "60 to 65, 60 to 65");

  for (const o of [text, other.text]) {
    s.rt.setProperty(o, s.rt.publicName("autoSize"), "left");
  }

  // The fit is put off until something asks: these are asked first of the one tested before.
  const fitted = [hits(holder, 62, 62), hits(text, 62, 62)];
  assert.notEqual(fitted[0], "60 to 65, 60 to 65");
  assert.deepEqual(fitted, [hits(other.holder, 62, 62), hits(other.text, 62, 62)]);
  player.destroy();
});

test("hitTestObject touches by boxes in whole pixels from SWF 11 on, each by its own SWF", async () => {
  const pairs: [right: number, left: number][] = [
    [110, 110],
    [110, 110.05],
    [110.85, 110.9],
    [110.9, 110.95],
    [110.85, 111],
    [110.9, 111],
    [110.9, 111.85],
    [110.9, 111.9],
  ];
  for (const [version, expected] of [
    [10, "10000000"],
    [11, "11010110"],
  ] as const) {
    const { player, call, box } = await stageOf(version);
    const touching = pairs.map(([right, left]) =>
      call(box([100, 100, right, 110]), "hitTestObject", box([left, 100, 125, 110])) ? 1 : 0,
    );
    assert.equal(touching.join(""), expected, `SWF ${version}`);
    player.destroy();
  }

  // Of two SWFs, what is in a loaded one's timeline is its own.
  for (const [main, loaded] of [
    [10, 11],
    [11, 10],
  ]) {
    const { s, player, root, call, box } = await stageOf(main);
    const loader = s.rt.construct(s.rt.classNamed("flash.display::Loader")) as avm2.AsObject;
    const bytes = s.rt.construct(s.rt.classNamed("flash.utils::ByteArray")) as avm2.AsObject;
    for (const byte of as3Movie(loaded)) {
      call(bytes, "writeByte", byte);
    }

    call(loader, "loadBytes", bytes);
    call(root, "addChild", loader);
    await s.loads.settled();
    player.tick();
    const content = s.rt.getProperty(loader, s.rt.publicName("content")) as avm2.AsObject;
    const holding = (o: avm2.AsObject, edges: Edges) => call(o, "addChild", box(edges));
    const own = holding(root, [100.5, 50, 110.95, 60]);
    const other = holding(content, [100.5, 50, 110.95, 60]);
    assert.deepEqual(
      [own, other].map((o) => call(o, "hitTestPoint", 100, 55)),
      [main === 11, loaded === 11],
    );
    const right = holding(content, [111, 50, 125, 60]);
    const right2 = holding(root, [111, 50, 125, 60]);
    assert.deepEqual(
      [call(own, "hitTestObject", right), call(right2, "hitTestObject", other)],
      [main === 11, loaded === 11],
    );
    player.destroy();
  }
});

test("an object of no timeline goes by the code running, its stack read only where the rules part", {
  skip,
}, async () => {
  const source = `package {
  import flash.display.*;
  public class Main extends MovieClip {
    public function point(o:DisplayObject, x:Number, y:Number):Boolean { return o.hitTestPoint(x, y); }
    public function object(o:DisplayObject, by:DisplayObject):Boolean { return o.hitTestObject(by); }
  }
}`;
  const abc = compiler(out)("Main", source);
  for (const [main, loaded] of [
    [10, 11],
    [11, 10],
  ]) {
    const { s, player, root, call, box } = await stageOf(main);
    const own = call(root, "addChild", box([100.5, 50, 110.95, 60])) as avm2.AsObject;
    const loader = s.rt.construct(s.rt.classNamed("flash.display::Loader")) as avm2.AsObject;
    const bytes = s.rt.construct(s.rt.classNamed("flash.utils::ByteArray")) as avm2.AsObject;
    for (const byte of as3Movie(loaded, abc)) {
      call(bytes, "writeByte", byte);
    }

    call(loader, "loadBytes", bytes);
    await s.loads.settled();
    player.tick();
    const content = s.rt.getProperty(loader, s.rt.publicName("content")) as avm2.AsObject;

    let reads = 0;
    const runsBefore = s.code.runsBefore.bind(s.code);
    s.code.runsBefore = (version) => {
      reads++;
      return runsBefore(version);
    };
    const loose = box([100.5, 50, 110.35, 60]);
    const whole = loaded === 11;
    const cases: [asked: string, o: avm2.AsObject, by: unknown[], hit: boolean, read: number][] = [
      ["point", loose, [105, 55], true, 0],
      ["point", loose, [300, 55], false, 0],
      ["point", loose, [100, 55], whole, 1],
      ["point", loose, [110.3, 55], !whole, 1],
      ["object", loose, [box([105, 50, 125, 60])], true, 0],
      ["object", loose, [box([300, 50, 325, 60])], false, 0],
      ["object", loose, [box([110.6, 50, 125, 60])], whole, 1],
      // The main timeline's, whoever asks.
      ["point", own, [100, 55], !whole, 0],
    ];
    for (const [i, [asked, o, by, hit, read]] of cases.entries()) {
      reads = 0;
      const answer = call(content, asked, o, ...by);
      assert.deepEqual([answer, reads], [hit, read], `case ${i} in SWF ${main}`);
    }

    player.destroy();
  }
});
