// AVM1's ImportAssets in node: a clip another SWF exports, imported under an
// id of the importer's and attached by its name, plays its own SWF's
// actions, and nothing of the other SWF's root runs. What the names of a
// library's characters find is in the player's avm1-shared-* cases, traced
// in Flash, but for what adl cannot tell.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createCodegen } from "@swf2es/codegen";
import { readSwf } from "@swf2es/format";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import { Avm1Imports } from "../../../../packages/player/dist/avm1/imports.js";
import type { Avm1Options } from "../../../../packages/player/dist/avm1/options.js";
import { Container } from "../../../../packages/player/dist/display/display.js";
import { Player } from "../../../../packages/player/dist/player.js";
import {
  INPUT_STEPS,
  INPUT_TOLD,
  importedClips,
  importedData,
  importedInput,
  imports,
} from "../../../avm1-imported-clips.ts";
import { flashAssembler, script } from "../../../avm1-script.ts";
import * as w from "../../../swf-writer.ts";

const codegen = await createCodegen(
  await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  ),
);
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const as1 = (source: string) => w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);

test("an imported clip is attached by its name under the importer's id and plays its own SWF's actions", async () => {
  const library = w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [
      // Back to its importer: a cycle, which fetches nothing more.
      w.importAssets("test.swf", []),
      w.sprite(2, 1, [as1(`trace("box " + this._name);`), w.showFrame(), w.end()]),
      w.exportAssets([[2, "box"]]),
      as1(`trace("library root");`),
      w.showFrame(),
      w.end(),
    ],
  });
  const swf = w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [
      w.importAssets("lib/box.swf", [[9, "box"]]),
      as1(`var b = attachMovie("box", "b", 1); trace(typeof b);`),
      w.showFrame(),
      w.end(),
    ],
  });
  const lines: string[] = [];
  const fetched: string[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    realTime: null,
    audio: null,
    url: "file:///t/test.swf",
    fetch: (request) => {
      fetched.push(request.url);
      return Promise.resolve({ bytes: library, status: 200, headers: [] });
    },
  });
  const player = new Player(swf, null, avm1);
  await player.start();
  player.tick();

  assert.deepEqual(fetched, ["file:///t/lib/box.swf"]);
  assert.deepEqual(lines, ["movieclip", "box b"]);
});

const movie = (tags: Uint8Array[]) =>
  w.swf({
    version: 8,
    width: 10,
    height: 10,
    frameCount: 1,
    tags: [...tags, w.showFrame(), w.end()],
  });

/** A player of `swf`, at file:///t/test.swf, whose fetches find `files` by their names there. */
function importing(swf: Uint8Array, files: Record<string, Uint8Array>, options: Avm1Options = {}) {
  const lines: string[] = [];
  const fetched: string[] = [];
  const avm1 = new Avm1(codegen, {
    print: (line) => lines.push(line),
    realTime: null,
    audio: null,
    url: "file:///t/test.swf",
    fetch: (request) => {
      fetched.push(request.url);
      const bytes = files[request.url.slice("file:///t/".length)];
      return Promise.resolve(
        bytes ? { bytes, status: 200, headers: [] } : { bytes: null, status: 404, headers: [] },
      );
    },
    ...options,
  });

  return { player: new Player(swf, null, avm1), lines, fetched };
}

/** Whether `promise` settles within two seconds. */
function settles(promise: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), 2000);
    }),
  ]).finally(() => clearTimeout(timer));
}

test("two libraries that import each other are each fetched once and the importer starts", async () => {
  const b = movie([
    w.importAssets("c.swf", [[20, "c"]]),
    w.sprite(2, 1, [as1(`trace("b " + this._name);`), w.showFrame(), w.end()]),
    w.exportAssets([[2, "b"]]),
  ]);
  const c = movie([
    w.importAssets("b.swf", [[21, "b"]]),
    w.sprite(2, 1, [as1(`trace("c " + this._name);`), w.showFrame(), w.end()]),
    w.exportAssets([[2, "c"]]),
  ]);
  const root = movie([
    w.importAssets("b.swf", [[9, "b"]]),
    w.importAssets("c.swf", [[10, "c"]]),
    as1(`attachMovie("b", "one", 1); attachMovie("c", "two", 2); trace("started");`),
  ]);
  const { player, lines, fetched } = importing(root, { "b.swf": b, "c.swf": c });

  assert.equal(await settles(player.start()), true, "start() never resolved");
  player.tick();
  assert.deepEqual(fetched.sort(), ["file:///t/b.swf", "file:///t/c.swf"]);
  assert.deepEqual(lines, ["started", "b one", "c two"]);
});

