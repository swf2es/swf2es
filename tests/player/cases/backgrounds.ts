// The player's cases of opaque backgrounds (cases.ts): what
// DisplayObject.opaqueBackground fills, of what box, set by AS3, by AVM1 and
// by the timeline, on the stage and in BitmapData.draw.
import * as w from "../../swf-writer.ts";
import type { Compile } from "../scripts.ts";
import { as1, bare, type PlayerCase, probeFont, rectPath } from "./common.ts";

const GREEN = 0xff00ff00;
const BLUE = 0xff0000ff;

/** Two red squares, a quarter each of one of `size` pixels, whose recorded bounds are `bounds` twips. */
const checks = (id: number, size: number, bounds = [0, size * 20, 0, size * 20]) =>
  w.shape({
    id,
    bounds: bounds as [number, number, number, number],
    fills: [0xff0000],
    paths: [
      { fill1: 1, commands: rectPath(0, 0, size / 2, size / 2) },
      { fill1: 1, commands: rectPath(size / 2, size / 2, size / 2, size / 2) },
    ],
  });

/** The place of cell `i`, ten in a row, 30 pixels apart. */
const cell = (i: number, dx = 0) => ({
  tx: ((i % 10) * 30 + 5 + dx) * 20,
  ty: (Math.floor(i / 10) * 30 + 5) * 20,
});

