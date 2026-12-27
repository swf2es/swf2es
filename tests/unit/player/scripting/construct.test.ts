// Classes that cannot be made (construct.ts). A document class that cannot
// be a root (rootClass): Flash Player 32's projectors, release and debug,
// run its script, trace TypeError #2023 with the class's local name, call no
// constructor, tell no UncaughtErrorEvent and stop, the movie that loaded it
// too. One that is not there, or whose script throws, leaves its symbol, the
// root among them, a MovieClip (boundClass), and the movie plays on.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import type { DisplayObject } from "../../../../packages/player/dist/display/display.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-construct/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/**
 * The SWF of the class `name` in package `pkg` with `source`, run for
 * `frames` frames; `inner`, a SWF, is what it loads from any URL. What it
 * traced, the errors the host was told of, as their strings, and whether
 * the player halted.
 */
async function play(
  name: string,
  source: string,
  frames: number,
  { inner, host = true }: { inner?: Uint8Array; host?: boolean } = {},
): Promise<{ lines: string[]; told: string[]; halted: boolean; thrown: unknown }> {
  const lines: string[] = [];
  const raw: unknown[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: host ? (error) => raw.push(error) : undefined,
    url: "http://example.test/main.swf",
    realTime: null,
    debugger: true,
    fetch: async () =>
      inner
        ? { bytes: inner, status: 200, headers: [] }
        : { bytes: null, status: 404, headers: [] },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)(name, source), frames, name), scripting);
  let thrown: unknown = null;
  try {
    await player.start();
    for (let i = 1; i < frames; i++) {
      await scripting.settled();
      player.tick();
      player.advance(1000);
    }
  } catch (error) {
    thrown = error;
  }

  const told = raw.map((error) => scripting.rt.toString(error as never));
  const halted = scripting.halted;
  player.destroy();
  return { lines, told, halted, thrown };
}

/** A class `name` of no display object's, whose script and constructor trace, and set a timer. */
const plain = (name: string, base = "") => `package {
  import flash.display.Shape;
  import flash.utils.setTimeout;
  public class ${name} ${base} {
    trace("static init");
    setTimeout(function ():void { trace("timer"); }, 1);
    public function ${name}() { trace("constructor"); }
  }
}
trace("script init");`;

test("a document class that is no Sprite is TypeError #2023, its constructor never called", {
  skip,
}, async () => {
  const { lines, told, halted } = await play("NotSprite", plain("NotSprite"), 3);

  assert.deepEqual(lines, ["static init", "script init"]);
  assert.deepEqual(told, [
    "TypeError: Error #2023: Class NotSprite$ must inherit from Sprite to link to the root.",
  ]);
  assert.equal(halted, true);
});

test("a display object that is no Sprite cannot be the root either", { skip }, async () => {
  const { lines, told } = await play("ShapeRoot", plain("ShapeRoot", "extends Shape"), 2);

  assert.deepEqual(lines, ["static init", "script init"]);
  assert.deepEqual(told, [
    "TypeError: Error #2023: Class ShapeRoot$ must inherit from Sprite to link to the root.",
  ]);
});

test("a host without onUncaught gets the error thrown from start", { skip }, async () => {
  const { lines, told, thrown, halted } = await play("Thrown", plain("Thrown"), 1, {
    host: false,
  });

  assert.deepEqual(lines, ["static init", "script init"]);
  assert.deepEqual(told, []);
  assert.equal(halted, true);
  assert.ok(thrown !== null);
});

test("a loaded SWF's root that is no Sprite stops the movie that loaded it", {
  skip,
}, async () => {
  const inner = bare(compiler(out)("Inner", plain("Inner")), 1, "Inner");
  const { lines, told, halted } = await play(
    "Outer",
    `package {
      import flash.display.*;
      import flash.events.*;
      import flash.net.*;
      public class Outer extends Sprite {
        public function Outer() {
          var loader:Loader = new Loader();
          loader.contentLoaderInfo.addEventListener(Event.INIT, function (e:Event):void { trace("init"); });
          loader.contentLoaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR,
            function (e:UncaughtErrorEvent):void { trace("heard"); });
          loaderInfo.uncaughtErrorEvents.addEventListener(UncaughtErrorEvent.UNCAUGHT_ERROR,
            function (e:UncaughtErrorEvent):void { trace("heard by the main SWF"); });
          var frame:int = 0;
          addEventListener(Event.ENTER_FRAME, function (e:Event):void { trace("frame " + ++frame); });
          loader.load(new URLRequest("inner.swf"));
        }
      }
    }`,
    6,
    { inner },
  );

  assert.equal(halted, true);
  assert.deepEqual(told, [
    "TypeError: Error #2023: Class Inner$ must inherit from Sprite to link to the root.",
  ]);
  // Its script ran; nothing of either SWF after it.
  const at = lines.indexOf("static init");
  assert.ok(at >= 0, lines.join("\n"));
  assert.deepEqual(lines.slice(at), ["static init", "script init"]);
});

