// A movie made of no SWF file: load() given a size, in both VMs, by the
// guide's own examples, their pixels read as they play; and where in a frame
// onFrame comes, as the guide lists it ("Follow movie frames").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withPage } from "../player/chrome.ts";

const guide = readFileSync(new URL("../../docs/guide.md", import.meta.url), "utf8");
const from = guide.indexOf("### Start from an empty movie");
const section = guide.slice(from, guide.indexOf("\n### ", from + 1));
const examples = [...section.matchAll(/```js\n([\s\S]*?)```/g)].map(([, code]) =>
  // The page imports it once for both.
  code.replace(/^import .*\n/m, ""),
);
assert.equal(examples.length, 2, "the guide's examples of an empty movie");

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const {blankSwf, configure, scripting} = await import("@swf2es/web");
    configure({cache:false, loadingScreen:false});
    const wait = new Map();
    let next = 0;
    window.requestAnimationFrame = fn => { wait.set(++next, fn); return next; };
    window.cancelAnimationFrame = id => wait.delete(id);
    let now = 0;
    // One of the movie's frames at 24 a second, or none.
    function step(ms = 1000 / 24 + 0.01) {
      now += ms;
      const callbacks = Array.from(wait.values());
      wait.clear();
      for (const fn of callbacks) fn(now);
    }
    function check(ok, message) {
      if (!ok) throw new Error(message);
    }
    const p = document.createElement("swf2es-player");
    p.style.cssText = "position:fixed;left:0;top:0";
    p.setAttribute("allowscriptaccess", "never");
    document.body.append(p);
    let look = null;
    p.frameListener = stats => {
      if (!stats.drew || !look) return;
      const {gl} = p;
      const pixel = new Uint8Array(4);
      look.colours = look.points.map(([x, y]) => {
        gl.readPixels(x, gl.drawingBufferHeight - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return ((pixel[0] << 16) | (pixel[1] << 8) | pixel[2]).toString(16).padStart(6, "0");
      }).join();
    };
    // The stage at \`points\` once what the script did is drawn, by the next frames.
    const colours = (...points) => {
      look = {points, colours: ""};
      for (let i = 0; i < 3 && !look.colours; i++) step();
      return look.colours;
    };
    const run = code => new (async () => {}).constructor("scripting", "document", code)(
      scripting, {querySelector: () => p});

    // The first makes its movie; the second plays in the element of the first.
    const [as3, avm1] = ${JSON.stringify(examples)};
    await run(as3);
    check(p.offsetWidth === 760 && p.offsetHeight === 480, "size " + [p.offsetWidth, p.offsetHeight]);
    const {root} = scripting(p);
    const ball = root.getChildAt(0);
    check(p.player.frameRate === 24 && root.totalFrames === 1, "timeline");
    check(colours([10, 240], [600, 240]) === "ffcc00,203040", "AS3 drew " + look.colours);
    const {x} = ball;
    step();
    check(ball.x === x + 4, "onFrame " + [x, ball.x]);
    const movie = scripting(p);
    const order = [];
    const offs = ["render", "exitFrame", "frameConstructed", "enterFrame"].map(type =>
      movie.on(root, type, () => order.push(type)));
    offs.push(movie.onFrame(() => {
      order.push("onFrame");
      root.stage.invalidate();
    }));
    step();
    for (const off of offs) off();
    check(order.join() === "enterFrame,frameConstructed,exitFrame,onFrame,render", "order " + order);

    await run("const element = document.querySelector();" + avm1);
    check(!p.player.scripting && p.player.avm1, "the VM of ActionScript 2");
    const {box} = scripting(p, "avm1").root;
    check(colours([50, 50], [110, 50]) === "3366ff,ffffff", "AVM1 drew " + look.colours);
    p.player.pointer.handle("move", {x: 50, y: 50});
    p.player.pointer.handle("down", {x: 50, y: 50});
    p.player.pointer.handle("up", {x: 50, y: 50});
    check(box._x === 20, "onRelease " + box._x);
    check(colours([10, 50], [110, 50]) === "ffffff,3366ff", "AVM1 moved " + look.colours);

    // Its bytes are a SWF's as any: without code of their own, without a VM.
    await p.load(blankSwf({width: 100, height: 50}));
    check(!p.player.scripting && p.offsetWidth === 100, "bytes");
    let refused = null;
    await p.load({width: 100}).catch(error => { refused = error; });
    check(refused instanceof RangeError && !p.player, "refused " + refused);
    p.remove();
    return "ok";
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
assert.equal(value, "ok");
console.log("an empty movie: filled by AS3 and AVM1 scripting as the guide does");
