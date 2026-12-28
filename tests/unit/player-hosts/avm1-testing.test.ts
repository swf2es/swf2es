// A test's scripting of an ActionScript 1 or 2 SWF in node (playInNode's
// avm1, randomSeed and startDate): hooks added before the first frame that
// wait for their functions, snapshots that change nothing, the calls before
// and after each frame, input between them, the errors a test is told of,
// and runs that repeat.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  type Avm1Call,
  type Avm1Snapshot,
  type Avm1TestMovie,
  type NodePlayer,
  type NodePlayOptions,
  playInNode,
} from "@swf2es/player-hosts/node-play";
import { PageHooks } from "../../../packages/player/dist/avm1/hooks.js";
import type { FetchHost } from "../../../packages/player/dist/hosts.js";
import { flashAssembler, script } from "../../avm1-script.ts";
import * as w from "../../swf-writer.ts";
import { actions, files } from "../player/avm1/network.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

type Handle = { [member: string]: Handle } & ((...args: unknown[]) => unknown);

/** A SWF at 25 frames a second, 40 ms each, of these frames, each its source or its tags. */
const swfOf = (sources: (string | Uint8Array[])[], version = 8): Uint8Array =>
  w.swf({
    version,
    width: 100,
    height: 100,
    frameRate: 25,
    frameCount: sources.length,
    tags: [
      ...sources.flatMap((source) => [
        ...(typeof source === "string" ? [actions(source, version)] : source),
        w.showFrame(),
      ]),
      w.end(),
    ],
  });

interface Run {
  play: NodePlayer;
  movie: Avm1TestMovie;
  lines: string[];
  uncaught: unknown[];
}

/** `swf` stepped by hand, `setUp` its `avm1` option, once its first frame has played. */
async function run(
  swf: Uint8Array,
  setUp: (movie: Avm1TestMovie, lines: string[]) => void = () => {},
  options: NodePlayOptions = {},
): Promise<Run> {
  const lines: string[] = [];
  const uncaught: unknown[] = [];
  let movie: Avm1TestMovie | null = null;
  const play = playInNode(swf, {
    manual: true,
    trace: (line) => lines.push(line),
    onUncaught: (error) => uncaught.push(error),
    ...options,
    avm1(m) {
      movie = m;
      setUp(m, lines);
    },
  });
  await play.ready;
  return { play, movie: movie as unknown as Avm1TestMovie, lines, uncaught };
}

test("a hook added before the first frame takes a call in it, and its snapshot keeps its values", async () => {
  const seen: (Avm1Snapshot | null)[] = [];
  const { play, movie, lines } = await run(
    swfOf([
      `var value = 10;
       function attack(n) { value = n; trace("attack " + value); }
       attack(20);`,
    ]),
    (m) => {
      m.hook("_root", "attack", (call) => {
        seen.push(m.snapshot(call.self));
        return call.original(...call.args);
      });
      assert.deepEqual(m.unattachedHooks(), [{ target: "_root", member: "attack" }]);
    },
  );
  assert.equal(play.frames, 0);
  assert.deepEqual(lines, ["attack 20"]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.values.value, 10);
  assert.equal(movie.snapshot("_root")?.values.value, 20);
  assert.deepEqual(movie.unattachedHooks(), []);
  play.stop();
});

test("a snapshot in a timer's callback runs nothing the frame has queued", async () => {
  let entry: Avm1Snapshot | null = null;
  const { play, movie, lines } = await run(
    swfOf([
      `var value = 10;
       function timer() { trace("timer " + value); value = 15; clearInterval(id); }
       var id = setInterval(timer, 40); trace("frame1");`,
      'value = 20; trace("frame2");',
      'trace("frame3");',
      'stop(); trace("frame4");',
    ]),
    (m) => {
      m.hook("_root", "timer", (call) => {
        entry = m.snapshot("_root");
        return call.original(...call.args);
      });
    },
  );
  await play.step(3);
  assert.deepEqual(lines, ["frame1", "timer 10", "frame2", "frame3", "frame4"]);
  assert.equal((entry as Avm1Snapshot | null)?.values.value, 10);
  assert.equal((entry as Avm1Snapshot | null)?.frame, 2);
  assert.equal(movie.snapshot("_root")?.values.value, 20);
  play.stop();
});

test("a hook's snapshots over frames, each with its time", async () => {
  const seen: unknown[] = [];
  const kept: (Avm1Snapshot | null)[] = [];
  const check = "check(value);";
  const { play } = await run(
    swfOf([
      `var value = 10; function check(v) { return v; } ${check} value = 20;`,
      check,
      `${check} value = 30;`,
      `value = 40; ${check}`,
    ]),
    (m) => {
      let time = -1;
      m.beforeFrame((tick) => {
        time = tick.time;
      });
      m.hook("_root", "check", (call) => {
        kept.push(m.snapshot("_root"));
        seen.push([call.args[0], kept.at(-1)?.values.value, time]);
        return call.original(...call.args);
      });
    },
  );
  assert.equal(seen.length, 1, "before ready");
  await play.step(3);
  assert.deepEqual(seen, [
    [10, 10, 0],
    [20, 20, 40],
    [20, 20, 80],
    [40, 40, 120],
  ]);
  assert.equal(kept[2]?.values.value, 20, "though the frame left it at 30");
  play.stop();
});

test("a snapshot calls no getter and lists what it left out", async () => {
  const { play, movie } = await run(
    swfOf([
      `var reads = 0; var hp = 5; var label = "a"; var on = true; var none = null; var unset;
       this.addProperty("watched", function() { reads++; return 1; }, null);
       function attack() {} var list = [1, 2];
       this.createEmptyMovieClip("hero", 3); var ref = hero;`,
    ]),
  );
  const s = movie.snapshot("_root") as Avm1Snapshot;
  const { $version, ...values } = s.values;
  assert.equal(typeof $version, "string", "Flash's own variable of _level0");
  assert.deepEqual(values, {
    reads: 0,
    hp: 5,
    label: "a",
    on: true,
    none: null,
    unset: undefined,
  });
  assert.deepEqual(s.skipped, {
    watched: "getter",
    attack: "function",
    list: "object",
    ref: "movieclip",
  });
  assert.equal(movie.snapshot("_root.watched.x"), null, "nor on the way");
  assert.equal(movie.snapshot("_root")?.values.reads, 0);
  assert.throws(() => {
    (s.values as Record<string, unknown>).hp = 1;
  }, TypeError);
  play.stop();
});