/** DoInitAction: `sprite`'s #initclip, compiled from `source`. */
const init = (sprite: number, source: string) =>
  w.doInitAction(sprite, [...script(source, 8)(flashAssembler()).end().bytes()]);

test("an imported SWF's exports are its own code's, and its #initclip runs where the importer imports it", async () => {
  const library = movie([
    w.sprite(3, 1, [w.showFrame(), w.end()]),
    w.defineSound(4, { rate: 0, samples: 5512 }, new Uint8Array(5512)),
    w.sprite(2, 1, [
      as1(`var i = this.attachMovie("inner", "i", 1); trace("inner " + typeof i);
var s = new Sound(this); s.attachSound("snd"); trace("sound " + (s.duration > 0));`),
      w.showFrame(),
      w.end(),
    ]),
    w.exportAssets([
      [2, "box"],
      [3, "inner"],
      [4, "snd"],
    ]),
    init(2, `trace("library init");`),
  ]);
  // The importer's #initclip before its ImportAssets runs first, as the corpus's do_init_action_child.
  const root = movie([
    w.sprite(6, 1, [w.showFrame(), w.end()]),
    init(6, `trace("root init before");`),
    w.importAssets("lib.swf", [[9, "box"]]),
    w.sprite(5, 1, [w.showFrame(), w.end()]),
    init(5, `trace("root init");`),
    as1(`trace("root frame"); attachMovie("box", "b", 1);`),
  ]);
  const { player, lines } = importing(root, { "lib.swf": library });
  await player.start();
  player.tick();

  assert.deepEqual(lines, [
    "root init before",
    "library init",
    "root init",
    "root frame",
    "inner movieclip",
    "sound true",
  ]);
});