// Backgrounds given by PlaceObject3, in a SWF of `version`: Flash reads them
// where the root SWF's is 11 or later (scripts/OpaquePlaced.as traces its
// three frames as they loop, then goes back). Row 1: opaque ones, whatever their alpha, but none at 0; on
// what is a sprite, a text, an edit text, a button, a morph at its start and
// at its middle, and bounds recorded larger. Row 2: with a colour transform,
// a blend, a turn, hidden, cached, of an empty sprite, of a timeline's mask,
// of what it masks, and one below another. Row 3: a new colour, a first one,
// one kept through a move, through another character, and taken away.
function opaquePlaced(version: number) {
  return (abc: Uint8Array): Uint8Array => {
    let depth = 0;
    const put = (character: number, extra: Omit<Partial<w.PlaceSpec>, "depth"> = {}) => {
      const matrix = { ...cell(depth), ...extra.matrix };
      depth++;
      return w.place({
        depth,
        character,
        name: `c${depth}`,
        opaqueBackground: GREEN,
        ...extra,
        matrix,
      });
    };
    const move = (at: number, extra: Omit<Partial<w.PlaceSpec>, "depth">) =>
      w.place({ depth: at, move: true, ...extra });
    const first = [
      put(1),
      put(1, { opaqueBackground: 0x0100ff00 }),
      put(1, { opaqueBackground: 0x0000ff00 }),
      put(4),
      put(5),
      put(6),
      put(7),
      put(8, { ratio: 0 }),
      put(8, { ratio: 32768 }),
      put(3),
      put(1, { colorTransform: { mult: [1, 1, 1, 0.5] } }),
      put(1, { blendMode: 8 }),
      put(1, {
        matrix: { a: 0.8, b: 0.6, c: -0.6, d: 0.8, tx: cell(12, 8).tx, ty: cell(12).ty - 60 },
      }),
      put(1, { visible: false }),
      put(1, { cacheAsBitmap: true }),
      put(9),
      put(1, { clipDepth: 18 }),
      put(2, { opaqueBackground: BLUE }),
      put(1),
      put(1, { opaqueBackground: BLUE, matrix: cell(18, 10) }),
      put(1),
      put(1, { opaqueBackground: undefined }),
      put(1),
      put(1),
      put(1),
    ];
    return w.swf({
      version,
      width: 300,
      height: 95,
      frameRate: 24,
      frameCount: 3,
      tags: [
        w.fileAttributes(true),
        w.backgroundColor(0xffffff),
        checks(1, 20),
        checks(2, 24),
        checks(3, 16, [0, 400, 0, 500]),
        w.sprite(4, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
        probeFont(10),
        w.staticText({
          id: 5,
          bounds: [0, 400, 0, 300],
          records: [{ font: 10, height: 300, color: 0xcc, x: 0, y: 250, glyphs: [[1, 400]] }],
        }),
        w.editText(6, "", 400, 300),
        w.button2(7, 1),
        w.morphShape({
          id: 8,
          startBounds: [0, 200, 0, 200],
          endBounds: [0, 500, 0, 300],
          fills: [{ start: 0x40ff0000, end: 0x40ff0000 }],
          lines: [],
          start: [{ fill0: 1, commands: rectPath(0, 0, 10, 10) }],
          end: [rectPath(0, 0, 25, 15)],
        }),
        w.sprite(9, 1, [w.showFrame(), w.end()]),
        w.doAbc(abc, "OpaquePlaced"),
        w.symbolClass([[0, "OpaquePlaced"]]),
        ...first,
        w.showFrame(),
        move(21, { opaqueBackground: BLUE }),
        move(22, { opaqueBackground: GREEN }),
        move(23, { matrix: cell(22, 3) }),
        move(24, { character: 2 }),
        move(25, { opaqueBackground: 0 }),
        w.showFrame(),
        move(21, { opaqueBackground: 0 }),
        move(25, { opaqueBackground: BLUE }),
        w.showFrame(),
        w.end(),
      ],
    });
  };
}

/** scripts/OpaqueLoaded.as, with the SWF of version 10 it loads as LoadedOpaque. */
function opaqueLoaded(compile: Compile): Uint8Array {
  const loaded = w.swf({
    version: 10,
    width: 30,
    height: 30,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      checks(1, 20),
      w.place({ depth: 1, character: 1, opaqueBackground: GREEN, matrix: cell(0) }),
      w.showFrame(),
      w.end(),
    ],
  });
  return w.swf({
    version: 32,
    width: 30,
    height: 30,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.binaryData(1, loaded),
      w.doAbc(
        compile(
          "LoadedOpaque",
          "package { import flash.utils.ByteArray; public class LoadedOpaque extends ByteArray {} }",
        ),
        "LoadedOpaque",
      ),
      w.doAbc(compile("OpaqueLoaded"), "OpaqueLoaded"),
      w.symbolClass([
        [0, "OpaqueLoaded"],
        [1, "LoadedOpaque"],
      ]),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// MovieClip.opaqueBackground in a SWF of `version`, which has it from 8 on:
// what it reads after each value, who has it, what it draws, whether the
// timeline still moves the clip it was set on (in SWF 8 alone), and whether
// hitTest finds it.
function avm1Opaque(version: number): Uint8Array {
  const source = `
function show(label, o) { trace(label + " " + o.opaqueBackground + " " + typeof o.opaqueBackground); }
show("unset", c0); show("root", _root); show("button", b0); show("text", t0);
trace("own " + c0.hasOwnProperty("opaqueBackground") + " proto " + MovieClip.prototype.hasOwnProperty("opaqueBackground"));
var names = ""; for (var k in MovieClip.prototype) { if (k == "opaqueBackground") { names += k; } } trace("listed '" + names + "'");
var i = 0;
var object = {}; object.valueOf = function () { trace("valueOf"); return 0xff00; };
function put(label, value) { var c = _root["c" + i]; i++; c.opaqueBackground = 0xff; c.opaqueBackground = value; show(label, c); }
put("green", 0x00ff00); put("0x1200ff00", 0x1200ff00); put("-1", -1); put("null", null); put("undefined", undefined);
put("'0x00ff00'", "0x00ff00"); put("'abc'", "abc"); put("NaN", 0 / 0); put("true", true); put("1.9", 1.9);
put("{}", object); put("''", ""); put("2^32", 0x100000000 + 0xff00); put("Infinity", 1 / 0); put("0", 0);
c15.opaqueBackground = 0xff00; delete c15.opaqueBackground; show("deleted", c15);
c16.opaqueBackground = 0xff00; c16._alpha = 50;
c17.opaqueBackground = 0xff00; c17.blendMode = "add";
c18.opaqueBackground = 0xff00; c18._rotation = 90;
c19.opaqueBackground = 0xff00;
c20.createEmptyMovieClip("e", 1); c20.e.opaqueBackground = 0xff; show("empty", c20.e);
b0.opaqueBackground = 0xff00; show("button", b0); t0.opaqueBackground = 0xff00; show("text", t0);
trace("hit " + c0.hitTest(20, 8, true) + " " + c0.hitTest(20, 8, false) + " " + c0.hitTest(7, 7, true));
trace("cached " + c0.cacheAsBitmap);`;
  return w.swf({
    version,
    width: 300,
    height: 95,
    frameRate: 24,
    frameCount: 2,
    tags: [
      ...(version >= 8 ? [w.fileAttributes(false)] : []),
      w.backgroundColor(0xffffff),
      checks(1, 20),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.button2(3, 1),
      w.editText(4, "", 400, 300),
      ...Array.from({ length: 21 }, (_, i) =>
        w.place({ depth: i + 1, character: 2, name: `c${i}`, matrix: cell(i) }),
      ),
      w.place({ depth: 30, character: 3, name: "b0", matrix: cell(21) }),
      w.place({ depth: 31, character: 4, name: "t0", matrix: cell(22) }),
      as1(source, version),
      w.showFrame(),
      w.place({ depth: 20, move: true, matrix: cell(29) }),
      as1("stop();", version),
      w.showFrame(),
      w.end(),
    ],
  });
}

export const backgroundCases: PlayerCase[] = [
  {
    // What an opaque background covers and is covered by: in alphas, blends, filters, masks and three dimensions.
    name: "opaque-backgrounds",
    swf: (abc) => bare(abc, 1, "OpaqueBackgrounds", 400, 240),
    script: "OpaqueBackgrounds",
    frames: 4,
    capture: [1, 2, 3, 4],
    tolerance: 40,
    maxOutliers: 0,
  },
  {
    // The box it fills, to the pixel.
    name: "opaque-boxes",
    swf: (abc) => bare(abc, 1, "OpaqueBoxes", 400, 280),
    script: "OpaqueBoxes",
    frames: 1,
    capture: [1],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "opaque-draws",
    swf: (abc) => bare(abc, 1, "OpaqueDraws", 400, 200),
    script: "OpaqueDraws",
    frames: 2,
    capture: [2],
    tolerance: 40,
    maxOutliers: 0,
  },
  {
    // What it reads after each value, and the bounds and hits it leaves as they were.
    name: "opaque-values",
    swf: (abc) => bare(abc, 2, "OpaqueValues"),
    script: "OpaqueValues",
    frames: 3,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "opaque-placed",
    swf: opaquePlaced(11),
    script: "OpaquePlaced",
    frames: 9,
    capture: [1, 2, 3, 4, 5],
    tolerance: 48,
    maxOutliers: 0,
  },
  {
    // As the root, of a version that gives none.
    name: "opaque-placed-swf10",
    swf: opaquePlaced(10),
    script: "OpaquePlaced",
    frames: 9,
    capture: [],
    root: true,
    air: true,
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "opaque-loaded",
    build: opaqueLoaded,
    frames: 3,
    capture: [3],
    tolerance: 40,
    maxOutliers: 0,
  },
  ...[7, 8, 9].map(
    (version): PlayerCase => ({
      name: `avm1-opaque-background-swf${version}`,
      swf: avm1Opaque(version),
      traced: true,
      frames: 2,
      // Frame 1 is taken before its actions in Flash.
      capture: [2],
      tolerance: 40,
      maxOutliers: 0,
    }),
  ),
];
