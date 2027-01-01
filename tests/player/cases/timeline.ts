// The player's timeline cases (cases.ts): depths, loops, rewinds,
// gotos, scenes and labels, buttons, masks and the order of construction.
import { readFileSync } from "node:fs";
import * as w from "../../swf-writer.ts";
import type { Compile } from "../scripts.ts";
import { as1, bare, circlePath, loops, type PlayerCase, rectPath, square } from "./common.ts";

// Frame 1 puts blue under red; frame 2 takes red away and puts green at
// a depth between, then over.
const depths = w.swf({
  width: 200,
  height: 150,
  frameRate: 24,
  frameCount: 3,
  tags: [
    w.fileAttributes(true),
    w.backgroundColor(0xffffff),
    square(1, 0xff0000),
    square(2, 0x0000ff),
    square(3, 0x00ff00),
    w.place({ depth: 5, character: 1, matrix: { tx: 600, ty: 600 } }),
    w.place({ depth: 2, character: 2, matrix: { tx: 1000, ty: 1000 } }),
    w.showFrame(),
    w.remove(5),
    w.place({ depth: 3, character: 3, matrix: { tx: 1400, ty: 400 } }),
    w.showFrame(),
    w.place({ depth: 3, move: true, matrix: { tx: 1200, ty: 1200 } }),
    w.place({ depth: 1, character: 1, matrix: { tx: 200, ty: 200 } }),
    w.showFrame(),
    w.end(),
  ],
});

// Frame 1 places a square with no matrix and frame 2 moves it: when the
// root loops, Flash shows frame 3 as it showed frame 1, the square back at
// the origin, though frame 1's place says nothing about where.
function rewinds(as3: boolean): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(as3),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.place({ depth: 1, character: 1 }),
      w.showFrame(),
      w.place({ depth: 1, move: true, matrix: { tx: 1000, ty: 0 } }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Clips in clips, x and y in m, and n, whose frame 2 takes a child off and
// places two, the deeper first; and one of 5 frames, whose children change
// names and depths. For scripts/PlayheadEvents.as.
function playheadEvents(abc: Uint8Array): Uint8Array {
  const show = w.showFrame();
  const place = (depth: number, character: number, name: string) =>
    w.place({ depth, character, name });
  const level = (prefix: string, inner: Uint8Array[] = []) => [
    place(5, 1, `${prefix}gone`),
    ...inner,
    show,
    w.remove(5),
    place(9, 2, `${prefix}late`),
    place(1, 2, `${prefix}early`),
    show,
  ];
  return w.swf({
    version: 30,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 24,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 1, [show, w.end()]),
      w.sprite(2, 1, [place(4, 1, "in4"), place(2, 1, "in2"), show, w.end()]),
      w.sprite(3, 2, [...level("x"), w.end()]),
      w.sprite(4, 2, [...level("y"), w.end()]),
      w.sprite(5, 2, [...level("m", [place(7, 4, "y"), place(6, 3, "x")]), w.end()]),
      w.sprite(6, 2, [...level("n"), w.end()]),
      w.sprite(7, 5, [
        place(1, 1, "a"),
        place(2, 1, "b"),
        show,
        w.place({ depth: 2, move: true, name: "moved", matrix: { tx: 20, ty: 0 } }),
        w.remove(1),
        place(3, 1, "c"),
        place(1, 1, "d"),
        show,
        w.remove(2),
        show,
        place(2, 1, "e"),
        show,
        show,
        w.end(),
      ]),
      w.doAbc(abc),
      w.symbolClass([
        [0, "Main"],
        [1, "Kid"],
        [2, "Holder"],
        [7, "Named"],
      ]),
      ...level("r", [place(7, 6, "n"), place(6, 5, "m"), place(8, 7, "named")]),
      ...Array.from({ length: 22 }, () => show),
      w.end(),
    ],
  });
}

// A symbol of two frames, the second with another child, for scripts/AdvanceOrder.as.
function advanceOrder(abc: Uint8Array): Uint8Array {
  const show = w.showFrame();
  return w.swf({
    version: 30,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 1, [show, w.end()]),
      w.sprite(2, 1, [show, w.end()]),
      w.sprite(3, 2, [
        w.place({ depth: 1, character: 1, name: "kid" }),
        show,
        w.remove(1),
        w.place({ depth: 2, character: 2 }),
        show,
        w.end(),
      ]),
      w.doAbc(abc),
      w.symbolClass([
        [0, "Main"],
        [2, "Late"],
        [3, "Two"],
      ]),
      show,
      w.end(),
    ],
  });
}

// A root of 5 frames, and symbols of three frames and of one, for scripts/ClipsPlaying.as.
function clipsPlaying(abc: Uint8Array): Uint8Array {
  const show = w.showFrame();
  return w.swf({
    version: 30,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 5,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 3, [show, show, show, w.end()]),
      w.sprite(2, 1, [show, w.end()]),
      w.doAbc(abc),
      w.symbolClass([
        [0, "Main"],
        [1, "Three"],
        [2, "One"],
      ]),
      ...Array.from({ length: 5 }, () => show),
      w.end(),
    ],
  });
}

/** A SWF of the clips `symbols` name, whose frames are lists of tags, and a root of `frames`. */
function clipsOf(
  abc: Uint8Array,
  clips: [id: number, className: string | null, frames: Uint8Array[][]][],
  frames: Uint8Array[][],
  version = 30,
  characters: Uint8Array[] = [],
): Uint8Array {
  const shown = (list: Uint8Array[][]) => list.flatMap((tags) => [...tags, w.showFrame()]);
  return w.swf({
    version,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: frames.length,
    tags: [
      w.fileAttributes(true),
      ...characters,
      ...clips.map(([id, , list]) => w.sprite(id, list.length, [...shown(list), w.end()])),
      w.doAbc(abc),
      w.symbolClass([
        [0, "Main"],
        ...clips.flatMap(([id, name]): [number, string][] => (name ? [[id, name]] : [])),
      ]),
      ...shown(frames),
      w.end(),
    ],
  });
}

const named = (depth: number, character: number, name: string) =>
  w.place({ depth, character, name });

/** A clip in the over state of a button in a clip, and that clip in one of another's (StoppedStates.as). */
function stoppedStates(abc: Uint8Array): Uint8Array {
  const button = (id: number, over: number) =>
    w.button2Records(id, [
      { states: 0b0010, character: over },
      { states: 0b1000, character: 7 },
    ]);
  const holder = (id: number, held: number) =>
    w.sprite(id, 1, [w.place({ depth: 1, character: held }), w.showFrame(), w.end()]);
  return w.swf({
    version: 30,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 4, [w.showFrame(), w.showFrame(), w.showFrame(), w.showFrame(), w.end()]),
      w.sprite(7, 1, [w.showFrame(), w.end()]),
      button(2, 1),
      holder(3, 2),
      button(4, 3),
      holder(5, 4),
      w.doAbc(abc),
      w.symbolClass([
        [0, "Main"],
        [1, "Kid"],
        [3, "Holder"],
        [5, "Outer"],
        [7, "Last"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** Clips with tags after their last ShowFrame, without, and of no ShowFrame, on a root's second frame (PastLastFrame.as). */
function pastLastFrame(abc: Uint8Array, version: number): Uint8Array {
  const shown = (count: number) =>
    Array.from({ length: count }, (_, i) => [
      w.frameLabel(`on${i + 1}`),
      w.place({ depth: i + 1, character: 1 }),
      w.showFrame(),
    ]).flat();
  const label = w.frameLabel("past");
  const place = w.place({ depth: 9, character: 1 });
  const classes = ["Ended", "Trailing", "Labelled", "One", "None"];
  return w.swf({
    version,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.sprite(2, 3, [...shown(3), w.end()]),
      w.sprite(3, 3, [...shown(3), label, place, w.end()]),
      w.sprite(4, 3, [...shown(3), label, w.end()]),
      w.sprite(5, 1, [...shown(1), label, place, w.end()]),
      w.sprite(6, 3, [label, place, w.end()]),
      w.doAbc(abc),
      w.symbolClass([[0, "Main"], ...classes.map((name, i): [number, string] => [i + 2, name])]),
      w.showFrame(),
      ...classes.map((_, i) => w.place({ depth: i + 1, character: i + 2 })),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Three holders of a child each that goes elsewhere as it is told it is on the stage, one on
// their first frame, the last of its children, and one on their third.
function firstFrameMoved(abc: Uint8Array): Uint8Array {
  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, "Mover", [[]]],
      [3, "Holder", [[named(1, 1, "low"), named(2, 2, "mover")], [], [named(3, 2, "later")], []]],
    ],
    [[named(1, 3, "toStage"), named(2, 3, "toLayer"), named(3, 3, "off")]],
  );
}

// Children named as a method of MovieClip's, an accessor of Sprite's without a setter and one of
// the root's own whose setter throws at null, each a frame long, with others after them.
function nameClash(abc: Uint8Array): Uint8Array {
  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, null, Array.from({ length: 12 }, () => [])],
    ],
    [
      [named(9, 2, "ticker")],
      [named(1, 1, "play"), named(2, 1, "afterPlay")],
      [w.remove(1), w.remove(2), named(3, 1, "graphics"), named(4, 1, "afterGraphics")],
      [w.remove(3), w.remove(4), named(5, 1, "picky"), named(6, 1, "afterPicky")],
      [w.remove(5), w.remove(6)],
    ],
  );
}

/**
 * A button whose up and over states send themselves on as they are made,
 * and for scripts to make, a clip, a button whose up state sends itself on
 * as the button takes it, and one of three clips, one of which sends the
 * others on (ButtonStateRestart.as).
 */
function buttonStateRestart(abc: Uint8Array, version?: number): Uint8Array {
  const nine: Uint8Array[][] = Array.from({ length: 9 }, () => []);
  return clipsOf(
    abc,
    [
      [1, "Clip", nine],
      [2, "Goer", nine],
      [4, "Sent", nine],
      [6, "Row", nine],
    ],
    [
      [
        w.button2Records(5, [{ states: 1, character: 4 }]),
        w.button2Records(
          7,
          Array.from({ length: 3 }, () => ({ states: 1, character: 6 })),
        ),
        w.symbolClass([
          [5, "SentButton"],
          [7, "RowButton"],
        ]),
      ],
      [
        w.button2Records(3, [
          { states: 1, character: 2 },
          { states: 2, character: 2 },
        ]),
        named(1, 3, "placed"),
      ],
    ],
    version,
  );
}

/**
 * Clips that throw as they are made, and refuse a child's name, on the
 * root, on clips' first and later frames, in a button's states and made
 * by a script (ChildErrors.as).
 */
function childErrors(abc: Uint8Array): Uint8Array {
  const holder = [
    [named(1, 2, "a"), named(2, 2, "x1"), named(3, 2, "b")],
    [named(4, 2, "x2"), named(5, 2, "c")],
  ];
  const refused = [[named(1, 2, "d"), named(2, 2, "taken"), named(3, 2, "e")], [named(4, 2, "f")]];
  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, "Child", [[]]],
      [3, "Holder", holder],
      [4, "Before", [[named(1, 2, "g")], [named(2, 2, "h")]]],
      [5, "Refuses", refused],
      [6, "State", [[]]],
      [7, "NotShown", [[]]],
      [8, "Refuses", [[], refused[0]]],
    ],
    [
      [
        named(1, 2, "x0"),
        named(2, 3, "holder"),
        named(3, 4, "before"),
        named(4, 5, "refuses"),
        w.button2(10, 6),
        named(5, 10, "button"),
        named(6, 7, "notShown"),
        named(7, 8, "sent"),
        named(8, 2, "last"),
      ],
    ],
  );
}