test("a snapshot's place, depth, frame and identity", async () => {
  const { play, movie } = await run(
    swfOf([
      `this.createEmptyMovieClip("a", 5); a._x = 10; a._y = 20; a._xscale = 200;
       a.createEmptyMovieClip("b", 2); a.b._x = 3.5; a.b._y = 1;
       var p = {x: 1, y: 1}; a.b.localToGlobal(p);
       _global.Hero = function() { this.own = 1; }; Hero.prototype.hp = 9;
       ASSetPropFlags(Hero.prototype, null, 1); var h = new Hero();`,
      `a.removeMovieClip(); this.createEmptyMovieClip("a", 5);`,
    ]),
  );
  const root = movie.snapshot("_root") as Avm1Snapshot;
  const a = movie.snapshot("_root.a") as Avm1Snapshot;
  const b = movie.snapshot("_level0.a.b") as Avm1Snapshot;
  assert.deepEqual([root.path, a.path, b.path], ["_level0", "_level0.a", "_level0.a.b"]);
  assert.deepEqual([root.parent, a.parent, b.parent], [null, root.id, a.id]);
  assert.deepEqual([root.depth, a.depth, b.depth], [-16384, 5, 2]);
  assert.deepEqual([root.frame, a.frame], [1, 0]);
  assert.deepEqual(a.matrix, { a: 2, b: 0, c: 0, d: 1, tx: 10, ty: 20 });
  assert.deepEqual(b.matrix, { a: 1, b: 0, c: 0, d: 1, tx: 3.5, ty: 1 });
  assert.deepEqual(b.worldMatrix, { a: 2, b: 0, c: 0, d: 1, tx: 17, ty: 21 });
  const p = movie.snapshot("_root.p") as Avm1Snapshot;
  assert.deepEqual([p.values.x, p.values.y], [19, 22], "as localToGlobal has (1, 1)");
  assert.deepEqual([p.path, p.depth, p.matrix], [null, null, null]);
  assert.deepEqual(movie.snapshot("_root.h")?.values, { own: 1, hp: 9 }, "its class's too");

  const held = movie.root.a as object;
  await play.step();
  const again = movie.snapshot("_root.a") as Avm1Snapshot;
  assert.notEqual(again.id, a.id);
  assert.equal(movie.snapshot(held)?.id, again.id, "a reference finds the clip at its path");
  assert.equal(movie.snapshot("_root")?.id, root.id);
  assert.equal(movie.snapshot("_root.nobody"), null);
  assert.throws(() => movie.snapshot("hero"), /a path starts with/);
  play.stop();
});

test("frames are numbered from 0, with the time their scripts read", async () => {
  const order: string[] = [];
  const { play, lines } = await run(
    swfOf(["trace(getTimer());", "trace(getTimer());", "trace(getTimer());"]),
    (m, traced) => {
      m.beforeFrame((tick) => order.push(`before ${tick.number} ${tick.time} ${traced.length}`));
      m.onFrame((tick) => order.push(`after ${tick.number} ${tick.time} ${traced.length}`));
    },
  );
  assert.deepEqual(order, ["before 0 0 0", "after 0 0 1"]);
  await play.step(2);
  assert.equal(play.frames, 2);
  assert.deepEqual(order.slice(2), [
    "before 1 40 1",
    "after 1 40 2",
    "before 2 80 2",
    "after 2 80 3",
  ]);
  assert.deepEqual(lines, ["0", "40", "80"]);
  play.stop();
});

test("a hook on a path follows it: made anew, renamed, swapped, removed", async () => {
  const calls: unknown[] = [];
  const make = (depth: number, name: string, tag: string) =>
    `this.createEmptyMovieClip("${name}", ${depth});
     this["${name}"].hit = function() { trace("${tag}"); };`;
  const { play, movie } = await run(
    swfOf([
      `${make(1, "hero", "first")} hero.hit();`,
      `hero.removeMovieClip(); ${make(2, "hero", "second")} hero.hit();`,
      `${make(3, "other", "other")} other.hit(); hero._name = "gone"; other._name = "hero"; hero.hit(); gone.hit();`,
      `gone._name = "hero"; hero.hit(); hero.swapDepths(9); hero.hit();`,
    ]),
    (m) => {
      m.hook("_root.hero", "hit", (call) => {
        calls.push(m.snapshot(call.self)?.depth);
        return call.original();
      });
    },
  );
  assert.deepEqual(calls.splice(0), [1]);
  await play.step();
  assert.deepEqual(calls.splice(0), [2]);
  await play.step();
  assert.deepEqual(calls.splice(0), [3], "not other's before, nor gone's after");
  await play.step();
  assert.deepEqual(calls.splice(0), [2, 3], "the lowest of a name, as ActionScript finds it");
  assert.deepEqual(movie.unattachedHooks(), []);
  play.stop();
});

/** A frame of random changes to clips and objects at `_root.a.b` and around it, each path called after each. */
function changes(random: (n: number) => number): string {
  const name = () => "abc"[random(3)];
  let source = "";
  for (let i = 0; i < 25; i++) {
    const on = random(3) ? "_root" : `_root.${name()}`;
    const f = `f: function() { trace("f${i}"); }`;
    const change = [
      () => `${on}.createEmptyMovieClip("${name()}", ${random(5)});`,
      () => `${on}.${name()}.removeMovieClip();`,
      () => `${on}.${name()}._name = "${name()}";`,
      () => `${on}.${name()}.swapDepths(${random(5)});`,
      () => `${on}.${name()}.f = function() { trace("f${i}"); };`,
      () => `delete ${on}.${name()}.f;`,
      () => `${on}.${name()} = {${f}, b: {${f}}};`,
      () => `delete ${on}.${name()};`,
      () => `MovieClip.prototype.f = function() { trace("f${i}"); };`,
      () => "delete MovieClip.prototype.f;",
    ][random(10)]();
    source += `${change} trace("a.b " + typeof _root.a.b.f); _root.a.b.f();
      trace("a " + typeof _root.a.f); _root.a.f();`;
  }

  return source;
}