test("nothing of the movie plays on once it halted: no listener, later load or sound", {
  skip,
}, async () => {
  const bad = bare(compiler(out)("Bad", plain("Bad")), 1, "Bad");
  const good = bare(
    compiler(out)(
      "Good",
      `package { import flash.display.Sprite; public class Good extends Sprite {
        public function Good() { trace("the later load"); } } }`,
    ),
    1,
    "Good",
  );
  const main = `package {
    import flash.display.*;
    import flash.events.*;
    import flash.media.Sound;
    import flash.net.URLRequest;
    public class Halting extends Sprite {
      public function Halting() {
        var sound:Sound = new Sound();
        sound.addEventListener(SampleDataEvent.SAMPLE_DATA, function (e:SampleDataEvent):void {
          for (var i:int = 0; i < 4096; i++) { e.data.writeFloat(0); e.data.writeFloat(0); }
        });
        sound.play();
        stage.addEventListener(MouseEvent.CLICK, function (e:Event):void { trace("click"); });
        stage.addEventListener(KeyboardEvent.KEY_DOWN, function (e:Event):void { trace("key"); });
        new Loader().load(new URLRequest("bad.swf"));
        new Loader().load(new URLRequest("good.swf"));
      }
    }
  }`;
  const lines: string[] = [];
  let playing = 0;
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: () => {},
    url: "http://example.test/main.swf",
    realTime: null,
    fetch: async (request) => ({
      bytes: request.url.endsWith("bad.swf") ? bad : good,
      status: 200,
      headers: [],
    }),
    audio: {
      decode: async () => {
        throw new Error("unexpected decode");
      },
      stream: () => {
        playing++;
        return {
          positionMs: 0,
          append() {},
          finish() {},
          setMix() {},
          stop() {
            playing--;
          },
        };
      },
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("Halting", main), 1, "Halting"), scripting);
  const at = { x: 5, y: 5, buttons: 0 };
  const input = () => {
    player.pointer?.handle("move", at);
    player.pointer?.handle("down", { ...at, buttons: 1 });
    player.pointer?.handle("up", at);
    player.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
  };
  await player.start();
  input();
  assert.deepEqual(lines.splice(0), ["click", "key"]);
  assert.equal(playing, 1);

  for (let i = 0; i < 4; i++) {
    await scripting.settled();
    player.tick();
  }

  input();
  assert.equal(scripting.halted, true);
  assert.deepEqual(lines, ["static init", "script init"]);
  assert.equal(playing, 0);
  player.destroy();
});

/**
 * A SWF of `abcs`, each a class by its name and source, run as the SWF
 * loads or lazily, whose symbols are `classes` by id, played for five
 * frames: on its first `late` is placed at depth 1, and a child of no class
 * at 2, on its second another `late` at 3. What it traced, what the host
 * was told, and what the root and its children are at each frame's end.
 */
async function symbols(
  abcs: [name: string, source: string, lazy: boolean][],
  classes: [number, string][],
): Promise<{ lines: string[]; told: string[]; shown: string[] }> {
  const lines: string[] = [];
  const raw: unknown[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    onUncaught: (error) => raw.push(error),
    realTime: null,
    debugger: true,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const compile = compiler(out);
  const swf = w.swf({
    version: 30,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.sprite(2, 1, [w.showFrame(), w.end()]),
      ...abcs.map(([name, source, lazy]) => w.doAbc(compile(name, source), name, lazy)),
      w.symbolClass(classes),
      w.place({ depth: 1, character: 2 }),
      w.place({ depth: 2, character: 1 }),
      w.showFrame(),
      w.place({ depth: 3, character: 2 }),
      w.showFrame(),
      w.end(),
    ],
  });
  const player = new Player(swf, scripting);
  const rt = scripting.rt;
  const className = ({ object }: DisplayObject) =>
    object ? rt.toString(rt.getProperty(object, rt.publicName("constructor"))) : "none";
  const shown: string[] = [];
  await player.start();
  for (let i = 0; i < 4; i++) {
    const { root } = player;
    shown.push(`${className(root)} ${root.currentFrame}: ${root.children.map(className)}`);
    player.tick();
  }

  const told = raw.map((error) => scripting.rt.toString(error as never));
  player.destroy();
  return { lines, told, shown };
}

const CLIP = "[class MovieClip]";

/** A class `name` whose initializer throws. */
const throwing = (name: string) => `package {
  import flash.display.MovieClip;
  public class ${name} extends MovieClip {
    private static const made:int = fail();
    private static function fail():int { trace("${name} runs"); throw new Error("${name}"); }
    public function ${name}() { trace("constructor"); }
  }
}`;