/** Clips of four frames, named after what their second frame's script does as it throws (ScriptErrors.as). */
function scriptErrors(abc: Uint8Array): Uint8Array {
  const names = ["throws", "plays", "goes", "lands", "calls", "heard", "idle"];
  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, "Thrower", [[], [], [], []]],
    ],
    [names.map((name, i) => named(i + 1, 2, name)), []],
  );
}

/** Two clips of five frames, one with a third like them on its later frames (GotoNested.as). */
function gotoNested(abc: Uint8Array): Uint8Array {
  return clipsOf(
    abc,
    [
      [1, "Traced", [[], [], [], [], []]],
      [2, "Traced", [[], [named(1, 1, "inside")], [], [], []]],
    ],
    [[named(1, 2, "a"), named(2, 1, "b")]],
  );
}

/** Clips whose second frames place others, one of three and more on its third, one below it (GotoWhileMade.as). */
function gotoWhileMade(abc: Uint8Array): Uint8Array {
  const three = [named(1, 1, "one"), named(2, 1, "two"), named(3, 1, "three")];
  return clipsOf(
    abc,
    [
      [1, "Kid", [[]]],
      [2, null, [[], three, [named(4, 1, "four")]]],
      [3, null, [[], [named(1, 1, "other")]]],
    ],
    [[named(1, 3, "low"), named(2, 2, "a"), named(3, 3, "b")]],
  );
}

/** Three clips whose later frames place others, in a SWF of version 9 (GotoLater.as). */
function gotoLater(abc: Uint8Array): Uint8Array {
  const two = [named(1, 1, "one"), named(2, 1, "two")];
  return clipsOf(
    abc,
    [
      [1, "Kid", [[]]],
      [2, null, [[], two, [named(3, 1, "three")]]],
      [3, null, [[], [named(1, 1, "other")], []]],
      [4, null, [[], [named(1, 1, "under")]]],
    ],
    [[named(1, 4, "low"), named(2, 2, "a"), named(3, 3, "b")]],
    9,
  );
}

/** A clip whose places and moves name its children (ChildNames.as). */
function childNames(abc: Uint8Array, version: number): Uint8Array {
  const move = (name: string, character?: number) =>
    w.place({ depth: 1, move: true, name, character });
  const off = w.remove(1);
  return clipsOf(
    abc,
    [
      [2, "Kid", [[]]],
      [3, null, [[]]],
      [
        4,
        null,
        [
          [],
          [named(1, 2, "a")],
          [move("b")],
          [off, named(1, 2, "c")],
          [off],
          [named(1, 2, "d")],
          [off, named(1, 1, "e")],
          [move("f")],
          [off, named(1, 2, "g")],
          [move("h", 3)],
          [off, w.place({ depth: 1, character: 2 })],
          [move("i")],
        ],
      ],
    ],
    [[named(1, 4, "clip")]],
    version,
    [
      w.shape({
        id: 1,
        bounds: [0, 200, 0, 200],
        fills: [0xffff0000],
        paths: [
          {
            fill1: 1,
            commands: [
              { move: [0, 0] },
              { line: [200, 0] },
              { line: [200, 200] },
              { line: [0, 0] },
            ],
          },
        ],
      }),
    ],
  );
}

/** A root of three frames whose header says one, and clips whose headers are wrong too (FrameCounts.as). */
function frameCounts(abc: Uint8Array): Uint8Array {
  const shown = (count: number) =>
    Array.from({ length: count }, (_, i) => [
      w.place({ depth: i + 1, character: 1 }),
      w.showFrame(),
    ]).flat();
  return w.swf({
    version: 30,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.sprite(2, 2, [...shown(4), w.end()]),
      w.sprite(3, 0, [...shown(3), w.end()]),
      w.sprite(4, 6, [...shown(3), w.end()]),
      w.sprite(5, 0, [w.place({ depth: 1, character: 1 }), w.end()]),
      w.doAbc(abc),
      w.symbolClass([[0, "Main"]]),
      named(1, 2, "few"),
      named(2, 3, "zero"),
      named(3, 4, "many"),
      named(4, 5, "bare"),
      w.showFrame(),
      named(5, 1, "second"),
      w.showFrame(),
      named(6, 1, "third"),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** Clips that leave the display list as they are put there, on the first frame and later ones (SelfRemoved.as). */
function selfRemoved(abc: Uint8Array): Uint8Array {
  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, "Leaver", [[], [named(1, 1, "inside")], []]],
    ],
    [
      [named(1, 2, "made1")],
      [],
      [],
      [named(2, 2, "made2")],
      [],
      [],
      [named(3, 2, "added")],
      [],
      [],
      [named(4, 2, "addedToStage")],
      ...Array.from({ length: 12 }, () => []),
    ],
  );
}

// A button on frame 2 of a clip in all four states, another in two, and a Sprite in two: each of
// the clips holds one of its own, and the up and over states are of two characters or more.
function buttonStates(abc: Uint8Array, version: number): Uint8Array {
  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, "Kid", [[]]],
      [3, "First", [[named(1, 2, "kid")]]],
      [4, "Second", [[named(1, 2, "kid")]]],
      [5, "Plain", [[]]],
    ],
    [
      [],
      [
        w.button2Records(6, [
          { states: 15, character: 3 },
          { states: 3, character: 4 },
          { states: 5, character: 5 },
        ]),
        w.symbolClass([[6, "Button"]]),
        named(1, 6, "button"),
      ],
      [],
    ],
    version,
  );
}

// A button in each of four clips, a child after it, two of which throw as they are given it and one
// refuses it; and one on the root whose up and over states have a clip that puts itself elsewhere,
// the first with another.
function buttonMade(abc: Uint8Array): Uint8Array {
  const panel = [[named(1, 6, "button"), named(2, 5, "after")]];
  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, "Mover", [[]]],
      [5, "After", [[]]],
      [7, "Panel", panel],
      [8, "Sealed", panel],
    ],
    [
      [
        w.button2(6, 1),
        w.symbolClass([[6, "Button"]]),
        named(1, 7, "panel"),
        named(2, 7, "throws1"),
        named(3, 7, "throws2"),
        named(4, 8, "sealed"),
        w.button2Records(9, [
          { states: 3, character: 2 },
          { states: 5, character: 1 },
          { states: 8, character: 1 },
        ]),
        named(5, 9, "button"),
        named(6, 5, "last"),
      ],
      [],
    ],
  );
}

// A level that loops and one a script sends about: its door on the first frame and the last, a
// spark from the second to the third, which its fourth takes off.
function gotoListeners(abc: Uint8Array): Uint8Array {
  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, "Spark", [[], []]],
      [
        3,
        "Level",
        [
          [named(1, 1, "door1")],
          [w.remove(1), named(2, 2, "spark")],
          [],
          [w.remove(2)],
          [named(3, 1, "door5"), named(4, 2, "spark5")],
        ],
      ],
    ],
    [[named(1, 3, "loops"), named(2, 3, "sent")]],
  );
}

// In version 9: two clips of four frames, each holding another, about one that takes a child off
// on its second frame of four.
function gotoSitsOut(abc: Uint8Array): Uint8Array {
  const holds = [[w.place({ depth: 1, character: 1 })], [], [], []];
  return clipsOf(
    abc,
    [
      [1, null, [[], [], [], []]],
      [2, "Taken", [[]]],
      [3, null, holds],
      [4, null, [[w.place({ depth: 1, character: 2 })], [w.remove(1)], [], []]],
    ],
    [
      [
        w.place({ depth: 1, character: 3 }),
        w.place({ depth: 2, character: 4 }),
        w.place({ depth: 3, character: 3 }),
      ],
    ],
    9,
  );
}

// In version 9: a clip of ten frames for scripts/SentThenAdded.as to make, which holds one as long,
// and a clip of one frame from its fourth frame to its eighth.
function sentThenAdded(abc: Uint8Array): Uint8Array {
  const frames: Uint8Array[][] = Array.from({ length: 10 }, () => []);
  const holds = frames.slice();
  holds[0] = [w.place({ depth: 1, character: 2 })];
  holds[3] = [w.place({ depth: 2, character: 1 })];
  holds[8] = [w.remove(2)];

  return clipsOf(
    abc,
    [
      [1, null, [[]]],
      [2, null, frames],
      [3, "Clip", holds],
    ],
    [[]],
    9,
  );
}

// A root of 5 empty frames, for scripts/ScriptAgain.as.
function scriptAgain(abc: Uint8Array): Uint8Array {
  return w.swf({
    version: 30,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 5,
    tags: [
      w.fileAttributes(true),
      w.doAbc(abc),
      w.symbolClass([[0, "Main"]]),
      ...Array.from({ length: 5 }, () => w.showFrame()),
      w.end(),
    ],
  });
}