test("a path's hook runs in each call ActionScript makes by it, whatever changed, and changes nothing", async () => {
  let called = 0;
  for (let seed = 1; seed <= 45; seed++) {
    let state = seed * 7919;
    const random = (n: number) => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return (state >> 8) % n;
    };
    const swf = swfOf([changes(random), changes(random), changes(random)], 6 + (seed % 3));
    const plain: string[] = [];
    const alone = playInNode(swf, { manual: true, trace: (line) => plain.push(line) });
    await alone.ready;
    await alone.step(2);
    alone.stop();

    const hooked = await run(swf, (m, lines) => {
      for (const path of ["a.b", "a"]) {
        m.hook(`_root.${path}`, "f", (call) => {
          m.snapshot("_root.a.b");
          m.snapshot(call.self);
          lines.push(`hook ${path}`);
          return call.original();
        });
      }
    });
    await hooked.play.step(2);
    hooked.play.stop();

    // Where the path finds a function, its call follows, through the hook of that path alone.
    const expected = plain.flatMap((line) =>
      line.endsWith(" function") ? [line, `hook ${line.split(" ")[0]}`] : [line],
    );
    assert.deepEqual(hooked.lines, expected, `seed ${seed}`);
    called += expected.length - plain.length;
  }

  assert.ok(called > 1000, `${called} calls`);
});

test("a change makes the hooks look again that go by its name, and no other", async (t) => {
  const looks = t.mock.method(PageHooks.prototype as unknown as { settle(): void }, "settle").mock;
  const since = () => {
    const n = looks.callCount();
    looks.resetCalls();
    return n;
  };
  const names = Array.from({ length: 400 }, (_, i) => `f${i}`);
  const all = (on: string) => names.map((name) => `${on}.${name} = function() {};`).join("");
  const shape = w.shape({
    id: 1,
    bounds: [0, 200, 0, 200],
    fills: [0xff0000],
    paths: [{ fill1: 1, commands: [{ move: [0, 0] }, { line: [200, 0] }, { line: [200, 200] }] }],
  });
  const depths = Array.from({ length: 60 }, (_, i) => i + 1);
  const { play, movie } = await run(
    swfOf([
      `this.createEmptyMovieClip("box", 100); ${all("box")}
       _global.Hero = function() {}; ${all("Hero.prototype")}`,
      [shape, ...depths.map((depth) => w.place({ depth, character: 1 }))],
      depths.map((depth) => w.remove(depth)),
      `this.other = {}; box.other = 1; Hero.prototype.other = 1; Hero.other = 1;
       this.createEmptyMovieClip("near", 101); box.createEmptyMovieClip("inner", 1);
       near.swapDepths(box); near.removeMovieClip();`,
      "box.f7 = function() {};",
      "Hero.prototype.f7 = function() {};",
      'box.removeMovieClip(); this.createEmptyMovieClip("box", 1);',
    ]),
    (m) => {
      for (const name of names) {
        m.hook("_root.box", name, (call) => call.original());
        m.hook("Hero", name, (call) => call.original());
      }
    },
  );
  assert.deepEqual(movie.unattachedHooks(), []);
  // Each as it is added, as its function comes, and a few times as the clip and the class do.
  const first = since();
  assert.ok(first <= 6 * 2 * names.length, `${first} looks in the first frame`);

  const counts: number[] = [];
  for (let i = 0; i < 6; i++) {
    await play.step();
    counts.push(since());
  }

  const remade = counts.pop() as number;
  assert.deepEqual(counts, [0, 0, 0, 1, 1]);
  assert.ok(remade >= names.length && remade <= 5 * names.length, `${remade} looks for the clip`);
  play.stop();
});

/** What each of Array's methods, and code, does to `list`, three objects of names a, b and c, `d` another. */
const REARRANGE = [
  "list.push(d);",
  "list.pop();",
  "list.shift();",
  "list.unshift(d);",
  "list.unshift(d, c);",
  "list.splice(0, 1);",
  "list.splice(0, 0, d);",
  "list.splice(0, 2, d, a);",
  "list.splice(1, 1);",
  "list.reverse();",
  "list.sort(function(x, y) { return x.n < y.n ? 1 : -1; });",
  'list.sortOn("n", 2);',
  "list.length = 0;",
  "list.length = 0; list.push(c);",
  "list.pop(); list.pop(); list.pop();",
  "list.pop(); list.pop(); list.pop(); list.push(d, a);",
  "list.length = 9; list.shift();",
  "list[0] = c;",
  "delete list[0];",
  "delete list[0]; list.unshift(b);",
  "list[9] = d; list.reverse();",
];

for (const version of [6, 8]) {
  test(`SWF ${version}: a hook on a path through an array goes with what is there, however it got there`, async () => {
    // An array, and an object that borrows its methods, which go the long way.
    for (const made of [
      "var list = [a, b, c];",
      "var list = []; list.push(a); list.push(b); list.push(c);",
      `var list = new Object(); list[0] = a; list[1] = b; list[2] = c; list.length = 3;
       for (var k in borrowed) { list[borrowed[k]] = Array.prototype[borrowed[k]]; }`,
    ]) {
      for (const change of REARRANGE) {
        const source = `
          function thing(n) { var o = {}; o.n = n; o.hit = function() { trace(this.n); }; return o; }
          var borrowed = ["push", "pop", "shift", "unshift", "splice", "reverse", "sort", "sortOn"];
          var a = thing("a"); var b = thing("b"); var c = thing("c"); var d = thing("d"); ${made}`;
        // Each called by its own name, so that a hook left on what moved away shows too.
        const calls = 'trace("at " + list[0].n); a.hit(); b.hit(); c.hit(); d.hit();';
        const { play, lines } = await run(
          swfOf([source, change + calls, ""], version),
          (m, out) => {
            m.hook("_root.list.0", "hit", (call) => {
              out.push("hook");
              return call.original();
            });
          },
        );
        await play.step();
        play.stop();
        const at = lines[0].slice(3);
        const expected = ["a", "b", "c", "d"].flatMap((n) => (n === at ? ["hook", n] : [n]));
        assert.deepEqual(lines.slice(1), expected, `${made} ${change}`);
      }
    }
  });
}

