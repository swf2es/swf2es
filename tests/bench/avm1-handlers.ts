// What AVM1's event handlers cost (docs/avm1.md, "Remembered handlers"),
// in fresh node processes, two built checkouts interleaved: frames of
// thousands of clips that have none, have one, or are looked at again
// every frame, and scripts setting properties, each set a chance that a
// handler was given. No rendering: frame times are the player's alone.
//
//   node tests/bench/avm1-handlers.ts [<checkout A> <checkout B>] [runs, 5] [scene...]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { flashAssembler, script } from "../avm1-script.ts";
import * as w from "../swf-writer.ts";

const here = fileURLToPath(new URL("../../", import.meta.url));

/** 5,000 clips of a class two below MovieClip, none with a handler. */
const CLASSED = `function K() {} K.prototype = new MovieClip();
function L() {} L.prototype = new K(); Object.registerClass("clip", L);
for (var i = 0; i < 5000; i++) { attachMovie("clip", "c" + i, i); }`;

/** A clip whose onEnterFrame runs `inner` 200,000 times on `o`, which `setup` makes. */
const sets = (setup: string, inner: string) => `${setup}
createEmptyMovieClip("driver", 9000).onEnterFrame = function () {
  var o = _root.o;
  for (var i = 0; i < 200000; i++) { ${inner} }
};`;

/** `count` siblings of a drawn square, each asked for a hit, its place on the stage and its bounds a frame, `each` after. */
const byPath = (count: number, each: string) => `var n = 0; var all = [];
for (var i = 0; i < ${count}; i++) {
  var c = createEmptyMovieClip("bullet" + i, i); c._x = i % 90; all.push(c);
  c.beginFill(255); c.lineTo(9, 0); c.lineTo(9, 9); c.lineTo(0, 9); c.endFill();
}
createEmptyMovieClip("driver", 9000).onEnterFrame = function () { _root.frame(); };
frame = function () {
  for (var i = 0; i < ${count}; i++) {
    var c = all[i];
    if (c.hitTest(40, 5, false)) { c._y = 1; }
    var p = {x: 0, y: 0}; c.localToGlobal(p); c.getBounds(_root);
    ${each}
  }
};`;

/** Each scene's script, and the frames it is warmed up and timed over. */
const SCENES: Record<string, [string, number, number]> = {
  // Clips.
  bare: [`for (var i = 0; i < 5000; i++) { createEmptyMovieClip("c" + i, i); }`, 600, 1500],
  classed: [CLASSED, 600, 1500],
  handled: [
    `for (var i = 0; i < 2000; i++) {
      createEmptyMovieClip("c" + i, i).onEnterFrame = function () { this.v = 1; };
    }`,
    600,
    1500,
  ],
  given: [
    `${CLASSED} var z = {};
    createEmptyMovieClip("driver", 9000).onEnterFrame = function () { _root.z.onLoad = 1; };`,
    600,
    1500,
  ],
  // Sets: of plain names, of others beginning with "on", of handlers', and of a clip's variables.
  plain: [sets("var o = {a: 1, b: 2, c: 3, d: 4};", "o.a = i; o.b = i; o.c = i; o.d = i;"), 40, 60],
  on: [
    sets(
      "var o = {onA: 1, once: 2, online: 3, onto: 4};",
      "o.onA = i; o.once = i; o.online = i; o.onto = i;",
    ),
    40,
    60,
  ],
  handler: [
    sets(
      "var o = {onLoad: 1, onData: 2, onPress: 3, onKeyUp: 4};",
      "o.onLoad = i; o.onData = i; o.onPress = i; o.onKeyUp = i;",
    ),
    40,
    60,
  ],
  variable: [
    sets(`var o = createEmptyMovieClip("v", 1); o.a = 1; o.b = 2;`, "o.a = i; o.b = i;"),
    40,
    60,
  ],
  added: [sets("var o;", "var p = {x: i, y: i};"), 40, 60],
  // The natives that take a clip by its path (docs/avm1.md): each of many siblings, their names
  // their own, asked in a frame, while nothing comes or goes and while clips do.
  paths: [byPath(1000, ""), 100, 200],
  pathsMade: [
    byPath(1000, `if (i % 50 == 0) { n++; attachMovie("clip", "n" + n, 5000 + i); }`),
    100,
    200,
  ],
  pathsFew: [
    byPath(100, `if (i % 5 == 0) { n++; attachMovie("clip", "n" + n, 5000 + i); }`),
    600,
    1500,
  ],
  // Sorted by depth each frame, as a game sorts what stands before what, and asked for a hit.
  sorted: [
    `var k = 0; for (var i = 0; i < 300; i++) { attachMovie("clip", "u" + i, 1000 + i); }
createEmptyMovieClip("driver", 9000).onEnterFrame = function () { _root.frame(); };
frame = function () {
  k++;
  for (var i = 0; i < 300; i++) {
    var c = _root["u" + i]; c.swapDepths(1000 + ((i * 7 + k) % 300)); c.hitTest(5, 5);
  }
};`,
    300,
    900,
  ],
};

const median = (v: number[]) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)];

if (process.argv[2] === "--child") {
  const [, , , checkout, scene] = process.argv;
  const built = (path: string) => pathToFileURL(join(checkout, "packages", path)).href;
  const { createCodegen } = (await import(
    built("codegen/dist/index.js")
  )) as typeof import("../../packages/codegen/dist/index.js");
  const { Avm1 } = (await import(
    built("player/dist/avm1/avm1.js")
  )) as typeof import("../../packages/player/dist/avm1/avm1.js");
  const { Player } = (await import(
    built("player/dist/player.js")
  )) as typeof import("../../packages/player/dist/player.js");
  const codegen = await createCodegen(
    await WebAssembly.compile(readFileSync(join(checkout, "packages/codegen/dist/codegen.wasm"))),
  );
  const [source, warm, timed] = SCENES[scene];
  const swf = w.swf({
    version: 8,
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.exportAssets([[1, "clip"]]),
      w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  });
  const errors: string[] = [];
  const player = new Player(
    swf,
    null,
    new Avm1(codegen, {
      print() {},
      onUncaught: (error) => errors.push(String(error)),
      realTime: null,
      audio: null,
    }),
  );
  await player.start();
  for (let i = 0; i < warm; i++) {
    player.tick(false);
  }

  const times: number[] = [];
  for (let i = 0; i < timed; i++) {
    const begin = performance.now();
    player.tick(false);
    times.push(performance.now() - begin);
  }

  assert.deepEqual(errors, []);
  console.log(median(times));
} else {
  const [a, b] = [process.argv[2] ?? here, process.argv[3] ?? here].map((d) => resolve(d));
  const runs = Number(process.argv[4] ?? 5);
  const chosen = process.argv.slice(5);
  const self = fileURLToPath(import.meta.url);
  for (const scene of chosen.length > 0 ? chosen : Object.keys(SCENES)) {
    assert.ok(SCENES[scene], `no scene ${scene}: ${Object.keys(SCENES).join(", ")}`);
    const results: [number[], number[]] = [[], []];
    for (let r = 0; r < runs; r++) {
      for (const side of r % 2 === 0 ? [0, 1] : [1, 0]) {
        const args = [self, "--child", [a, b][side], scene];
        const out = execFileSync(process.execPath, args, { encoding: "utf8" });
        results[side].push(Number(out.trim().split("\n").at(-1)));
      }
    }

    const [x, y] = results.map((v) => `${median(v).toFixed(3)} ms`);
    console.log(`${scene.padEnd(10)} ${x.padStart(12)} ${y.padStart(12)}  a frame, A and B`);
  }
}