// A linked clip has a button whose up state is a clip. Constructing that
// button runs its state scripts before the linked clip finishes constructing.
function buttonFirstFrame(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 2, [w.showFrame(), w.showFrame(), w.end()]),
      w.tag(7, Uint8Array.of(2, 0, 0x0f, 1, 0, 1, 0, 0, 0, 0)),
      w.sprite(3, 1, [w.place({ depth: 1, character: 2 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "ButtonFirstFrame"),
      w.symbolClass([
        [0, "Main"],
        [1, "State"],
        [3, "Menu"],
      ]),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Kids b, a and c on a root of five frames, bound to
// scripts/LateScripts.as, in a SWF of version 10.
function lateScripts(abc: Uint8Array): Uint8Array {
  return w.swf({
    version: 10,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 5,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 2, [w.showFrame(), w.showFrame(), w.end()]),
      w.doAbc(abc, "LateScripts"),
      w.symbolClass([
        [0, "Main"],
        [1, "Kid"],
      ]),
      w.place({ depth: 1, character: 1, name: "b" }),
      w.place({ depth: 2, character: 1, name: "a" }),
      w.place({ depth: 3, character: 1, name: "c" }),
      ...Array.from({ length: 5 }, () => w.showFrame()),
      w.end(),
    ],
  });
}

// A root without an End tag holding sprites with and without one, and
// with headers that say more frames than their ShowFrame tags end, bound
// to scripts/EndTags.as.
function endTags(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 2, [w.showFrame(), w.showFrame()]),
      w.sprite(2, 3, [w.showFrame(), w.showFrame(), w.end()]),
      w.sprite(3, 3, [w.showFrame(), w.end()]),
      w.sprite(4, 2, [w.showFrame(), w.showFrame(), w.end()]),
      w.doAbc(abc, "EndTags"),
      w.symbolClass([[0, "Main"]]),
      w.place({ depth: 1, character: 1, name: "s1" }),
      w.place({ depth: 2, character: 2, name: "s2" }),
      w.place({ depth: 3, character: 3, name: "s3" }),
      w.place({ depth: 4, character: 4, name: "s4" }),
      w.showFrame(),
      w.showFrame(),
    ],
  });
}