test("a hook on a path follows a movie loaded into the clip, which keeps its identity", async () => {
  const calls: string[] = [];
  const { play, movie, lines } = await run(
    swfOf([
      `this.createEmptyMovieClip("box", 1); box.go = function() { trace("old"); }; box.go();
       box.loadMovie("part.swf");`,
      "",
      "",
      "stop();",
    ]),
    (m) => {
      m.hook("_root.box", "go", (call) => {
        calls.push("go");
        return call.original();
      });
    },
    { fetch: files({ "part.swf": swfOf(['function go() { trace("new"); } go(); stop();']) }) },
  );
  const { id } = movie.snapshot("_root.box") as Avm1Snapshot;
  await play.step(3);
  assert.deepEqual(lines, ["old", "new"]);
  assert.deepEqual(calls, ["go", "go"]);
  assert.equal(movie.snapshot("_root.box")?.id, id);
  play.stop();
});

test("paths through levels, objects and references, in a SWF 6's case rule", async () => {
  const calls: string[] = [];
  const says = (word: string) => (call: Avm1Call) => {
    calls.push(word);
    return call.original();
  };
  const { play, movie } = await run(
    swfOf(
      [
        `_global.app = {}; app.unit = {go: function() {}}; app.unit.go();
         app.unit = {go: function() {}}; app.unit.go(); _global.app = {unit: {go: function() {}}};
         app.unit.go();
         this.createEmptyMovieClip("Clip", 1); var ref = Clip; Clip.go = function() {}; ref.go();
         loadMovieNum("part.swf", 3);`,
        "",
        "",
        "stop();",
      ],
      6,
    ),
    (m) => {
      m.hook("_global.app.unit", "GO", says("object"));
      m.hook("_root.CLIP", "go", says("clip"));
      m.hook("_root.ref", "go", says("reference"));
      m.hook("_level3", "go", says("level"));
      m.hook("_level3.inner", "go", says("inner"));
    },
    {
      fetch: files({
        "part.swf": swfOf(
          [
            `function go() {} go(); this.createEmptyMovieClip("inner", 1);
             inner.go = function() {}; inner.go(); stop();`,
          ],
          6,
        ),
      }),
    },
  );
  assert.deepEqual(calls.splice(0), ["object", "object", "object", "clip", "reference"]);
  await play.step(3);
  assert.deepEqual(calls, ["level", "inner"]);
  assert.equal(movie.snapshot("_level3")?.path, "_level3");
  assert.equal(movie.snapshot("_root.cLiP")?.path, "_level0.Clip");
  assert.deepEqual(movie.unattachedHooks(), []);
  play.stop();
});

test("a movie loaded into level 0 has the hooks on _root, whose identity stays", async () => {
  let calls = 0;
  const { play, movie, lines } = await run(
    swfOf(['function go() { trace("old"); } go(); loadMovieNum("part.swf", 0);', "", ""]),
    (m) => {
      m.hook("_root", "go", (call) => {
        calls++;
        return call.original();
      });
    },
    { fetch: files({ "part.swf": swfOf(['function go() { trace("new"); } go(); stop();']) }) },
  );
  const { id } = movie.snapshot("_root") as Avm1Snapshot;
  await play.step(3);
  assert.deepEqual([lines, calls], [["old", "new"], 2]);
  assert.equal(movie.snapshot("_root")?.id, id);
  play.stop();
});

test("a SWF without scripts has its root and its frames", async () => {
  const ticks: number[] = [];
  const { play, movie } = await run(swfOf([[], []]), (m) => {
    m.onFrame((tick) => ticks.push(tick.number));
  });
  await play.step();
  assert.deepEqual(ticks, [0, 1]);
  assert.equal(movie.snapshot("_root")?.frame, 2);
  play.stop();
});