test("a movie loadMovie loads has its imports, their #initclip run as it arrives", async () => {
  const library = movie([
    w.sprite(2, 1, [as1(`trace("box in " + this._parent._name);`), w.showFrame(), w.end()]),
    w.exportAssets([[2, "box"]]),
    init(2, `trace("library init");`),
  ]);
  const child = movie([
    w.importAssets("lib.swf", [[9, "box"]]),
    as1(`trace("child frame"); attachMovie("box", "b", 1);`),
  ]);
  const root = movie([as1(`createEmptyMovieClip("holder", 1); holder.loadMovie("child.swf");`)]);
  const { player, lines, fetched } = importing(root, { "child.swf": child, "lib.swf": library });
  await player.start();

  for (let i = 0; i < 10 && lines.length < 3; i++) {
    player.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.deepEqual(fetched, ["file:///t/child.swf", "file:///t/lib.swf"]);
  assert.deepEqual(lines, ["library init", "child frame", "box in holder"]);
});

test("Object.registerClass applies to an imported clip by its name, the last registration winning", async () => {
  const library = movie([
    w.sprite(2, 1, [w.showFrame(), w.end()]),
    w.exportAssets([[2, "box"]]),
    init(
      2,
      `_global.LibBox = function () { trace("LibBox"); };
LibBox.prototype = new MovieClip();
Object.registerClass("box", LibBox);`,
    ),
  ]);
  const root = movie([
    w.importAssets("lib.swf", [[9, "box"]]),
    as1(`var a = attachMovie("box", "a", 1); trace(a instanceof LibBox);
function Box() { trace("Box"); }
Box.prototype = new MovieClip();
Object.registerClass("box", Box);
var b = attachMovie("box", "b", 2); trace(b instanceof Box);`),
  ]);
  const { player, lines } = importing(root, { "lib.swf": library });
  await player.start();
  player.tick();

  assert.deepEqual(lines, ["LibBox", "true", "Box", "true"]);
});

test("an import that failed to come is asked for again by the next movie that imports it", async () => {
  const library = movie([w.sprite(2, 1, [w.showFrame(), w.end()]), w.exportAssets([[2, "box"]])]);
  const importer = readSwf(movie([w.importAssets("lib.swf", [[9, "box"]])]));
  let reads = 0;
  const imports = new Avm1Imports(
    async () => (++reads === 1 ? null : readSwf(library)),
    "file:///t/",
    null,
  );

  assert.equal((await imports.gather(importer, "file:///t/a.swf")).length, 0);
  assert.equal((await imports.gather(importer, "file:///t/b.swf")).length, 1);
  assert.equal((await imports.gather(importer, "file:///t/c.swf")).length, 1);
  assert.equal(reads, 2);
});

test("each import's #initclip runs after the importer's before its tag, and before those after it", async () => {
  const library = (name: string) =>
    movie([
      w.sprite(2, 1, [w.showFrame(), w.end()]),
      w.exportAssets([[2, name]]),
      init(2, `trace("${name} init");`),
    ]);
  const root = movie([
    w.sprite(5, 1, [w.showFrame(), w.end()]),
    init(5, `trace("a init");`),
    w.importAssets("x.swf", [[9, "x"]]),
    w.sprite(6, 1, [w.showFrame(), w.end()]),
    init(6, `trace("b init");`),
    w.importAssets("y.swf", [[10, "y"]]),
    w.sprite(7, 1, [w.showFrame(), w.end()]),
    init(7, `trace("c init");`),
    as1(`trace("root frame");`),
  ]);
  const { player, lines } = importing(root, { "x.swf": library("x"), "y.swf": library("y") });
  await player.start();

  assert.deepEqual(lines, ["a init", "x init", "b init", "y init", "c init", "root frame"]);
});

test("a name two libraries have, which the importer imports of neither, is the first import's", async () => {
  // Flash asks them in no order of theirs: the first in nearly every run over HTTP, where the
  // projector asks for the library's own imports before the importer's next one, others from files.
  const library = (name: string, tags: Uint8Array[] = []) =>
    movie([
      ...tags,
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.sprite(2, 1, [as1(`trace(_name + " of ${name}");`), w.showFrame(), w.end()]),
      w.exportAssets([
        [1, name],
        [2, "both"],
        ...(name === "one" ? [] : [[2, "later"] as [number, string]]),
      ]),
    ]);
  const files = {
    "one.swf": library("one", [w.importAssets("deep.swf", [[20, "deep"]])]),
    "deep.swf": library("deep"),
    "two.swf": library("two"),
  };
  const root = movie([
    w.importAssets("one.swf", [[9, "one"]]),
    w.importAssets("two.swf", [[10, "two"]]),
    as1(`attachMovie("both", "a", 1); attachMovie("later", "b", 2);`),
  ]);
  const { player, lines } = importing(root, files);
  await player.start();
  player.tick();

  assert.deepEqual(lines.sort(), ["a of one", "b of deep"]);
});

test("of an imported SWF's images, those its exports are or show are decoded", async () => {
  // A GIF by its first bytes, told by its last.
  const image = (id: number) =>
    w.tag(21, Uint8Array.from([id, 0, 0x47, 0x49, 0x46, 0x38, id]), true);
  const fill = (bitmap: number) => ({ bitmap, type: 0x41 as const });
  const corners: w.PathCommand[] = [
    { move: [0, 0] },
    { line: [200, 0] },
    { line: [200, 200] },
    { line: [0, 0] },
  ];
  const filled = (id: number, bitmap: number) =>
    w.shape({
      id,
      bounds: [0, 200, 0, 200],
      fills: [fill(bitmap)],
      paths: [{ fill1: 1, commands: corners }],
    });
  const sprite = (id: number, ...frames: number[]) =>
    w.sprite(id, frames.length, [
      ...frames.flatMap((character, i) => [w.place({ depth: i + 1, character }), w.showFrame()]),
      w.end(),
    ]);
  const library = movie([
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(image),
    filled(12, 2),
    w.morphShape({
      id: 13,
      startBounds: [0, 200, 0, 200],
      endBounds: [0, 200, 0, 200],
      fills: [fill(3)],
      start: [{ fill1: 1, commands: corners }],
      end: [corners],
    }),
    filled(14, 4),
    w.button2Records(24, [{ states: 2, character: 14 }]),
    w.shape({
      id: 15,
      version: 4,
      bounds: [0, 200, 0, 200],
      fills: [],
      lines: [{ width: 20, color: 0, fill: fill(5) }],
      paths: [{ fill1: 0, line: 1, commands: corners }],
    }),
    filled(17, 7),
    filled(18, 8),
    // Its last frames' characters, a clip in it, and what that places.
    sprite(20, 12, 13),
    sprite(21, 24, 20, 15),
    // On the root, which an import makes none of, and in a clip nothing exports.
    w.place({ depth: 1, character: 17 }),
    sprite(22, 18),
    w.exportAssets([
      [1, "picture"],
      [21, "clip"],
    ]),
  ]);
  const decoded: number[] = [];
  const { player, lines } = importing(
    movie([
      w.importAssets("library.swf", [[9, "clip"]]),
      as1(`var c = attachMovie("clip", "c", 1); trace(typeof c + " " + c._totalframes);`),
    ]),
    { "library.swf": library },
    {
      decodeImage: async (data) => {
        decoded.push(data[data.length - 1]);
        return { width: 1, height: 1, rgba: new Uint8Array(4) };
      },
    },
  );
  await player.start();

  assert.deepEqual(lines, ["movieclip 3"]);
  assert.deepEqual(decoded.sort(), [1, 2, 3, 4, 5]);
});

test("a library with none of the names an import asks for is not used at all", async () => {
  const library = movie([
    w.sprite(2, 1, [w.showFrame(), w.end()]),
    w.exportAssets([[2, "box"]]),
    init(2, `trace("library init");`),
  ]);
  for (const assets of [[], [[9, "nope"]]] as [number, string][][]) {
    const root = movie([
      w.importAssets("lib.swf", assets),
      as1(`trace(typeof attachMovie("box", "b", 1));`),
    ]);
    const { player, lines } = importing(root, { "lib.swf": library });
    await player.start();

    assert.deepEqual(lines, ["undefined"]);
  }
});

test("a SWF imports by the tag of its version alone", async () => {
  const library = movie([w.sprite(2, 1, [w.showFrame(), w.end()]), w.exportAssets([[2, "box"]])]);
  for (const [version, tag, found] of [
    [6, 57, "movieclip"],
    [7, 57, "movieclip"],
    [7, 71, "undefined"],
    [8, 57, "undefined"],
    [8, 71, "movieclip"],
    [9, 57, "undefined"],
  ] as const) {
    const root = w.swf({
      version,
      width: 10,
      height: 10,
      frameCount: 1,
      tags: [
        // ImportAssets2 is what this writes for a SWF 8.
        imports(tag === 57 ? 7 : 8, "lib.swf", [[9, "box"]]),
        w.doAction([
          ...script(
            `trace(typeof attachMovie("box", "b", 1));`,
            version,
          )(flashAssembler())
            .end()
            .bytes(),
        ]),
        w.showFrame(),
        w.end(),
      ],
    });
    const { player, lines } = importing(root, { "lib.swf": library });
    await player.start();

    assert.deepEqual(lines, [found], `tag ${tag} in a SWF ${version}`);
  }
});

test("the global Sound finds the main movie's sounds, whichever SWF's code asks", async () => {
  const sound = (id: number, tenths: number) => {
    const samples = Math.round(551.25 * tenths);

    return w.defineSound(id, { rate: 0, samples }, new Uint8Array(samples));
  };
  const ask = (who: string) => `_global.${who} = function () {
  var told = "${who}:", names = ["main", "child", "library"];
  for (var i = 0; i < 3; i++) {
    var s = new Sound();
    s.attachSound(names[i]);
    told += " " + (s.duration == undefined ? "-" : Math.round(s.duration / 100));
  }
  trace(told);
};`;
  const child = movie([sound(2, 2), w.exportAssets([[2, "child"]]), as1(ask("child"))]);
  const library = movie([
    sound(3, 3),
    w.sprite(4, 1, [as1(ask("library")), w.showFrame(), w.end()]),
    w.exportAssets([
      [3, "library"],
      [4, "asker"],
    ]),
  ]);
  const root = movie([
    w.importAssets("lib.swf", [[9, "asker"]]),
    sound(1, 1),
    w.exportAssets([[1, "main"]]),
    w.place({ depth: 1, character: 9 }),
    as1(`${ask("main")}
createEmptyMovieClip("h", 1).loadMovie("child.swf");
onEnterFrame = function () {
  if (_global.child != undefined) {
    _global.main(); _global.child(); _global.library();
    delete onEnterFrame;
  }
};`),
  ]);
  const { player, lines } = importing(root, { "child.swf": child, "lib.swf": library });
  await player.start();
  for (let i = 0; i < 40 && lines.length < 3; i++) {
    player.tick();
    await new Promise((resolve) => setTimeout(resolve, 2));
  }

  assert.deepEqual(lines, ["main: 1 - -", "child: 1 - -", "library: 1 - -"]);
});

/** The libraries of `display` and the containers under it. */
function librariesUnder(display: Container, into = new Set<object>()): Set<object> {
  if (display.library) {
    into.add(display.library);
  }

  for (const child of display.children) {
    if (child instanceof Container) {
      librariesUnder(child, into);
    }
  }

  return into;
}

test("what a loaded movie imported goes with it, and a later movie's import runs its #initclip again", async () => {
  const library = movie([
    w.sprite(2, 1, [as1(`trace("box in " + this._parent._name);`), w.showFrame(), w.end()]),
    w.exportAssets([[2, "box"]]),
    init(2, `trace("library init");`),
  ]);
  const child = movie([
    w.importAssets("lib.swf", [[9, "box"]]),
    as1(`attachMovie("box", "b", 1);`),
  ]);
  // A clip an unload empties keeps the library it showed till another movie
  // fills it, so another movie takes the importer's place.
  const root = movie([
    as1(`createEmptyMovieClip("holder", 1);
holder.loadMovie("child.swf");
var n = 0;
onEnterFrame = function () {
  n++;
  if (n == 5) { holder.loadMovie("other.swf"); }
  if (n == 30) { holder.loadMovie("child.swf"); }
};`),
  ]);
  const other = movie([as1(`trace("other");`)]);
  const { player, lines } = importing(root, {
    "child.swf": child,
    "lib.swf": library,
    "other.swf": other,
  });
  await player.start();

  const step = async (until: string) => {
    for (let i = 0; i < 60 && !lines.includes(until); i++) {
      player.tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  await step("box in holder");

  const loaded = (() => {
    const own = player.root.library;

    return [...librariesUnder(player.root)].filter((l) => l !== own).map((l) => new WeakRef(l));
  })();
  assert.equal(loaded.length, 2, "the child's library and the one it imported");

  await step("other");
  for (let i = 0; i < 10; i++) {
    player.tick();
  }

  for (let i = 0; i < 3; i++) {
    gc();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  assert.deepEqual(
    loaded.map((ref) => ref.deref() === undefined),
    [true, true],
  );

  lines.length = 0;
  await step("box in holder");

  assert.deepEqual(lines, ["library init", "box in holder"]);
});

// Every import resolves where the movie's own loads do, against the main SWF or the page's base,
// whichever SWF asks (Flash Player 32: the projector from SWF 5 to 9, and the plug-in on a page in
// another directory than the SWF, with a base of `.` and of a directory).
const shelf = movie([
  w.sprite(2, 1, [w.showFrame(), w.end()]),
  w.exportAssets([[2, "box"]]),
  w.importAssets("chained.swf", []),
]);
const asking = (tags: Uint8Array[] = []) =>
  movie([w.importAssets("lib/shelf.swf", [[9, "box"]]), ...tags]);
const bases: [name: string, root: Uint8Array, loaded: string[]][] = [
  ["the main SWF", asking(), []],
  [
    "a SWF loadMovie loads",
    movie([as1(`createEmptyMovieClip("h", 1); h.loadMovie("sub/child.swf");`)]),
    ["sub/child.swf"],
  ],
  [
    "a SWF a loaded one loads",
    movie([as1(`createEmptyMovieClip("h", 1); h.loadMovie("sub/parent.swf");`)]),
    ["sub/parent.swf", "deep/child.swf"],
  ],
  [
    "a SWF MovieClipLoader loads",
    movie([
      as1(`createEmptyMovieClip("h", 1);
var loader = new MovieClipLoader(); loader.loadClip("sub/child.swf", h);`),
    ]),
    ["sub/child.swf"],
  ],
  ["a level's SWF", movie([as1(`loadMovieNum("sub/child.swf", 5);`)]), ["sub/child.swf"]],
  ["level 0's next SWF", movie([as1(`loadMovieNum("sub/child.swf", 0);`)]), ["sub/child.swf"]],
];

for (const [name, root, loaded] of bases) {
  test(`${name} and what it imports import against the movie's base`, async () => {
    const parent = movie([
      as1(`createEmptyMovieClip("g", 1); g.loadMovie("deep/child.swf"); stop();`),
    ]);
    for (const [base, at] of [
      [undefined, "file:///t/"],
      ["file:///page/index.html", "file:///page/"],
      ["file:///page/assets/", "file:///page/assets/"],
    ] as const) {
      const fetched: string[] = [];
      const { player } = importing(
        root,
        {},
        {
          base,
          fetch: async ({ url }) => {
            fetched.push(url);
            const file = url.slice(url.lastIndexOf("/") + 1);
            const bytes = { "parent.swf": parent, "child.swf": asking(), "shelf.swf": shelf }[file];
            return { bytes: bytes ?? null, status: bytes ? 200 : 404, headers: [] };
          },
        },
      );
      await player.start();
      const wanted = [...loaded, "lib/shelf.swf", "chained.swf"].map((file) => at + file);
      for (let i = 0; i < 100 && fetched.length < wanted.length; i++) {
        player.tick();
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      assert.deepEqual(fetched, wanted);
      player.destroy();
    }
  });
}

test("the user's events run an imported clip's clip actions, its importer's, and an imported button's own", async () => {
  for (const version of [6, 8]) {
    const { swf, files } = importedInput(
      version,
      "input",
      "_global.say = function (told) { trace(told); };",
    );
    const { player, lines } = importing(swf, files);
    await player.start();
    player.tick();
    for (const step of INPUT_STEPS) {
      if (step[0] === "key") {
        const key = {
          keyCode: step[1].toUpperCase().charCodeAt(0),
          charCode: step[1].charCodeAt(0),
        };
        player.keyboard?.handle("down", key);
        player.keyboard?.handle("up", key);
      } else {
        player.pointer?.handle(step[0], { x: step[1], y: step[2], button: 0 });
      }
    }

    // A key goes to the clips the lowest first here, as in Ruffle, and the newest first in Flash.
    const keys = (told: string[]) => told.filter((line) => line.includes(" key")).sort();
    const pointer = (told: string[]) => told.filter((line) => !line.includes(" key"));
    assert.deepEqual(pointer(lines), pointer(INPUT_TOLD));
    assert.deepEqual(keys(lines), keys(INPUT_TOLD));
    player.destroy();
  }
});

test("an imported clip hears its data event in SWF 5 and 6 too, as in the projector", async () => {
  // adl, whose cases have SWF 7 and 8, tells a SWF 5 or 6 that AS3 loaded no data event.
  for (const version of [5, 6]) {
    const { swf, files } = importedData(version, "data");
    const { player, lines } = importing(swf, files);
    await player.start();
    for (let i = 0; i < 20 && lines.length < 2; i++) {
      player.tick();
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    assert.deepEqual(lines, ["main", "data box yes"]);
    player.destroy();
  }
});

test("a place's clip actions are its own SWF's where a loaded SWF imports", async () => {
  const { swf, files } = importedClips(8, "clips");
  const alone = importing(swf, files);
  await alone.player.start();
  const root = movie([as1(`createEmptyMovieClip("h", 1); h.loadMovie("child.swf"); stop();`)]);
  const loaded = importing(root, { ...files, "child.swf": swf });
  await loaded.player.start();
  for (let i = 0; i < 40 && !loaded.lines.includes("main unload copy library"); i++) {
    alone.player.tick();
    loaded.player.tick();
    await new Promise((resolve) => setTimeout(resolve, 2));
  }

  const told = (lines: string[]) =>
    lines.filter((line) => /^\w+ (load|unload|construct) /.test(line));
  assert.ok(told(alone.lines).includes("main load box undefined"));
  assert.deepEqual(told(loaded.lines).sort(), told(alone.lines).sort());
});