// Clips p, a and q of four frames, the fourth placing a Kid, on a root
// whose second frame places a Clip d and third a Clip r, bound to
// scripts/LateScripts9.as, in a SWF of version 9.
function lateScripts9(abc: Uint8Array): Uint8Array {
  return w.swf({
    version: 9,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.sprite(2, 4, [
        w.showFrame(),
        w.showFrame(),
        w.showFrame(),
        w.place({ depth: 1, character: 1, name: "kid" }),
        w.showFrame(),
        w.end(),
      ]),
      w.doAbc(abc, "LateScripts9"),
      w.symbolClass([
        [0, "Main"],
        [1, "Kid"],
        [2, "Clip"],
      ]),
      w.place({ depth: 1, character: 2, name: "p" }),
      w.place({ depth: 2, character: 2, name: "a" }),
      w.place({ depth: 3, character: 2, name: "q" }),
      w.showFrame(),
      w.place({ depth: 4, character: 2, name: "d" }),
      w.showFrame(),
      w.place({ depth: 5, character: 2, name: "r" }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Clips a to e of three frames on a root of five, bound to
// scripts/LateQueue.as, in a SWF of `version`.
function lateQueue(version: number): (abc: Uint8Array) => Uint8Array {
  return (abc) =>
    w.swf({
      version,
      width: 100,
      height: 50,
      frameRate: 24,
      frameCount: 5,
      tags: [
        w.fileAttributes(true),
        w.sprite(1, 3, [w.showFrame(), w.showFrame(), w.showFrame(), w.end()]),
        w.doAbc(abc, "LateQueue"),
        w.symbolClass([
          [0, "Main"],
          [1, "Clip"],
        ]),
        ...["a", "b", "c", "d", "e"].map((name, i) =>
          w.place({ depth: i + 1, character: 1, name }),
        ),
        ...Array.from({ length: 5 }, () => w.showFrame()),
        w.end(),
      ],
    });
}

// A button whose up state is a scripted clip, in a clip the timeline places
// beside another, by a frame or by a frame script's goto, and in clips
// scripts make with `new`, from a listener and from a frame script, as
// Ruffle's frame_script_button_order makes one, and in one that registers
// its frame script before super(): which pending frame scripts the button's
// early frame runs, and whether the clip being constructed around it still
// runs its first frame's script.
function buttonFrameOrder(abc: Uint8Array): Uint8Array {
  // Up state the clip, the others a square, at depth 1 and with no matrix.
  const button = w.tag(7, Uint8Array.of(2, 0, 0x01, 1, 0, 1, 0, 0, 0x0e, 7, 0, 1, 0, 0, 0, 0));
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 8,
    tags: [
      w.fileAttributes(true),
      square(7, 0x3366cc),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      button,
      w.sprite(3, 1, [w.showFrame(), w.end()]),
      w.sprite(4, 1, [
        w.place({ depth: 1, character: 3 }),
        w.place({ depth: 2, character: 2 }),
        w.place({ depth: 3, character: 3 }),
        w.showFrame(),
        w.end(),
      ]),
      w.sprite(5, 1, [w.place({ depth: 1, character: 2 }), w.showFrame(), w.end()]),
      w.sprite(6, 1, [w.showFrame(), w.end()]),
      w.sprite(8, 1, [w.place({ depth: 1, character: 2 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "ButtonFrameOrder"),
      w.symbolClass([
        [0, "Main"],
        [1, "State"],
        [3, "Child"],
        [4, "Container"],
        [5, "Menu"],
        [6, "Other"],
        [8, "Early"],
      ]),
      w.showFrame(),
      w.place({ depth: 1, character: 3 }),
      w.place({ depth: 2, character: 4 }),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.place({ depth: 3, character: 4 }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// scripts/GotoPlaceFirst.as: frame 1's script goes to frame 3, which places
// a clip holding a button whose up state is a clip (its early frame
// broadcasts FRAME_CONSTRUCTED), then a named clip after it, which the
// root's listener looks for.
function gotoPlaceFirst(abc: Uint8Array): Uint8Array {
  // Up state the clip, the others a square, at depth 1 and with no matrix.
  const button = w.tag(7, Uint8Array.of(2, 0, 0x01, 1, 0, 1, 0, 0, 0x0e, 7, 0, 1, 0, 0, 0, 0));
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      square(7, 0x3366cc),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      button,
      w.sprite(3, 1, [w.place({ depth: 1, character: 2 }), w.showFrame(), w.end()]),
      w.sprite(4, 1, [w.showFrame(), w.end()]),
      w.doAbc(abc, "GotoPlaceFirst"),
      w.symbolClass([
        [0, "Main"],
        [1, "State"],
        [3, "Holder"],
        [4, "Setup"],
      ]),
      w.showFrame(),
      w.showFrame(),
      w.place({ depth: 1, character: 3, name: "holder" }),
      w.place({ depth: 2, character: 4, name: "setup" }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A four-frame root whose square moves each frame, with scripts/Goto.as:
// frame 2's script jumps to frame 4.
function gotos(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.doAbc(abc, "Goto"),
      w.symbolClass([[0, "Main"]]),
      w.place({ depth: 1, character: 1, matrix: { tx: 0, ty: 400 } }),
      w.showFrame(),
      w.place({ depth: 1, move: true, matrix: { tx: 800, ty: 400 } }),
      w.showFrame(),
      w.place({ depth: 1, move: true, matrix: { tx: 1600, ty: 400 } }),
      w.showFrame(),
      w.place({ depth: 1, move: true, matrix: { tx: 2400, ty: 400 } }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A root of two scenes, Intro (frames 1 and 2) and Main (3 to 5), with
// labels in its scene data, FrameLabel tags alike as Flash's authoring
// tool writes them, and one more FrameLabel on frame 5 the data leaves
// out; and a
// sprite labelled by FrameLabel tags alone; scripts/Scenes.as walks them.
function scenes(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 5,
    tags: [
      w.fileAttributes(true),
      w.sceneData(
        [
          [0, "Intro"],
          [2, "Main"],
        ],
        [
          [0, "start"],
          [1, "middle"],
          [3, "go"],
        ],
      ),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 4, [
        w.frameLabel("walk"),
        w.place({ depth: 1, character: 1 }),
        w.showFrame(),
        w.showFrame(),
        w.frameLabel("run"),
        w.showFrame(),
        w.showFrame(),
        w.end(),
      ]),
      w.doAbc(abc, "Scenes"),
      w.symbolClass([[0, "Main"]]),
      w.frameLabel("start"),
      w.place({ depth: 1, character: 2, name: "kid" }),
      w.showFrame(),
      w.frameLabel("middle"),
      w.showFrame(),
      w.showFrame(),
      w.frameLabel("go"),
      w.showFrame(),
      w.frameLabel("fl_a"),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A root labelled by FrameLabel tags alone, no scene data; scripts/FrameLabels.as reads it.
function frameLabels(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, "FrameLabels"),
      w.symbolClass([[0, "Main"]]),
      w.frameLabel("a"),
      w.showFrame(),
      w.showFrame(),
      w.frameLabel("b"),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

function frameLabelAliases(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 100,
    height: 100,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      w.doAbc(abc, "FrameLabelAliases"),
      w.symbolClass([[0, "Main"]]),
      w.frameLabel("initial"),
      w.showFrame(),
      w.frameLabel("first"),
      w.frameLabel("second"),
      w.frameLabel("repeat"),
      w.showFrame(),
      w.frameLabel("repeat"),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Bodies of ten frames, each holding a looping kid of four and another in a
// one-frame mid sprite, bound to the classes in scripts/GotoChildren.as that
// jump or stop in different ways, one unbound that never jumps, and a loop
// on the root.
function gotoChildren(abc: Uint8Array): Uint8Array {
  const body = (id: number) =>
    w.sprite(id, 10, [
      w.place({ depth: 1, character: 2, name: "kid" }),
      w.place({ depth: 2, character: 10, name: "mid" }),
      ...Array.from({ length: 10 }, () => w.showFrame()),
      w.end(),
    ]);
  return w.swf({
    version: 9,
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 12,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 4, [
        w.place({ depth: 1, character: 1 }),
        w.showFrame(),
        w.showFrame(),
        w.showFrame(),
        w.showFrame(),
        w.end(),
      ]),
      w.sprite(10, 1, [w.place({ depth: 1, character: 2, name: "kid" }), w.showFrame(), w.end()]),
      body(3),
      body(4),
      body(5),
      body(6),
      body(7),
      body(8),
      body(9),
      body(11),
      body(12),
      body(13),
      body(14),
      w.doAbc(abc, "GotoChildren"),
      w.symbolClass([
        [0, "Main"],
        [3, "Forward"],
        [4, "ForwardStop"],
        [5, "Back"],
        [6, "Listener"],
        [8, "ForwardPlay"],
        [9, "Stopper"],
        [11, "Same"],
        [12, "Nested"],
        [13, "Pooled"],
        [14, "Bound"],
      ]),
      w.place({ depth: 1, character: 3, name: "forward" }),
      w.place({ depth: 2, character: 4, name: "forwardStop" }),
      w.place({ depth: 3, character: 5, name: "back" }),
      w.place({ depth: 4, character: 6, name: "listener" }),
      w.place({ depth: 5, character: 7, name: "plain" }),
      w.place({ depth: 6, character: 2, name: "loose" }),
      w.place({ depth: 7, character: 8, name: "forwardPlay" }),
      w.place({ depth: 8, character: 9, name: "stopper" }),
      w.place({ depth: 9, character: 11, name: "same" }),
      w.place({ depth: 10, character: 12, name: "nested" }),
      w.place({ depth: 11, character: 13, name: "pooled" }),
      w.showFrame(),
      w.place({ depth: 12, character: 14, name: "bound" }),
      ...Array.from({ length: 11 }, () => w.showFrame()),
      w.end(),
    ],
  });
}

// Timeline children named and not, shapes and sprites, one inside a sprite,
// and one placed on frame 2, for scripts/InstanceNames.as to read the names of.
function instanceNames(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "InstanceNames"),
      w.symbolClass([[0, "Main"]]),
      w.place({ depth: 1, character: 1 }),
      w.place({ depth: 2, character: 2, name: "a" }),
      w.place({ depth: 3, character: 2 }),
      w.place({ depth: 4, character: 1 }),
      w.showFrame(),
      w.place({ depth: 5, character: 2 }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Places without the move flag at a taken depth, for scripts/SameDepth.as.
function sameDepth(abc: Uint8Array): Uint8Array {
  const clip = (id: number) =>
    w.sprite(id, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]);
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      clip(2),
      clip(3),
      clip(4),
      clip(5),
      clip(6),
      w.doAbc(abc, "SameDepth"),
      w.symbolClass([
        [0, "Main"],
        [2, "A"],
        [3, "B"],
        [4, "C"],
        [5, "D"],
        [6, "E"],
      ]),
      w.place({ depth: 1, character: 2 }),
      w.place({ depth: 1, character: 3 }),
      w.showFrame(),
      w.place({ depth: 1, character: 4 }),
      w.place({ depth: 2, character: 6 }),
      w.showFrame(),
      w.remove(1),
      w.place({ depth: 1, character: 5 }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Clips of four frames bound to scripts/GotoCycle.as's A, B and L, B's
// fourth frame placing an X and L's third a Y, in a SWF of version 10.
function gotoCycle(abc: Uint8Array): Uint8Array {
  const frames = (id: number, extra: Uint8Array[][]) =>
    w.sprite(id, 4, [...extra.flatMap((tags) => [...tags, w.showFrame()]), w.end()]);
  return w.swf({
    version: 10,
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 8,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.sprite(3, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      frames(4, [[], [], [], []]),
      frames(5, [[], [], [], [w.place({ depth: 1, character: 2 })]]),
      frames(6, [[], [], [w.place({ depth: 1, character: 3 })], []]),
      w.doAbc(abc, "GotoCycle"),
      w.symbolClass([
        [0, "Main"],
        [2, "X"],
        [3, "Y"],
        [4, "A"],
        [5, "B"],
        [6, "L"],
      ]),
      w.place({ depth: 1, character: 4 }),
      w.place({ depth: 2, character: 5 }),
      w.place({ depth: 3, character: 6 }),
      ...Array.from({ length: 8 }, () => w.showFrame()),
      w.end(),
    ],
  });
}

// Clips bound to scripts/GotoCycleNested.as's A, B and L, L's third frame
// placing a Y, and the root's second an X, in a SWF of version 10.
function gotoCycleNested(abc: Uint8Array): Uint8Array {
  const frames = (id: number, extra: Uint8Array[][]) =>
    w.sprite(id, 4, [...extra.flatMap((tags) => [...tags, w.showFrame()]), w.end()]);
  return w.swf({
    version: 10,
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.sprite(3, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      frames(4, [[], [], [], []]),
      frames(5, [[], [], [], []]),
      frames(6, [[], [], [w.place({ depth: 1, character: 3 })], []]),
      w.doAbc(abc, "GotoCycleNested"),
      w.symbolClass([
        [0, "Main"],
        [2, "X"],
        [3, "Y"],
        [4, "A"],
        [5, "B"],
        [6, "L"],
      ]),
      w.place({ depth: 1, character: 4, name: "a" }),
      w.place({ depth: 2, character: 5, name: "b" }),
      w.place({ depth: 3, character: 6, name: "l" }),
      w.showFrame(),
      w.place({ depth: 4, character: 2 }),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Clips of six empty frames bound to scripts/GotoStops.as's S, P, Q and R,
// and two of another without a class, named for the root's script to send
// them, in a SWF of version 10.
function gotoStops(abc: Uint8Array): Uint8Array {
  const six = (id: number) =>
    w.sprite(id, 6, [...Array.from({ length: 6 }, () => w.showFrame()), w.end()]);
  const names: [string, number][] = [
    ["a", 2],
    ["b", 2],
    ["c", 3],
    ["p", 3],
    ["q", 4],
    ["r", 5],
    ["e", 6],
    ["f", 6],
    ["t", 7],
  ];
  return w.swf({
    version: 10,
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 6,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      six(2),
      six(3),
      six(4),
      six(5),
      six(6),
      six(7),
      w.doAbc(abc, "GotoStops"),
      w.symbolClass([
        [0, "Main"],
        [2, "S"],
        [3, "P"],
        [4, "Q"],
        [5, "R"],
        [7, "T"],
      ]),
      ...names.map(([name, character], i) => w.place({ depth: i + 1, character, name })),
      ...Array.from({ length: 6 }, () => w.showFrame()),
      w.end(),
    ],
  });
}

// Frames whose first command at a depth does nothing, then a rewind past
// them, a place without the move flag at a taken depth 3 on frame 2, and
// at depth 4 a place, a removal and a place again before the rewind's
// target, at depth 5 a move to another character after a place, and at
// depth 6 a move with a character where nothing is, for scripts/RewindFirst.as.
function rewindFirst(abc: Uint8Array): Uint8Array {
  const clip = (id: number) =>
    w.sprite(id, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]);
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      clip(2),
      clip(3),
      clip(4),
      w.doAbc(abc, "RewindFirst"),
      w.symbolClass([
        [0, "Main"],
        [2, "A"],
        [3, "B"],
        [4, "C"],
      ]),
      w.place({ depth: 1, move: true, matrix: { tx: 400 } }),
      w.remove(2),
      w.place({ depth: 3, character: 2, matrix: { tx: 1400 } }),
      w.place({ depth: 4, character: 2, matrix: { tx: 1600 } }),
      w.place({ depth: 5, character: 2, matrix: { tx: 2200 } }),
      w.showFrame(),
      w.place({ depth: 1, character: 2 }),
      w.place({ depth: 2, character: 2, matrix: { tx: 200 } }),
      w.place({ depth: 3, character: 3, matrix: { tx: 1200 } }),
      w.remove(4),
      w.place({ depth: 4, character: 2, matrix: { tx: 1800 } }),
      w.place({ depth: 5, move: true, character: 4 }),
      w.place({ depth: 6, move: true, character: 4, matrix: { tx: 2600 } }),
      w.showFrame(),
      w.remove(1),
      w.remove(2),
      w.place({ depth: 1, character: 3, matrix: { tx: 600 } }),
      w.place({ depth: 2, character: 3, matrix: { tx: 800 } }),
      w.remove(4),
      w.place({ depth: 4, character: 3, matrix: { tx: 2000 } }),
      w.remove(5),
      w.place({ depth: 5, character: 3, matrix: { tx: 2400 } }),
      w.remove(6),
      w.place({ depth: 6, character: 3, matrix: { tx: 2800 } }),
      w.showFrame(),
      w.place({ depth: 1, move: true, matrix: { tx: 1000 } }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Another clip placed in a clip's stead with a ratio other than its, and
// one with its ratio, then a rewind past them, for scripts/RewindRatio.as.
function rewindRatio(abc: Uint8Array): Uint8Array {
  const clip = (id: number) =>
    w.sprite(id, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]);
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      clip(2),
      clip(3),
      w.doAbc(abc, "RewindRatio"),
      w.symbolClass([
        [0, "Main"],
        [2, "A"],
        [3, "B"],
      ]),
      w.place({ depth: 1, character: 2, matrix: { tx: 200 } }),
      w.place({ depth: 2, character: 2, ratio: 5, matrix: { tx: 400 } }),
      w.place({ depth: 3, character: 2, matrix: { tx: 600 } }),
      w.showFrame(),
      w.remove(1),
      w.place({ depth: 1, character: 3, ratio: 1, matrix: { tx: 800 } }),
      w.remove(2),
      w.place({ depth: 2, character: 3, ratio: 5, matrix: { tx: 1000 } }),
      w.place({ depth: 3, move: true, ratio: 9, matrix: { tx: 1200 } }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Frame 1 places a clip and a shape, frame 2 another kind at each depth,
// without the move flag and at the same ratio, and frame 3's script
// rewinds to frame 1, for scripts/RewindShapeClip.as.
function rewindShapeClip(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000, 400),
      w.sprite(4, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "RewindShapeClip"),
      w.symbolClass([
        [0, "Main"],
        [4, "A"],
      ]),
      w.place({ depth: 1, character: 4 }),
      w.place({ depth: 2, character: 1, matrix: { tx: 1000 } }),
      w.showFrame(),
      w.remove(1),
      w.remove(2),
      w.place({ depth: 1, character: 1 }),
      w.place({ depth: 2, character: 4, matrix: { tx: 1000 } }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// First-frame children of each kind moved to another ratio, and shapes
// placed again with another ratio and with the same, then a rewind past
// them, for scripts/RewindKinds.as.
function rewindKinds(abc: Uint8Array): Uint8Array {
  const grow = w.morphShape({
    id: 2,
    startBounds: [0, 400, 0, 400],
    endBounds: [0, 800, 0, 800],
    fills: [{ start: 0xff0000ff, end: 0xff00ff00 }],
    start: [
      {
        fill0: 1,
        commands: [
          { move: [0, 0] },
          { line: [400, 0] },
          { line: [400, 400] },
          { line: [0, 400] },
          { line: [0, 0] },
        ],
      },
    ],
    end: [
      [
        { move: [0, 0] },
        { line: [800, 0] },
        { line: [800, 800] },
        { line: [0, 800] },
        { line: [0, 0] },
      ],
    ],
  });
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000, 400),
      grow,
      w.editText(3, "t", 400, 400),
      w.sprite(4, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "RewindKinds"),
      w.symbolClass([
        [0, "Main"],
        [4, "A"],
      ]),
      w.place({ depth: 1, character: 1, matrix: { tx: 200 } }),
      w.place({ depth: 2, character: 2, ratio: 0, matrix: { tx: 400 } }),
      w.place({ depth: 3, character: 3, matrix: { tx: 600 } }),
      w.place({ depth: 4, character: 1, matrix: { tx: 800 } }),
      w.place({ depth: 5, character: 1, matrix: { tx: 1000 } }),
      w.place({ depth: 6, character: 4, matrix: { tx: 1200 } }),
      w.showFrame(),
      w.place({ depth: 1, move: true, ratio: 9 }),
      w.place({ depth: 2, move: true, ratio: 30000 }),
      w.place({ depth: 3, move: true, ratio: 9 }),
      w.remove(4),
      w.place({ depth: 4, character: 1, ratio: 3, matrix: { tx: 800 } }),
      w.remove(5),
      w.place({ depth: 5, character: 1, matrix: { tx: 1000 } }),
      w.place({ depth: 6, move: true, ratio: 9 }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A clip of three frames, bound to scripts/LoopRatio.as's L, that tweens
// its C by ratios and loops on its own, beside a D it leaves.
function loopRatio(abc: Uint8Array): Uint8Array {
  const clip = (id: number) =>
    w.sprite(id, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]);
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      clip(2),
      clip(3),
      w.sprite(4, 3, [
        w.place({ depth: 1, character: 2, matrix: { tx: 200 } }),
        w.place({ depth: 2, character: 3, matrix: { tx: 1000 } }),
        w.showFrame(),
        w.place({ depth: 1, move: true, ratio: 1, matrix: { tx: 400 } }),
        w.showFrame(),
        w.place({ depth: 1, move: true, ratio: 2, matrix: { tx: 600 } }),
        w.showFrame(),
        w.end(),
      ]),
      w.doAbc(abc, "LoopRatio"),
      w.symbolClass([
        [0, "Main"],
        [2, "C"],
        [3, "D"],
        [4, "L"],
      ]),
      w.place({ depth: 1, character: 4 }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A root with nothing placed and a bound Box symbol, with scripts/AddChild.as adding Boxes.
function added(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "AddChild"),
      w.symbolClass([
        [0, "Main"],
        [2, "Box"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Two-frame sprites, a red square then a blue one, bound to a Sprite and a
// MovieClip class and placed on a two-frame root bound to a Sprite class,
// whose second frame adds a green square (scripts/SpriteFrames.as).
function spriteFrames(abc: Uint8Array): Uint8Array {
  const twoFrames = (id: number) =>
    w.sprite(id, 2, [
      w.place({ depth: 1, character: 1 }),
      w.showFrame(),
      w.remove(1),
      w.place({ depth: 2, character: 2 }),
      w.showFrame(),
      w.end(),
    ]);
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000, 400),
      square(2, 0x0000ff, 600),
      square(3, 0x00aa00, 200),
      twoFrames(10),
      twoFrames(11),
      w.doAbc(abc, "SpriteFrames"),
      w.symbolClass([
        [0, "SpriteFrames"],
        [10, "SpriteFramesSprite"],
        [11, "SpriteFramesClip"],
      ]),
      w.place({ depth: 1, character: 10, name: "placed", matrix: { tx: 400, ty: 200 } }),
      w.place({ depth: 2, character: 11, name: "placedClip", matrix: { tx: 1600, ty: 200 } }),
      w.showFrame(),
      w.place({ depth: 3, character: 3, matrix: { tx: 3000, ty: 200 } }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A two-frame clip (its square moving on frame 2) on a two-frame root, both
// classes with frame scripts (scripts/Nested.as).
function nested(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 2, [
        w.place({ depth: 1, character: 1 }),
        w.showFrame(),
        w.place({ depth: 1, move: true, matrix: { tx: 1000, ty: 0 } }),
        w.showFrame(),
        w.end(),
      ]),
      w.doAbc(abc, "Nested"),
      w.symbolClass([
        [0, "Main"],
        [2, "Inner"],
      ]),
      w.place({ depth: 1, character: 2, matrix: { tx: 200, ty: 400 } }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Three three-frame clips, a, b and c, on a four-frame root: a script takes
// a and c off in frame 1 and puts c back in frame 3, the timeline takes b
// off at frame 2; scripts make three more (scripts/Orphans.as).
function orphans(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000, 400),
      w.sprite(2, 3, [
        w.place({ depth: 1, character: 1 }),
        w.showFrame(),
        w.place({ depth: 1, move: true, matrix: { tx: 600, ty: 0 } }),
        w.showFrame(),
        w.place({ depth: 1, move: true, matrix: { tx: 1200, ty: 0 } }),
        w.showFrame(),
        w.end(),
      ]),
      w.doAbc(abc, "Orphans"),
      w.symbolClass([
        [0, "Main"],
        [2, "Clip"],
      ]),
      w.place({ depth: 1, character: 2, name: "a", matrix: { tx: 200, ty: 200 } }),
      w.place({ depth: 2, character: 2, name: "b", matrix: { tx: 200, ty: 1200 } }),
      w.place({ depth: 3, character: 2, name: "c", matrix: { tx: 2400, ty: 200 } }),
      w.showFrame(),
      w.remove(2),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Four-frame clips whose square moves each frame: a Kid; a Box with a Kid
// on its first frame; a Box3 with a Kid on its first and another on its
// third; an Outer with a Box; a one-frame SBox with a Kid; a Maker, empty.
// A five-frame root places a Box, an Outer and a Box3 and makes the rest,
// and loads a SWF of a four-frame root with a four-frame clip
// (scripts/FreshClips.as.template).
function freshClips(compile: Compile, version = 10): Uint8Array {
  const moving = (square: number, ty = 0) => [
    w.place({ depth: 2, character: square, matrix: { tx: 0, ty } }),
    w.showFrame(),
    ...[100, 200, 300].flatMap((tx) => [
      w.place({ depth: 2, move: true, matrix: { tx, ty } }),
      w.showFrame(),
    ]),
  ];
  const kid = w.sprite(10, 4, [...moving(2, 200), w.end()]);
  const inner = w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 4,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(2, 0x0000ff, 200),
      kid,
      w.place({ depth: 1, character: 10, matrix: { tx: 3600, ty: 1600 } }),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
  const template = readFileSync(
    new URL("../scripts/FreshClips.as.template", import.meta.url),
    "utf8",
  );
  const abc = compile(
    `FreshClips${version}`,
    template
      .replaceAll("@@INNER@@", Buffer.from(inner).toString("base64"))
      .replaceAll("@@VERSION@@", String(version)),
  );
  const [first, ...rest] = moving(1);
  return w.swf({
    version,
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 5,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000, 200),
      square(2, 0x0000ff, 200),
      kid,
      w.sprite(11, 4, [w.place({ depth: 1, character: 10, name: "kid" }), first, ...rest, w.end()]),
      w.sprite(12, 4, [
        w.place({ depth: 1, character: 11, name: "box" }),
        w.showFrame(),
        w.showFrame(),
        w.showFrame(),
        w.showFrame(),
        w.end(),
      ]),
      w.sprite(13, 1, [w.place({ depth: 1, character: 10, name: "kid" }), w.showFrame(), w.end()]),
      w.sprite(14, 1, [w.showFrame(), w.end()]),
      w.sprite(15, 4, [
        w.place({ depth: 1, character: 10, name: "kid" }),
        first,
        ...rest.slice(0, 3),
        w.place({ depth: 3, character: 10, name: "late", matrix: { tx: 0, ty: -200 } }),
        ...rest.slice(3),
        w.end(),
      ]),
      w.doAbc(abc, "FreshClips"),
      w.symbolClass([
        [0, "Main"],
        [10, "Kid"],
        [11, "Box"],
        [12, "Outer"],
        [13, "SBox"],
        [14, "Maker"],
        [15, "Box3"],
      ]),
      w.place({ depth: 1, character: 11, name: "placed", matrix: { tx: 0, ty: 1600 } }),
      w.place({ depth: 2, character: 12, name: "placedOuter", matrix: { tx: 800, ty: 1600 } }),
      w.place({ depth: 3, character: 15, name: "q", matrix: { tx: 1600, ty: 1600 } }),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A one-frame root of 220 by 140 with `abc` as its code and nothing placed: room to draw in (scripts/Draws.as).
function drawn(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 220,
    height: 140,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, "Main"),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A three-frame root whose frame 3 places a clip with a frame script; the
// root's frame 1 script jumps there (scripts/GotoChild.as).
function gotoChild(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 100,
    frameRate: 24,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "GotoChild"),
      w.symbolClass([
        [0, "Main"],
        [2, "Inner"],
      ]),
      w.showFrame(),
      w.showFrame(),
      w.place({ depth: 1, character: 2, matrix: { tx: 400, ty: 400 } }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// PlaceObject4 metadata belongs to each new instance, survives moves and
// rewinds, and appears after its constructor but before ADDED.
function placeMetadata(abc: Uint8Array): Uint8Array {
  // AMF3 dynamic object {kwy: value}, shared as bytes but decoded per instance.
  const metadata = (value: string) =>
    new Uint8Array([
      10,
      11,
      1,
      7,
      107,
      119,
      121,
      6,
      value.length * 2 + 1,
      ...new TextEncoder().encode(value),
      1,
    ]);
  const first = metadata("first");

  return w.swf({
    version: 36,
    width: 160,
    height: 60,
    frameCount: 6,
    tags: [
      w.fileAttributes(true),
      square(3, 0xff0000, 400),
      square(4, 0x0000ff, 400),
      w.sprite(1, 1, [w.place({ depth: 1, character: 3 }), w.showFrame(), w.end()]),
      w.sprite(2, 1, [w.place({ depth: 1, character: 4 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "PlaceMetadata"),
      w.symbolClass([
        [0, "Main"],
        [1, "MetadataChild"],
        [2, "MetadataChild"],
      ]),
      w.place({ depth: 1, character: 1, name: "a", metaData: first, matrix: { tx: 100, ty: 200 } }),
      w.place({ depth: 2, character: 1, name: "b", metaData: first, matrix: { tx: 800, ty: 200 } }),
      w.place({ depth: 3, character: 1, name: "plain", matrix: { tx: 1500, ty: 200 } }),
      w.showFrame(),
      w.place({ depth: 1, move: true, metaData: metadata("move") }),
      w.place({ depth: 2, move: true, matrix: { tx: 800, ty: 400 } }),
      w.showFrame(),
      w.place({ depth: 1, character: 2, move: true, metaData: metadata("replace") }),
      w.remove(2),
      w.place({
        depth: 2,
        character: 1,
        name: "b",
        metaData: metadata("new"),
        matrix: { tx: 800, ty: 200 },
      }),
      w.showFrame(),
      w.showFrame(),
      w.place({
        depth: 4,
        character: 1,
        name: "skip",
        metaData: metadata("skipped"),
        matrix: { tx: 2200, ty: 200 },
      }),
      w.showFrame(),
      w.place({ depth: 4, move: true, metaData: metadata("ignored") }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Two squares placed on frame 1, given a negative scale and a turn by
// scripts/Replaces.as, and replaced by another character on frame 3 with no
// matrix in the place: what the new children report of their transforms.
function replaces(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 200,
    height: 300,
    frameRate: 24,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000, 400),
      square(2, 0x0000ff, 400),
      w.sprite(3, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.sprite(4, 1, [w.place({ depth: 1, character: 2 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "Replaces"),
      w.symbolClass([[0, "Main"]]),
      w.place({ depth: 1, character: 1, matrix: { tx: 1200, ty: 400 } }),
      w.place({ depth: 2, character: 1, matrix: { tx: 2400, ty: 400 } }),
      w.place({ depth: 3, character: 1, matrix: { tx: 3600, ty: 400 } }),
      w.place({ depth: 4, character: 3, matrix: { tx: 1200, ty: 1200 } }),
      w.place({ depth: 5, character: 1, matrix: { tx: 2400, ty: 1200 } }),
      w.place({ depth: 6, character: 3, matrix: { tx: 3600, ty: 1200 } }),
      w.place({ depth: 7, character: 1, matrix: { tx: 600, ty: 2000 } }),
      w.place({ depth: 8, character: 1, matrix: { tx: 1600, ty: 2000 } }),
      w.place({ depth: 9, character: 1, matrix: { tx: 2600, ty: 2000 } }),
      w.place({ depth: 10, character: 1, matrix: { tx: 3600, ty: 2000 } }),
      w.place({ depth: 11, character: 1, matrix: { tx: 600, ty: 2800 } }),
      w.place({ depth: 12, character: 1, matrix: { tx: 1600, ty: 2800 } }),
      w.place({ depth: 13, character: 1, matrix: { tx: 2600, ty: 2800 } }),
      w.place({ depth: 14, character: 1, matrix: { tx: 600, ty: 3600 } }),
      w.place({ depth: 15, character: 1, matrix: { tx: 1600, ty: 3600 } }),
      w.place({ depth: 16, character: 1, matrix: { tx: 2600, ty: 3600 } }),
      w.place({ depth: 17, character: 1, matrix: { tx: 200, ty: 4400 } }),
      w.place({ depth: 18, character: 1, matrix: { tx: 1000, ty: 4400 } }),
      w.place({ depth: 19, character: 1, matrix: { tx: 1800, ty: 4400 } }),
      w.place({ depth: 20, character: 1, matrix: { tx: 2600, ty: 4400 } }),
      w.place({ depth: 21, character: 1, matrix: { tx: 3400, ty: 4400 } }),
      w.place({ depth: 22, character: 1, matrix: { tx: 200, ty: 5200 } }),
      w.place({ depth: 23, character: 1, matrix: { tx: 1000, ty: 5200 } }),
      w.place({ depth: 24, character: 1, matrix: { tx: 1800, ty: 5200 } }),
      w.place({ depth: 25, character: 1, matrix: { tx: 2600, ty: 5200 } }),
      w.place({ depth: 26, character: 1, matrix: { tx: 3400, ty: 5200 } }),
      w.showFrame(),
      w.showFrame(),
      ...[
        1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      ].map((depth) => w.place({ depth, move: true, character: 2 })),
      w.place({ depth: 4, move: true, character: 4 }),
      w.place({ depth: 5, move: true, character: 4 }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A Box placed by the timeline on frame 1 and removed on frame 2, and one a
// script adds and removes, each listening for the display list's events
// (scripts/Added.as).
function addedEvents(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "Added"),
      w.symbolClass([
        [0, "Main"],
        [2, "Box"],
      ]),
      w.place({ depth: 1, character: 2 }),
      w.showFrame(),
      w.remove(1),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A row of Boxes the timeline places on frame 1 and partly removes on
// frame 2, under the rows scripts/RemoveReentry.as adds and removes from
// the display list's events.
function removeReentry(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 100,
    height: 170,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000, 200),
      w.sprite(2, 1, [w.place({ depth: 1, character: 1 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "RemoveReentry"),
      w.symbolClass([
        [0, "Main"],
        [2, "Box"],
      ]),
      ...[0, 1, 2].map((i) =>
        w.place({ depth: i + 1, character: 2, name: `p${i}`, matrix: { tx: 240 * i, ty: 3000 } }),
      ),
      w.showFrame(),
      w.remove(1),
      w.remove(2),
      w.showFrame(),
      w.end(),
    ],
  });
}

/**
 * Alpha masks on the timeline and in AVM1 (alpha-masks-avm1): a red square
 * masked by a half-transparent one, the mask a timeline layer's (clipDepth)
 * with both cached by PlaceObject3, and neither; then by setMask from a SWF
 * 8's script, both cached, and neither. A mask whose alpha counts shows the
 * red at half strength, a stencil's at full.
 */
function alphaMasksAvm1(): Uint8Array {
  const red = (id: number) =>
    w.shape({
      id,
      bounds: [0, 1600, 0, 1600],
      fills: [0xffff0000],
      version: 3,
      paths: [
        {
          fill1: 1,
          commands: [
            { move: [0, 0] },
            { line: [1600, 0] },
            { line: [1600, 1600] },
            { line: [0, 1600] },
            { line: [0, 0] },
          ],
        },
      ],
    });
  const half = w.shape({
    id: 2,
    bounds: [0, 1600, 0, 1600],
    fills: [0x800000ff],
    version: 3,
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [1600, 0] },
          { line: [1600, 1600] },
          { line: [0, 1600] },
          { line: [0, 0] },
        ],
      },
    ],
  });
  const layer = (depth: number, x: number, cached: boolean) => [
    w.place({
      depth,
      character: 2,
      clipDepth: depth + 1,
      cacheAsBitmap: cached,
      matrix: { tx: x, ty: 200 },
    }),
    w.place({ depth: depth + 1, character: 1, cacheAsBitmap: cached, matrix: { tx: x, ty: 200 } }),
  ];
  return w.swf({
    version: 8,
    width: 400,
    height: 100,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(false),
      w.backgroundColor(0xffffff),
      red(1),
      half,
      ...layer(1, 200, true),
      ...layer(3, 2200, false),
      as1(
        `function pair(n, x, cached) {
  var r = _root.createEmptyMovieClip("r" + n, 10 + n * 2);
  r.beginFill(0xff0000); r.moveTo(x, 10); r.lineTo(x + 80, 10); r.lineTo(x + 80, 90); r.lineTo(x, 90); r.endFill();
  var m = _root.createEmptyMovieClip("m" + n, 11 + n * 2);
  m.beginFill(0x0000ff, 50); m.moveTo(x, 10); m.lineTo(x + 80, 10); m.lineTo(x + 80, 90); m.lineTo(x, 90); m.endFill();
  r.setMask(m);
  r.cacheAsBitmap = cached;
  m.cacheAsBitmap = cached;
}
pair(0, 210, true);
pair(1, 310, false);`,
        8,
      ),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// Timeline masks (scripts/ClipDepths.as): five cells of a yellow ground, a
// mask at the next depth clipping red and blue, then green above the
// range. The first mask's lines must clip nothing; into the second the
// script puts black among the clipped and magenta on top; the third is a
// sprite of two circles the script hides; the script takes the fourth
// away; the fifth clips to the top depth, so what the script adds on top
// is clipped too.
function clipDepths(abc: Uint8Array): Uint8Array {
  const rect = (id: number, color: number, x: number, y: number, width: number, height: number) =>
    w.shape({
      id,
      bounds: [x * 20, (x + width) * 20, y * 20, (y + height) * 20],
      fills: [color],
      paths: [{ fill1: 1, commands: rectPath(x, y, width, height) }],
    });
  const cells: Uint8Array[] = [];
  for (const [k, mask] of [2, 2, 6, 2].entries()) {
    const at = { tx: k * 2000 };
    const cell = "ABCD"[k];
    const base = k * 10;
    cells.push(
      w.place({ depth: base + 1, character: 1, matrix: at }),
      w.place({
        depth: base + 2,
        character: mask,
        matrix: at,
        name: `m${cell}`,
        clipDepth: base + 4,
      }),
      w.place({ depth: base + 3, character: 3, matrix: at, name: `r${cell}` }),
      w.place({ depth: base + 4, character: 4, matrix: at, name: `b${cell}` }),
      w.place({ depth: base + 5, character: 5, matrix: at }),
    );
  }

  return w.swf({
    width: 500,
    height: 100,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      rect(1, 0xffff00, 0, 0, 100, 100),
      // A circle of radius 20 inside a line 20 wide: radius 30 if lines clipped.
      w.shape({
        id: 2,
        bounds: [400, 1600, 400, 1600],
        fills: [0x00ff00],
        lines: [{ width: 400, color: 0x000000 }],
        paths: [{ fill1: 1, line: 1, commands: circlePath(50, 50, 20) }],
      }),
      rect(3, 0xff0000, 0, 0, 100, 50),
      rect(4, 0x0000ff, 0, 50, 100, 50),
      rect(5, 0x00ff00, 40, 0, 20, 100),
      w.shape({
        id: 7,
        bounds: [300, 1700, 700, 1300],
        fills: [0x00ff00],
        paths: [
          { fill1: 1, commands: circlePath(30, 50, 15) },
          { fill1: 1, commands: circlePath(70, 50, 15) },
        ],
      }),
      w.sprite(6, 1, [w.place({ depth: 1, character: 7 }), w.showFrame(), w.end()]),
      w.doAbc(abc, "ClipDepths"),
      w.symbolClass([[0, "ClipDepths"]]),
      ...cells,
      w.place({ depth: 41, character: 1, matrix: { tx: 8000 } }),
      w.place({ depth: 42, character: 2, matrix: { tx: 8000 }, name: "mE", clipDepth: 1000 }),
      w.place({ depth: 43, character: 3, matrix: { tx: 8000 } }),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// A SWF whose frame starts at (100, 50), not (0, 0): Flash shows the frame's
// rectangle, the stage's coordinates the SWF's all the same, so the square
// at (100, 50) is in the corner, the one over it at (60, 30) is cut by the left and
// top edges and the one at (270, 120) by the right and bottom ones. So do
// the projector (32.0.0.465) and adl, each as the first SWF, AS3 and AVM1
// alike, in every scale mode and alignment. Flash's harness loads its SWFs,
// though, and a loaded SWF's frame moves nothing (frame-origin-loaded), so
// the references are drawn from `shifted`: the same squares moved by the
// origin in a frame that starts at (0, 0).
function frameOrigin(as3: boolean, shifted: boolean): Uint8Array {
  const [x, y] = shifted ? [0, 0] : [100, 50];
  const at = (px: number, py: number) => ({ tx: (px - 100 + x) * 20, ty: (py - 50 + y) * 20 });
  return w.swf({
    version: as3 ? 10 : 8,
    x,
    y,
    width: 200,
    height: 100,
    frameCount: 1,
    tags: [
      w.fileAttributes(as3),
      w.backgroundColor(0xffffff),
      square(1, 0xff0000),
      square(2, 0x0000ff),
      square(3, 0x00aa00),
      w.place({ depth: 4, character: 1, matrix: at(60, 30) }),
      w.place({ depth: 2, character: 2, matrix: at(100, 50) }),
      w.place({ depth: 3, character: 3, matrix: at(270, 120) }),
      w.showFrame(),
      w.end(),
    ],
  });
}

// The same frame on a SWF a Loader loads (scripts/FrameOrigin.as.template):
// its content is not moved, and its LoaderInfo's width and height are the
// frame's far corner, 140 by 70 for a frame of 100 by 50 from (40, 20).
function frameOriginLoaded(compile: Compile): Uint8Array {
  const inner = w.swf({
    x: 40,
    y: 20,
    width: 100,
    height: 50,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      square(1, 0x0000ff),
      w.place({ depth: 1, character: 1, matrix: { tx: 800, ty: 400 } }),
      w.showFrame(),
      w.end(),
    ],
  });
  const template = readFileSync(
    new URL("../scripts/FrameOrigin.as.template", import.meta.url),
    "utf8",
  );
  const abc = compile(
    "FrameOrigin",
    template.replaceAll("@@INNER@@", Buffer.from(inner).toString("base64")),
  );
  return bare(abc, 3, "Main", 200, 100);
}

const looped = { frames: 4, capture: [1, 3, 4], tolerance: 0, maxOutliers: 0 };

const rewound = { frames: 3, capture: [1, 2, 3], tolerance: 0, maxOutliers: 0 };

// A root with nothing on it, only its SetBackgroundColor: the stage is that colour, not black.
function emptyStage(as3: boolean): Uint8Array {
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(as3),
      w.backgroundColor(0x3366cc),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

// The root's script draws a square and takes it away again (scripts/EmptiedStage.as): once the
// stage holds nothing drawn, its background shows again where the square was.
function emptiedStage(abc: Uint8Array): Uint8Array {
  return w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xcc6633),
      w.doAbc(abc, "EmptiedStage"),
      w.symbolClass([[0, "EmptiedStage"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

export const timelineCases: PlayerCase[] = [
  {
    name: "empty-stage",
    swf: emptyStage(true),
    frames: 2,
    capture: [1, 2],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "empty-stage-avm1",
    swf: emptyStage(false),
    frames: 2,
    capture: [1, 2],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "emptied-stage",
    swf: emptiedStage,
    script: "EmptiedStage",
    frames: 4,
    capture: [1, 2, 4],
    tolerance: 0,
    maxOutliers: 0,
  },
  { name: "depths", swf: depths, frames: 3, capture: [1, 2, 3], tolerance: 0, maxOutliers: 0 },
  {
    name: "frame-origin",
    swf: frameOrigin(true, false),
    flash: frameOrigin(true, true),
    frames: 1,
    capture: [1],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "frame-origin-avm1",
    swf: frameOrigin(false, false),
    flash: frameOrigin(false, true),
    frames: 1,
    capture: [1],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "frame-origin-loaded",
    build: frameOriginLoaded,
    frames: 3,
    capture: [3],
    tolerance: 0,
    maxOutliers: 0,
  },
  { name: "loops", swf: loops(true), ...looped },
  { name: "loops-avm1", swf: loops(false), ...looped },
  { name: "rewinds", swf: rewinds(true), ...rewound },
  { name: "rewinds-avm1", swf: rewinds(false), ...rewound },
  {
    name: "button-first-frame",
    swf: buttonFirstFrame,
    script: "ButtonFirstFrame",
    frames: 6,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "late-scripts",
    swf: lateScripts,
    script: "LateScripts",
    // The goto cycles' EXIT_FRAMEs count as frames to Flash's harness.
    frames: 9,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "late-scripts-9",
    swf: lateScripts9,
    script: "LateScripts9",
    frames: 4,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "late-queue",
    swf: lateQueue(10),
    script: "LateQueue",
    // The goto cycles' EXIT_FRAMEs count as frames to Flash's harness.
    frames: 16,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "late-queue-9",
    swf: lateQueue(9),
    script: "LateQueue",
    frames: 8,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "end-tags",
    swf: endTags,
    script: "EndTags",
    frames: 7,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "button-frame-order",
    swf: buttonFrameOrder,
    script: "ButtonFrameOrder",
    // Flash's harness counts the buttons' early EXIT_FRAMEs as frames.
    frames: 20,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "goto-place-first",
    swf: gotoPlaceFirst,
    script: "GotoPlaceFirst",
    frames: 6,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "scenes",
    swf: scenes,
    script: "Scenes",
    frames: 40,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "frame-labels",
    swf: frameLabels,
    script: "FrameLabels",
    frames: 8,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "frame-label-aliases",
    swf: frameLabelAliases,
    script: "FrameLabelAliases",
    frames: 2,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "goto-children",
    swf: gotoChildren,
    script: "GotoChildren",
    frames: 10,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "instance-names",
    swf: instanceNames,
    script: "InstanceNames",
    frames: 6,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "same-depth",
    swf: sameDepth,
    script: "SameDepth",
    frames: 12,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "goto-cycle",
    swf: gotoCycle,
    script: "GotoCycle",
    frames: 6,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "goto-cycle-nested",
    swf: gotoCycleNested,
    script: "GotoCycleNested",
    frames: 4,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "goto-stops",
    swf: gotoStops,
    script: "GotoStops",
    frames: 24,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "rewind-first",
    swf: rewindFirst,
    script: "RewindFirst",
    frames: 7,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "rewind-ratio",
    swf: rewindRatio,
    script: "RewindRatio",
    frames: 5,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "rewind-shape-clip",
    swf: rewindShapeClip,
    script: "RewindShapeClip",
    frames: 5,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "rewind-kinds",
    swf: rewindKinds,
    script: "RewindKinds",
    frames: 5,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "loop-ratio",
    swf: loopRatio,
    script: "LoopRatio",
    frames: 9,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "gotos",
    swf: gotos,
    script: "Goto",
    frames: 3,
    capture: [1, 2, 3],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "place-metadata",
    swf: placeMetadata,
    script: "PlaceMetadata",
    frames: 6,
    capture: [1, 6],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "replaces",
    swf: replaces,
    script: "Replaces",
    frames: 3,
    capture: [1, 3],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "mask-ancestors",
    swf: (abc) => bare(abc, 6, "MaskAncestors", 360, 60),
    script: "MaskAncestors",
    frames: 6,
    capture: [2, 3, 4, 5, 6],
    tolerance: 2,
    maxOutliers: 0,
  },
  {
    name: "alpha-masks",
    swf: (abc) => bare(abc, 2, "AlphaMasks", 400, 300),
    script: "AlphaMasks",
    frames: 2,
    capture: [2],
    // Masked as adl masks, (c × m) >> 8 (alpha-mask-arithmetic), but for
    // a level where adl draws a filled mask's alpha a level under its byte.
    // No edge differs.
    tolerance: 1,
    maxOutliers: 0,
  },
  {
    name: "alpha-masks-avm1",
    swf: alphaMasksAvm1,
    frames: 2,
    capture: [2],
    // Masked as adl masks, as in alpha-masks.
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "size-of-empty",
    swf: (abc) => bare(abc, 1, "SizeOfEmpty", 400, 300),
    script: "SizeOfEmpty",
    frames: 1,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "masks",
    swf: (abc) => bare(abc, 3, "Masks", 400, 300),
    script: "Masks",
    frames: 3,
    capture: [3],
    // Mask edges: Flash's anti-aliasing covers a little more of the edge
    // pixels than the stencil's samples (a circle of radius 30 covers 2848
    // pixels in Flash, 2836 here), by up to 80 a channel along the
    // circles; some 390 channels beyond 32, where a mask misplaced by a
    // pixel is thousands.
    tolerance: 32,
    maxOutliers: 450,
  },
  {
    name: "clip-depths",
    swf: clipDepths,
    script: "ClipDepths",
    frames: 2,
    capture: [2],
    // Mask edges, as in "masks": some 230 channels beyond 32 along the circles.
    tolerance: 32,
    maxOutliers: 300,
  },
  {
    name: "color-transforms",
    swf: (abc) => bare(abc, 3, "ColorTransforms", 600, 150),
    script: "ColorTransforms",
    frames: 3,
    capture: [1, 2, 3],
    // Within 2 a channel, Flash's 8.8 multipliers against floats, but for the
    // line's round caps, anti-aliased each rasteriser's way: 48 channels a frame.
    tolerance: 2,
    maxOutliers: 60,
  },
  {
    name: "addChild",
    swf: added,
    script: "AddChild",
    frames: 1,
    capture: [1],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "nested",
    swf: nested,
    script: "Nested",
    frames: 3,
    capture: [1, 2, 3],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "gotoChild",
    swf: gotoChild,
    script: "GotoChild",
    frames: 2,
    capture: [1, 2],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "sprite-frames",
    swf: spriteFrames,
    script: "SpriteFrames",
    frames: 3,
    capture: [3],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "added",
    swf: addedEvents,
    script: "Added",
    frames: 2,
    capture: [1],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "remove-reentry",
    swf: removeReentry,
    script: "RemoveReentry",
    frames: 2,
    capture: [2],
    tolerance: 0,
    maxOutliers: 0,
  },
  // Curves and a turned sprite: anti-aliased a little differently, as "moves" is.
  {
    name: "draws",
    swf: drawn,
    script: "Draws",
    frames: 2,
    capture: [1],
    tolerance: 32,
    maxOutliers: 500,
  },
  {
    name: "orphans",
    swf: orphans,
    script: "Orphans",
    frames: 4,
    capture: [1, 2, 3, 4],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "playhead-events",
    swf: playheadEvents,
    script: "PlayheadEvents",
    frames: 30,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "advance-order",
    swf: advanceOrder,
    script: "AdvanceOrder",
    frames: 24,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    // Its gotos each run a frame's events, which adl counts as frames.
    name: "clips-playing",
    swf: clipsPlaying,
    script: "ClipsPlaying",
    frames: 160,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    // As clips-playing's, its gotos count as frames in adl.
    name: "script-again",
    swf: scriptAgain,
    script: "ScriptAgain",
    frames: 30,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "first-frame-moved",
    swf: firstFrameMoved,
    script: "FirstFrameMoved",
    frames: 10,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "name-clash",
    swf: nameClash,
    script: "NameClash",
    frames: 16,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    // Its gotos each run a frame's events, which adl counts as frames.
    name: "goto-listeners",
    swf: gotoListeners,
    script: "GotoListeners",
    frames: 40,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "goto-sits-out",
    swf: gotoSitsOut,
    script: "GotoSitsOut",
    frames: 40,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "sent-then-added-v9",
    swf: sentThenAdded,
    script: "SentThenAdded",
    frames: 225,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "child-errors",
    swf: childErrors,
    script: "ChildErrors",
    frames: 10,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "script-errors",
    swf: scriptErrors,
    script: "ScriptErrors",
    // Flash's harness counts the EXIT_FRAMEs of the gotos' frames.
    frames: 30,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "goto-nested",
    swf: gotoNested,
    script: "GotoNested",
    frames: 30,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "goto-while-made",
    swf: gotoWhileMade,
    script: "GotoWhileMade",
    frames: 40,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "frame-counts",
    swf: frameCounts,
    script: "FrameCounts",
    // The goto cycles' EXIT_FRAMEs count as frames to Flash's harness.
    frames: 50,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "goto-later-9",
    swf: gotoLater,
    script: "GotoLater",
    frames: 32,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  ...[9, 30].map(
    (version): PlayerCase => ({
      name: `child-names-${version}`,
      swf: (abc) => childNames(abc, version),
      script: "ChildNames",
      // Flash's harness counts the EXIT_FRAMEs of the gotos, which version 9 has none of.
      frames: version === 9 ? 14 : 28,
      capture: [],
      tolerance: 0,
      maxOutliers: 0,
      root: true,
    }),
  ),
  ...[9, 30].map(
    (version): PlayerCase => ({
      name: `past-last-frame-${version}`,
      swf: (abc) => pastLastFrame(abc, version),
      script: "PastLastFrame",
      // Flash's harness counts the EXIT_FRAMEs of the gotos, which version 9 has none of.
      frames: version === 9 ? 20 : 110,
      capture: [],
      tolerance: 0,
      maxOutliers: 0,
      root: true,
    }),
  ),
  ...[9, 30].map(
    (version): PlayerCase => ({
      name: `past-unscripted-${version}`,
      swf: (abc) =>
        clipsOf(
          abc,
          [
            [1, null, [[]]],
            [2, "Kid", [[named(1, 1, "part")], [], [], [], [], []]],
            [3, "Actor", [[named(1, 1, "part")], []]],
          ],
          [[]],
          version,
        ),
      script: "PastUnscripted",
      // Flash's harness counts the EXIT_FRAMEs of the gotos, which version 9 has none of.
      frames: version === 9 ? 160 : 260,
      capture: [],
      tolerance: 0,
      maxOutliers: 0,
      root: true,
    }),
  ),
  {
    name: "stopped-orphans",
    swf: (abc) =>
      clipsOf(
        abc,
        [
          [1, null, [[]]],
          [2, "Kid", [[named(1, 1, "part")], [], [], []]],
          [3, "Actor", [[named(1, 1, "part")], []]],
        ],
        [[]],
      ),
    script: "StoppedOrphans",
    // Flash's harness counts the EXIT_FRAMEs of the gotos.
    frames: 220,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  ...[9, 30].map(
    (version): PlayerCase => ({
      name: `goto-passes-due-${version}`,
      swf: (abc) =>
        clipsOf(
          abc,
          [
            [1, "Part", [[]]],
            [
              2,
              "Kid",
              [
                [named(1, 1, "first"), named(2, 1, "second")],
                [named(3, 1, "third")],
                [],
                [],
                [w.remove(1)],
                [w.remove(2)],
                [],
                [],
              ],
            ],
            [3, null, [[], []]],
            [4, "Actor", [[], []]],
          ],
          [[named(1, 3, "other")]],
          version,
        ),
      script: "GotoPassesDue",
      frames: version === 9 ? 900 : 1400,
      capture: [],
      tolerance: 0,
      maxOutliers: 0,
      root: true,
    }),
  ),
  ...[10, 30].map(
    (version): PlayerCase => ({
      name: `own-script-again-${version}`,
      swf: (abc) => clipsOf(abc, [[1, "Kid", [[], [], [], []]]], [[]], version),
      script: "OwnScriptAgain",
      // Flash's harness counts the EXIT_FRAMEs of the gotos.
      frames: 70,
      capture: [],
      tolerance: 0,
      maxOutliers: 0,
      root: true,
    }),
  ),
  ...[9, 30].map(
    (version): PlayerCase => ({
      name: `still-due-${version}`,
      swf: (abc) =>
        clipsOf(
          abc,
          [
            [1, "Part", [[]]],
            [
              2,
              "Kid",
              [[named(1, 1, "part")], [named(2, 1, "second")], [], [], [w.remove(1)], [], [], []],
            ],
            [3, null, [[], []]],
            [4, "Actor", [[], []]],
          ],
          [[named(1, 3, "other")]],
          version,
        ),
      script: "StillDue",
      frames: version === 9 ? 800 : 1300,
      capture: [],
      tolerance: 0,
      maxOutliers: 0,
      root: true,
    }),
  ),
  ...[9, 30].map(
    (version): PlayerCase => ({
      name: `random-scripts-${version}`,
      swf: (abc) =>
        clipsOf(
          abc,
          [
            [1, "Part", [[]]],
            [2, "Sub", [[], [], []]],
            [
              3,
              "Kid",
              [
                [named(1, 1, "part"), named(2, 2, "sub")],
                [],
                [w.remove(1)],
                [named(3, 2, "late")],
                [w.remove(2)],
              ],
            ],
          ],
          [[]],
          version,
        ),
      script: "RandomScripts",
      // Flash's harness counts the EXIT_FRAMEs of the gotos, which version 9 has none of.
      frames: version === 9 ? 300 : 2500,
      capture: [],
      tolerance: 0,
      maxOutliers: 0,
      root: true,
    }),
  ),
  {
    name: "stopped-states",
    swf: stoppedStates,
    script: "StoppedStates",
    // Flash's harness counts the EXIT_FRAMEs of the gotos.
    frames: 280,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "goto-twice-9",
    swf: (abc) =>
      clipsOf(abc, [[1, null, [[], [], []]]], [[named(1, 1, "a"), named(2, 1, "b")]], 9),
    script: "GotoTwice",
    frames: 20,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "self-removed",
    swf: selfRemoved,
    script: "SelfRemoved",
    frames: 16,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "button-states",
    swf: (abc) => buttonStates(abc, 30),
    script: "ButtonStates",
    // Flash's harness counts the EXIT_FRAMEs of the states' frames.
    frames: 40,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    // No frame runs for the states' clips; the rest is the same.
    name: "button-states-v9",
    swf: (abc) => buttonStates(abc, 9),
    script: "ButtonStates",
    frames: 6,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "button-state-set",
    swf: (abc) => clipsOf(abc, [], [[], []]),
    script: "ButtonStateSet",
    // Flash's harness counts the EXIT_FRAMEs of the states' frames.
    frames: 40,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "button-state-set-v9",
    swf: (abc) => clipsOf(abc, [], [[], []], 9),
    script: "ButtonStateSet",
    frames: 4,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "button-made",
    swf: buttonMade,
    script: "ButtonMade",
    // Flash's harness counts the EXIT_FRAMEs of the states' frames.
    frames: 30,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "button-state-frames",
    swf: (abc) => clipsOf(abc, [[1, "Clip", [[], [], []]]], [[], []]),
    script: "ButtonStateFrames",
    // Flash's harness counts the EXIT_FRAMEs of the states' frames.
    frames: 80,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "button-state-restart",
    swf: buttonStateRestart,
    script: "ButtonStateRestart",
    // Flash's harness counts the EXIT_FRAMEs of the gotos' frames.
    frames: 135,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "button-state-restart-v9",
    swf: (abc) => buttonStateRestart(abc, 9),
    script: "ButtonStateRestart",
    frames: 20,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
    root: true,
  },
  {
    name: "fresh-clips",
    build: freshClips,
    frames: 5,
    capture: [2, 3],
    tolerance: 0,
    maxOutliers: 0,
  },
  {
    name: "fresh-clips-v9",
    build: (compile) => freshClips(compile, 9),
    frames: 5,
    capture: [],
    tolerance: 0,
    maxOutliers: 0,
  },
];