test("a symbol whose class is not there or throws as it is made ready is a MovieClip, told once", {
  skip,
}, async () => {
  const main = `package {
    import flash.display.MovieClip;
    import flash.utils.getDefinitionByName;
    public class Holds extends MovieClip {
      public function Holds() {
        super();
        for each (var name:String in ["Symbol", "Symbol"]) {
          try { trace(getDefinitionByName(name)); } catch (e:Error) { trace(e); }
        }
      }
    }
  }`;
  const plays = [`[class Holds] 1: ${CLIP},${CLIP}`, `[class Holds] 2: ${CLIP},${CLIP},${CLIP}`];
  // As Flash Player 32's projector has them; it runs the script as it reads SymbolClass, before
  // the root is made, and we as the symbol is first placed.
  const failed = await symbols(
    [
      ["Holds", main, false],
      ["Symbol", throwing("Symbol"), true],
    ],
    [
      [2, "Symbol"],
      [0, "Holds"],
    ],
  );
  assert.deepEqual(failed.told, ["Error: Symbol"]);
  assert.deepEqual(failed.shown, [...plays, ...plays]);
  // Code that asks for the class runs its script again each time, and catches the error.
  assert.deepEqual(failed.lines, [
    "Symbol runs",
    ...["Symbol runs", "Error: Symbol"],
    ...["Symbol runs", "Error: Symbol"],
  ]);

  const missing = await symbols(
    [["Holds", main, false]],
    [
      [2, "Symbol"],
      [0, "Holds"],
    ],
  );
  assert.deepEqual(missing.told, ["ReferenceError: Error #1065: Variable Symbol is not defined."]);
  assert.deepEqual(missing.shown, [...plays, ...plays]);
});

test("a SWF whose document class is not there or throws plays as a MovieClip", {
  skip,
}, async () => {
  const plays = [`${CLIP} 1: ${CLIP},${CLIP}`, `${CLIP} 2: ${CLIP},${CLIP},${CLIP}`];
  const missing = await symbols([], [[0, "Nowhere"]]);
  assert.deepEqual(missing.told, ["ReferenceError: Error #1065: Variable Nowhere is not defined."]);
  assert.deepEqual(missing.shown, [...plays, ...plays]);

  const lazy = await symbols([["Root", throwing("Root"), true]], [[0, "Root"]]);
  assert.deepEqual(lazy.told, ["Error: Root"]);
  assert.deepEqual(lazy.shown, [...plays, ...plays]);

  // Not lazy, its script runs as the SWF loads, and again for the class.
  const eager = await symbols([["Root", throwing("Root"), false]], [[0, "Root"]]);
  assert.deepEqual(eager.lines, ["Root runs", "Root runs"]);
  assert.deepEqual(eager.told, ["Error: Root", "Error: Root"]);
  assert.deepEqual(eager.shown, [...plays, ...plays]);
});

test("a script that throws as the SWF loads leaves its other code to play", { skip }, async () => {
  const { told, shown } = await symbols(
    [
      ["First", throwing("First"), false],
      [
        "After",
        "package { import flash.display.MovieClip; public class After extends MovieClip {} }",
        false,
      ],
    ],
    [[0, "After"]],
  );
  assert.deepEqual(told, ["Error: First"]);
  assert.deepEqual(shown.slice(0, 2), [
    `[class After] 1: ${CLIP},${CLIP}`,
    `[class After] 2: ${CLIP},${CLIP},${CLIP}`,
  ]);
});

const ORPHANS = `package {
  import flash.display.MovieClip;
  public dynamic class Kid extends MovieClip {
    public function Kid() { trace("made in", parent.name); }
  }
  public dynamic class Holder extends MovieClip {
    public function Holder() { stop(); }
  }
  public dynamic class Orphans extends MovieClip {
    private var kept:Array = [];
    public function Orphans() {
      make("a", "b", "c", "d");
      addChild(kept[2]);
      send(0, 1, 2, 3);
      addFrameScript(1, function():void {
        send(0, 1, 2, 3);
        make("x", "y", "z");
        send(6, 4, 5);
        trace("sent");
      }, 2, stop);
    }
    private function make(... names):void {
      for each (var name:String in names) {
        var holder:Holder = new Holder();
        holder.name = name;
        kept.push(holder);
      }
    }
    private function send(... which):void {
      for each (var i:int in which) {
        kept[i].gotoAndStop(kept[i].currentFrame == 1 ? 2 : 1);
      }
    }
  }
}`;

test("before version 10 gotos off the list have what they place made in their order, after the list's", {
  skip,
}, async () => {
  // Flash Player 32 makes one loop's in its order, and one in reverse in that. Among some
  // made at other times its order follows neither, and adl's differs.
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), { print: (line) => lines.push(line) });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const swf = w.swf({
    version: 9,
    width: 20,
    height: 20,
    frameCount: 3,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.sprite(2, 2, [
        w.showFrame(),
        w.place({ depth: 1, character: 1, name: "kid" }),
        w.showFrame(),
        w.end(),
      ]),
      w.doAbc(compiler(out)("Orphans", ORPHANS)),
      w.symbolClass([
        [0, "Orphans"],
        [1, "Kid"],
        [2, "Holder"],
      ]),
      w.showFrame(),
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
  const player = new Player(swf, scripting);
  await player.start();
  const first = lines.splice(0);
  player.tick();
  player.tick();
  player.destroy();

  assert.deepEqual(first, ["made in c", "made in a", "made in b", "made in d"]);
  assert.deepEqual(lines, ["sent", "made in z", "made in x", "made in y"]);
});