test("what a test keeps of a movie that ended does not hold it", async () => {
  const kept: unknown[] = [];
  const vm = await (async () => {
    const { play, movie } = await run(swfOf(["function go() {} go();"]), (m) => {
      kept.push(
        m.hook("_root", "go", (call) => kept.push(m.snapshot(call.self))),
        m.hook("_root.nobody", "go", () => {}),
        m.beforeFrame(() => m.snapshot("_root")),
        m.onFrame(() => {}),
      );
    });
    kept.push(movie, movie.root, movie.snapshot("_root"));
    const ref = new WeakRef(play.player?.avm1 as object);
    play.stop();
    assert.throws(() => movie.snapshot("_root"), /unloaded/);
    assert.throws(() => movie.onFrame(() => {}), /unloaded/);
    return ref;
  })();
  for (let i = 0; i < 10 && vm.deref(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
  }

  // Never the object itself, which a failure would print whole.
  assert.ok(vm.deref() === undefined, "the movie is held");
  assert.equal(kept.length, 8);
});

test("a class's hook waits too, removed ones run no more, and those never attached are listed", async () => {
  const calls: unknown[] = [];
  let off = () => {};
  const { play, movie } = await run(
    swfOf([
      `_global.game = {}; game.Hero = function() {}; game.Hero.prototype.hit = function(n) { return n; };
       var h = new game.Hero(); h.hit(1);`,
      "h.hit(2);",
      "h.hit(3);",
    ]),
    (m) => {
      off = m.hook("game.Hero", "hit", (call) => {
        calls.push(call.args[0]);
        return call.original(...call.args);
      });
      m.hook("_root.nobody", "hit", () => {});
      m.hook("game.Nobody", "static make", () => {});
      m.hook("_root", "gone", () => {})();
    },
  );
  await play.step();
  off();
  await play.step();
  assert.deepEqual(calls, [1, 2]);
  const missing = [
    { target: "_root.nobody", member: "hit" },
    { target: "game.Nobody", member: "static make" },
  ];
  assert.deepEqual(movie.unattachedHooks(), missing);
  assert.throws(() => movie.hook("_root", "gotoAndPlay", () => {}), /cannot be hooked/);
  play.stop();
  assert.deepEqual(movie.unattachedHooks(), missing, "after the movie ended too");
});

test("a class's own function is hooked by the class's name or by its path", async () => {
  const targets = [
    ["game.Hero", "static make"],
    ["_global.game.Hero", "static make"],
    ["_global.game.Hero", "make"],
    ["_global.game.Hero", "static get count"],
  ];
  const { play, movie, lines } = await run(
    swfOf([
      `_global.game = {}; game.Hero = function() {}; game.Hero.make = function() { return 5; };
       game.Hero.addProperty("count", function() { return 7; }, null);
       trace(game.Hero.make() + game.Hero.count);`,
    ]),
    (m, out) => {
      for (const [target, member] of targets) {
        m.hook(target, member, (call) => {
          out.push(`${target} ${member}`);
          return call.original();
        });
      }
    },
  );
  assert.deepEqual(lines, [...targets.map((names) => names.join(" ")), "12"]);
  assert.deepEqual(movie.unattachedHooks(), []);
  play.stop();
});

/** A class Hero and a function go on _global, called as they are made and by each frame after. */
const heroes = (by: string) => [
  `_global.Hero = function() {}; Hero.prototype.hit = function() { trace("${by} hit"); };
   _global.go = function() { trace("${by} go"); }; _global.box = { by: "${by}" };
   hero = new Hero(); hero.hit(); go();`,
  "hero.hit(); go();",
];

/** Hooks on them by the class's name and by `_global`'s path, which trace beside them. */
function hookHeroes(m: Avm1TestMovie, lines: string[]): void {
  for (const [target, member] of [
    ["Hero", "hit"],
    ["_global", "go"],
  ]) {
    m.hook(target, member, (call) => {
      lines.push("hook");
      return call.original(...call.args);
    });
  }
}

const hookedBy = (by: string) => ["hook", `${by} hit`, "hook", `${by} go`];

test("names from _global are the main SWF's, then those of a set of builtins made later", async () => {
  for (const [main, other] of [
    [8, 6],
    [6, 8],
  ]) {
    const { play, movie, lines } = await run(
      swfOf(
        [
          'this.createEmptyMovieClip("c", 1); c.loadMovie("other.swf");',
          "",
          "",
          "",
          `stop(); ${heroes("main")[0]}`,
        ],
        main,
      ),
      hookHeroes,
      {
        fetch: files({
          "other.swf": swfOf(
            [`stop(); ${heroes("other")[0]}`, `stop(); ${heroes("other")[1]}`],
            other,
          ),
        }),
      },
    );
    assert.equal(movie.unattachedHooks().length, 2);
    assert.equal(movie.snapshot("_global.box"), null);
    await play.step(2);
    assert.deepEqual(lines, hookedBy("other"), `a SWF ${other} in a SWF ${main}`);
    assert.deepEqual(movie.unattachedHooks(), []);
    assert.equal(movie.snapshot("_global.box")?.values.by, "other");

    // The main SWF's own come, and go first; the class hooked before keeps its instances.
    lines.length = 0;
    await play.step(2);
    assert.deepEqual(lines, hookedBy("main"), `the SWF ${main}'s own`);
    assert.equal(movie.snapshot("_global.box")?.values.by, "main");
    // A path leaves the function it led to, a class's name does not.
    lines.length = 0;
    (movie.root as unknown as Handle).c.gotoAndStop(2);
    assert.deepEqual(lines, ["hook", "other hit", "other go"]);
    play.stop();
  }
});

test("names from _global are those of the SWF level 0 shows, of either kind", async () => {
  for (const [first, second] of [
    [6, 8],
    [8, 6],
  ]) {
    const next = (by: string, version: number, url: string) =>
      swfOf([heroes(by)[0], `loadMovieNum("${url}", 0);`, "stop();"], version);
    const { play, movie, lines } = await run(next("one", first, "two.swf"), hookHeroes, {
      fetch: files({
        "two.swf": next("two", second, "three.swf"),
        "three.swf": swfOf(
          [`trace("still " + box.by); hero = new Hero(); hero.hit(); go(); stop();`],
          first,
        ),
      }),
    });
    assert.deepEqual(lines.splice(0), hookedBy("one"));
    await play.step(4);
    assert.deepEqual(lines.splice(0, 4), hookedBy("two"), `a SWF ${second} after a SWF ${first}`);

    // The first kind's _global is as it was, and nothing is set on it again.
    await play.step(4);
    assert.deepEqual(lines, ["still one", ...hookedBy("one")]);
    assert.equal(movie.snapshot("_global.box")?.values.by, "one");
    play.stop();
  }
});

test("a path's hook finds what a clip of the other kind inherits", async () => {
  const { play, lines } = await run(
    swfOf(['this.createEmptyMovieClip("c", 1); c.loadMovie("other.swf");', "", "", ""], 8),
    (m, traced) => {
      m.hook("_root.c", "go", (call) => {
        traced.push(`hook ${m.snapshot(call.self)?.path}`);
        return call.original();
      });
    },
    {
      fetch: files({
        "other.swf": swfOf(
          ['MovieClip.prototype.go = function() { trace("go"); }; go(); stop();'],
          6,
        ),
      }),
    },
  );
  await play.step(3);
  assert.deepEqual(lines, ["hook _level0.c", "go"]);
  play.stop();
});

test("what the test sets before the first frame is there as it runs", async () => {
  const { play, lines } = await run(swfOf(['trace("level " + level);']), (m) => {
    m.root.level = 3;
    assert.equal(m.root.level, 3);
  });
  assert.deepEqual(lines, ["level 3"]);
  play.stop();
});

test("input between steps runs its handlers at once, in order, at the next frame's time", async () => {
  const source = `var o = {}; o.onKeyDown = function() { attack(); }; Key.addListener(o);
    function attack() { trace("attack " + _root._xmouse + " " + getTimer()); }`;
  const second = 'trace("frame " + _root._xmouse + " " + getTimer());';
  const key = { keyCode: 65, charCode: 97 };
  const at = (x: number) => ({ x, y: 10 });
  const inputs: [string, (p: NodePlayer) => void, string[]][] = [
    [
      "move, key",
      ({ player }) => {
        player?.pointer?.handle("move", at(80));
        player?.keyboard?.handle("down", key);
      },
      ["attack 80 40", "frame 80 40"],
    ],
    [
      "key, move",
      ({ player }) => {
        player?.keyboard?.handle("down", key);
        player?.pointer?.handle("move", at(80));
      },
      ["attack 10 40", "frame 80 40"],
    ],
    [
      "a move posted, which waits for a flush, key",
      ({ player }) => {
        player?.pointer?.post(at(80));
        player?.keyboard?.handle("down", key);
        player?.pointer?.flush();
      },
      ["attack 10 40", "frame 80 40"],
    ],
  ];
  for (const [name, input, expected] of inputs) {
    const { play, lines } = await run(swfOf([source, second]));
    play.player?.pointer?.handle("move", at(10));
    input(play);
    await play.step();
    assert.deepEqual(lines, expected, name);
    play.stop();
  }
});

test("input a beforeFrame listener delivers is there for that frame", async () => {
  const { play, movie, lines } = await run(
    swfOf([
      `var o = {}; o.onKeyDown = function() { trace("key " + Key.getCode() + " " + getTimer()); };
       Key.addListener(o);`,
      'trace("frame " + Key.isDown(65));',
    ]),
  );
  movie.beforeFrame(() => {
    play.player?.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
  });
  await play.step();
  assert.deepEqual(lines, ["key 65 40", "frame true"]);
  play.stop();
});

/** A frame of `before` and then `call` in a try, whose catch traces what it caught. */
function attempt(before: string, call: string): Uint8Array[] {
  const a = flashAssembler();
  script(before, 8)(a);
  a.try("e", "catch", "finally", "end");
  script(call, 8)(a).jump("finally");
  a.label("catch");
  script('trace("caught " + (e instanceof Error) + " " + e.message);', 8)(a);
  a.label("finally").label("end");
  return [w.doAction([...a.end().bytes()])];
}

/** One that calls a function `go` of this body so. */
const trying = (body = "return 1;") => attempt(`function go() { ${body} }`, "go();");

test("a hook's error rejects ready, though the SWF catches it", async () => {
  const lines: string[] = [];
  const uncaught: unknown[] = [];
  const own = new Error("own");
  const play = playInNode(swfOf([trying()]), {
    manual: true,
    trace: (line) => lines.push(line),
    onUncaught: (error) => uncaught.push(error),
    avm1(m) {
      m.hook("_root", "go", () => {
        throw own;
      });
    },
  });
  await assert.rejects(play.ready, (error) => error === own);
  await assert.rejects(play.exited, (error) => error === own);
  assert.deepEqual(lines, ["caught true own"]);
  assert.deepEqual(uncaught, []);
  assert.equal(play.player?.destroyed, true);
});

test("a hook's error rejects the step, though a SWF of either kind catches it", async () => {
  // Only a SWF from version 7 has try, around a function of its own or of a SWF 6's.
  const load = 'this.createEmptyMovieClip("c", 1); c.loadMovie("other.swf");';
  const make = "_global.Make = function() {}; Make.prototype.hit = function() {};";
  const go = "function go() {}";
  const cases: [target: string, member: string, main: Uint8Array, other: Uint8Array][] = [
    ["_root.c", "go", swfOf([load, "", "", attempt("", "c.go();")]), swfOf([go], 6)],
    ["_root.c", "go", swfOf([load, "", "", ""], 6), swfOf([attempt(go, "go();")])],
    ["_root", "go", swfOf([load + go, "", "", ""], 6), swfOf([attempt("", "_root.go();")])],
    [
      "Make",
      "hit",
      swfOf([load, "", "", ""], 6),
      swfOf([attempt(`${make} var o = new Make();`, "o.hit();")]),
    ],
    [
      "Make",
      "hit",
      swfOf([load, "", "", attempt("", "c.o.hit();")]),
      swfOf([`${make} o = new Make();`], 6),
    ],
  ];
  for (const [i, [target, member, main, other]] of cases.entries()) {
    const { play, lines, uncaught } = await run(
      main,
      (m) => {
        m.hook(target, member, () => {
          throw new Error("test's");
        });
      },
      { fetch: files({ "other.swf": other }) },
    );
    await assert.rejects(play.step(3), /^Error: test's$/, `case ${i}`);
    assert.deepEqual([lines, uncaught], [["caught true test's"], []], `case ${i}`);
    play.stop();
  }
});

test("errors reject the step they come in, the first of several, or the next", async () => {
  const [first, second, between] = [new Error("1"), new Error("2"), new Error("3")];
  const throws = (error: Error) => () => {
    throw error;
  };
  const { play, movie, uncaught, lines } = await run(
    swfOf([
      `function a() {} function b() {}
       this.onEnterFrame = function() { delete this.onEnterFrame; a(); };`,
      "b();",
      'trace("frame3");',
      'trace("frame4"); stop();',
    ]),
  );
  movie.hook("_root", "a", throws(first));
  movie.hook("_root", "b", throws(second));
  await assert.rejects(play.step(3), (error) => error === first);
  assert.equal(play.frames, 1, "the frame it came in, and none after");
  assert.deepEqual(uncaught.splice(0), [second]);

  // A direct call throws to the test, which the next step does not repeat.
  const root = movie.root as unknown as Handle;
  assert.throws(
    () => root.a(),
    (error) => error === first,
  );
  await play.step();
  assert.deepEqual(lines, ["frame3"]);

  // Between two steps, where the player calls it.
  const off = movie.on(movie.global.Key, "onKeyDown", throws(between));
  play.player?.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
  await assert.rejects(play.step(), (error) => error === between);
  assert.equal(play.frames, 2, "before the frame plays");
  off();
  const stop = movie.beforeFrame(throws(first));
  await assert.rejects(play.step(), (error) => error === first);
  stop();
  assert.deepEqual(uncaught, []);
  play.stop();
  assert.equal(await play.exited, 0);
});

test("an exception of the SWF's own that a hook lets through is no failure", async () => {
  const { play, uncaught } = await run(
    swfOf(['function go() { __op("Throw", "theirs"); } go();']),
    (m) => {
      m.hook("_root", "go", (call: Avm1Call) => call.original());
    },
  );
  await play.step();
  assert.deepEqual(uncaught, []);
  play.stop();
  assert.equal(await play.exited, 0);
});

test("a hook that another function of the SWF's ends fails the step, as one of fn's does", async () => {
  const source = `function go() {} function helper() { __op("Throw", "theirs"); }`;
  const helper = (m: Avm1TestMovie) => (m.root as unknown as Handle).helper();
  const hooks = (m: Avm1TestMovie) => {
    m.hook("_root", "go", (call) => {
      helper(m);
      return call.original();
    });
  };
  const { play, lines, uncaught } = await run(
    swfOf([source, "go();", attempt("", "go();"), ""]),
    hooks,
  );
  await assert.rejects(play.step(), /^Error: theirs$/);
  await assert.rejects(play.step(), /^Error: theirs$/);
  assert.equal(await play.step(), 1);
  assert.deepEqual([lines, uncaught], [["caught false undefined"], []]);
  play.stop();
  assert.equal(await play.exited, 0);

  const cb = await run(swfOf([source, "cb();", attempt("", "cb();")]), (m) => {
    m.root.cb = m.fn(() => helper(m));
  });
  await assert.rejects(cb.play.step(), /^Error: theirs$/);
  assert.equal(await cb.play.step(), 1);
  assert.deepEqual([cb.lines, cb.uncaught], [["caught false undefined"], []]);
  cb.play.stop();
});

test("whatever is thrown is told once, one of another realm or no Error too", async () => {
  for (const [thrown, shown] of [
    // As a test runner that gives each file a context of its own has them.
    [runInNewContext('new Error("theirs")') as Error, "theirs"],
    [runInNewContext("({})") as object, "[object Object]"],
    ["text", "text"],
    [5, "5"],
    [null, "null"],
    [undefined, "undefined"],
  ] as const) {
    const { play, movie, uncaught } = await run(
      swfOf(["function inner() {} function outer() { inner(); }", "outer();", "outer();", ""]),
      (m) => {
        m.hook("_root", "outer", (call) => call.original());
        m.hook("_root", "inner", () => {
          throw thrown;
        });
      },
    );
    // The same one in a later step is another failure.
    for (let i = 0; i < 2; i++) {
      await assert.rejects(play.step(), (error) => error === thrown, shown);
    }

    // Thrown to the test itself, an Error as it is, and not by the next step again.
    const root = movie.root as unknown as Handle;
    assert.throws(
      () => root.outer(),
      (error) => (shown === "theirs" ? error === thrown : (error as Error).message === shown),
    );
    assert.equal(await play.step(), 1, shown);
    assert.deepEqual(uncaught, [], shown);
    play.stop();
    assert.equal(await play.exited, 0);
  }
});

test("a function of fn's fails the test only where no ActionScript catches its error, and once", async () => {
  const own = new Error("own");
  const give = (m: Avm1TestMovie) => {
    m.root.cb = m.fn(() => {
      throw own;
    });
    m.hook("_root", "go", (call) => call.original());
  };
  const loose = playInNode(swfOf(["function go() { cb(); } go();"]), {
    manual: true,
    onUncaught: () => assert.fail("told twice"),
    avm1: give,
  });
  await assert.rejects(loose.ready, (error) => error === own);

  const { play, lines, uncaught } = await run(swfOf([trying("cb();")]), give);
  assert.deepEqual([lines, uncaught], [["caught true own"], []]);
  play.stop();
});

test("a hook that ends the movie and throws still tells the test", async () => {
  const own = new Error("own");
  const { play, movie } = await run(swfOf(["function go() {}", "go();", ""]));
  movie.hook("_root", "go", () => {
    play.stop();
    throw own;
  });
  await assert.rejects(play.step(2), (error) => error === own);
  assert.equal(await play.exited, 0);
  assert.equal(await play.step(), 0);
});

test("a hook that ends the movie and calls its function fails nothing", async () => {
  // Called by a frame and by a timer.
  for (const [define, call] of [
    ["", "go();"],
    ["var id = setInterval(go, 10);", ""],
  ]) {
    let after = false;
    const { play, movie, lines, uncaught } = await run(
      swfOf(["", `function go() { trace("ran"); } ${define}`, `${call} trace("after");`, ""]),
    );
    movie.hook("_root", "go", ({ original }) => {
      play.stop();
      original();
      after = true;
    });
    assert.ok((await play.step(3)) >= 1);
    assert.equal(await play.exited, 0);
    assert.deepEqual([lines, uncaught, after], [[], [], false]);
  }
});

test("an error after the last step rejects exited, and in real time each is told at once", async () => {
  const own = new Error("own");
  const fails = (m: Avm1TestMovie) => {
    m.onFrame(({ number }) => {
      if (number > 0) {
        throw own;
      }
    });
  };
  const uncaught: unknown[] = [];
  const play = playInNode(swfOf(["", "stop();"]), {
    frames: 1,
    trace: null,
    onUncaught: (error) => uncaught.push(error),
    avm1: fails,
  });
  await play.ready;
  await assert.rejects(play.exited, (error) => error === own);
  assert.equal(uncaught[0], own);

  const byHand = await run(swfOf(["function go() {}"]));
  byHand.movie.on(byHand.movie.global.Key, "onKeyDown", () => {
    throw own;
  });
  byHand.play.player?.keyboard?.handle("down", { keyCode: 65, charCode: 97 });
  byHand.play.stop();
  await assert.rejects(byHand.play.exited, (error) => error === own);
  assert.deepEqual(byHand.uncaught, [own]);
});

test("the avm1 option may be async, and its own error rejects ready", async () => {
  const lines: string[] = [];
  const play = playInNode(swfOf(["trace(level);"]), {
    manual: true,
    trace: (line) => lines.push(line),
    async avm1(m) {
      await new Promise((next) => setTimeout(next, 5));
      m.root.level = 7;
    },
  });
  await play.ready;
  assert.deepEqual(lines, ["7"]);
  play.stop();

  // What it returns otherwise is nothing to the player, as an arrow function's one hook.
  const brief = playInNode(swfOf([""]), { manual: true, avm1: (m) => m.hook("A", "b", () => 1) });
  await brief.ready;
  brief.stop();

  const failing = playInNode(swfOf([""]), {
    manual: true,
    avm1: () => Promise.reject(new Error("set up")),
  });
  await assert.rejects(failing.ready, /set up/);
});

test("the guide's example passes on a SWF it fits", async () => {
  const out = fileURLToPath(new URL("../out/avm1-testing/", import.meta.url));
  mkdirSync(out, { recursive: true });
  writeFileSync(
    `${out}movie.swf`,
    swfOf([
      `this.createEmptyMovieClip("hero", 1); hero._x = 20; hero.energy = 10;
       hero.attack = function() { this.energy--; this._x = _root._xmouse; };
       hero.onKeyDown = function() { this.attack(); }; Key.addListener(hero);`,
      "stop();",
    ]),
  );
  const guide = readFileSync(new URL("../../../docs/guide.md", import.meta.url), "utf8");
  const section = guide.slice(guide.indexOf("### Test an ActionScript 1 or 2 SWF"));
  const example = /```ts\n([\s\S]*?)```/.exec(section)?.[1] ?? "";
  writeFileSync(`${out}example.ts`, example);
  // Of no test runner's, whose child it would report to.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const { stdout } = await promisify(execFile)(process.execPath, ["example.ts"], { cwd: out, env });
  assert.match(stdout, /pass 1\b/);
});

test("a seed and a date make each run the same", async () => {
  const source = `var s = ""; for (var i = 0; i < 4; i++) { s += __op("RandomNumber", 1000) + " " + Math.random() + " "; }
    trace(s); trace(new Date().getTime() - getTimer());`;
  const start = Date.UTC(2008, 0, 1);
  const once = async (randomSeed: number, startDate: Date | number) => {
    const { play, lines } = await run(swfOf([source, source, source]), undefined, {
      randomSeed,
      startDate,
    });
    await play.step(2);
    play.stop();
    return lines;
  };
  const lines = await once(1, start);
  assert.match(lines[0], /^(\d+ 0\.\d+ ){4}$/);
  assert.deepEqual(await once(1, new Date(start)), lines);
  assert.notEqual((await once(2, start))[0], lines[0]);
  assert.deepEqual([lines[1], lines[3], lines[5]], Array(3).fill(String(start)));

  // One sequence and one date for a movie, whichever set of builtins asks.
  const draw = 'trace(__op("RandomNumber", 1000)); trace(new Date().getTime() - getTimer());';
  const lone = await run(swfOf([draw + draw, draw]), undefined, {
    randomSeed: 5,
    startDate: start,
  });
  await lone.play.step();
  lone.play.stop();
  const both = await run(
    swfOf([`${draw} this.createEmptyMovieClip("c", 1); c.loadMovie("six.swf");`, "", "", "", draw]),
    undefined,
    {
      randomSeed: 5,
      startDate: start,
      fetch: files({ "six.swf": swfOf([`${draw} stop();`], 6) }),
    },
  );
  await both.play.step(4);
  both.play.stop();
  assert.deepEqual(both.lines, lone.lines);
  assert.equal(both.lines.length, 6);
  assert.ok(both.lines.every((line) => /^\d+$/.test(line)));

  // A script that waits for the date to move ends.
  const waits = await run(
    swfOf(["var t = new Date().getTime(); while (new Date().getTime() < t + 5) {} trace('done');"]),
    undefined,
    { startDate: start },
  );
  assert.deepEqual(waits.lines, ["done"]);
  waits.play.stop();
});

test("by hand, answers come in the order asked for, whatever the network's times and pieces", async () => {
  const text = (value: string) => new TextEncoder().encode(value);
  const padding = w.tag(77, text("x".repeat(30_000)), true);
  const answers: Record<string, Uint8Array> = {
    "a.txt": text("v=1"),
    "b.txt": text("v=2"),
    "x.xml": text("<x/>"),
    "p.swf": w.swf({
      width: 1,
      height: 1,
      frameCount: 1,
      tags: [padding, actions('trace("p");', 8), w.showFrame(), w.end()],
    }),
    "q.swf": swfOf(['trace("q");']),
  };
  const source = `
    function said(what) { return function() { trace(what + " " + __op("RandomNumber", 1000)); }; }
    function vars(name) { var l = new LoadVars(); l.onLoad = said(name); l.load(name); }
    var x = new XML(); x.onLoad = said("x.xml"); vars("a.txt"); x.load("x.xml"); vars("b.txt");
    var loader = new MovieClipLoader(); var heard = {};
    heard.onLoadStart = said("start"); heard.onLoadInit = said("init");
    heard.onLoadProgress = function(c, loaded, total) { trace("progress " + loaded + " " + total); };
    loader.addListener(heard);
    this.createEmptyMovieClip("p", 1); loader.loadClip("p.swf", p);
    this.createEmptyMovieClip("q", 2); q.loadMovie("q.swf"); vars("none.txt");`;
  const once = async (order: string[], piece: number) => {
    const fetch: FetchHost = async (request, _signal, progress) => {
      const name = request.url.slice(request.url.lastIndexOf("/") + 1);
      const bytes = answers[name] ?? null;
      const head = { status: bytes ? 200 : 404, headers: [] };
      await new Promise((done) => setTimeout(done, 4 * order.indexOf(name)));
      if (bytes) {
        progress?.open(head, bytes.length);
        for (let at = 0; at < bytes.length; at += piece) {
          progress?.data(bytes.subarray(at, at + piece));
        }
      }

      return { bytes, ...head };
    };
    const { play, lines } = await run(swfOf([source, "", "", "stop();"]), undefined, {
      randomSeed: 5,
      fetch,
    });
    await play.step(4);
    play.stop();
    return lines;
  };
  const names = [...Object.keys(answers), "none.txt"];
  const lines = await once(names, 1e6);
  assert.deepEqual(lines.map((line) => line.replace(/ \d+$/, "")).slice(0, 3), [
    "a.txt",
    "x.xml",
    "b.txt",
  ]);
  assert.ok(lines.filter((line) => line.startsWith("progress")).length > 3, lines.join("\n"));
  assert.deepEqual(await once([...names].reverse(), 1000), lines);
  assert.deepEqual(
    await once(["b.txt", "q.swf", "none.txt", "a.txt", "p.swf", "x.xml"], 9000),
    lines,
  );
});

test("options a run cannot repeat by are refused, and all three for ActionScript 3", async () => {
  const refused = (options: NodePlayOptions, expected: RegExp, swf = swfOf([""])) =>
    assert.rejects(playInNode(swf, { manual: true, ...options }).ready, expected);
  await refused({ randomSeed: 0 }, /randomSeed/);
  await refused({ randomSeed: 1.5 }, /randomSeed/);
  for (const startDate of [Number.NaN, 1e20, new Date("no date"), null, "2008-01-01", ""]) {
    await refused({ startDate: startDate as number }, /startDate/);
  }

  const { play, lines } = await run(swfOf(["trace(new Date().getTime());"]), undefined, {
    startDate: runInNewContext("new Date(7)") as Date,
  });
  assert.deepEqual(lines, ["7"]);
  play.stop();
  const as3 = w.swf({
    width: 1,
    height: 1,
    frameCount: 1,
    tags: [w.fileAttributes(true), w.showFrame(), w.end()],
  });
  for (const options of [{ avm1: () => {} }, { randomSeed: 1 }, { startDate: 0 }]) {
    await refused(options, /ActionScript 3/, as3);
  }
});
