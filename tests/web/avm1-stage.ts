// The stage of an AVM1 movie that plays by itself, laid out in an element of
// another size as Flash Player 32 lays it out in its window: Stage's scale
// mode, alignment, size and onResize, what a SWF loaded into level 0
// brings, and full screen, the browser's on a click and an embedder's.
import assert from "node:assert/strict";
import { withPage } from "../player/chrome.ts";

const LAID_OUT = `(async () => {
    const {blankSwf, configure, scripting} = await import("@swf2es/web");
    configure({cache:false, loadingScreen:false});
    const wait = new Map();
    let next = 0;
    window.requestAnimationFrame = fn => { wait.set(++next, fn); return next; };
    window.cancelAnimationFrame = id => wait.delete(id);
    let now = 0;
    function step() {
      now += 1000 / 24 + 0.01;
      const callbacks = Array.from(wait.values());
      wait.clear();
      for (const fn of callbacks) fn(now);
    }
    function check(ok, message) {
      if (!ok) throw new Error(message);
    }
    const settle = async (until, what) => {
      for (let i = 0; i < 200; i++) {
        if (until()) return;
        step();
        await new Promise(done => setTimeout(done, 5));
      }
      throw new Error("never: " + what);
    };
    const p = document.createElement("swf2es-player");
    p.style.cssText = "position:fixed;left:0;top:0";
    p.setAttribute("width", "400");
    p.setAttribute("height", "200");
    document.body.append(p);
    let shown = "";
    p.frameListener = stats => {
      if (!stats.drew) return;
      const {gl} = p;
      const pixel = new Uint8Array(4);
      // Where the red box starts and ends along a row 10 pixels below the element's middle.
      const at = [];
      let was = false;
      for (let x = 0; x < 400; x++) {
        gl.readPixels(x, 90, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        const red = pixel[0] > 200 && pixel[1] < 50;
        if (red !== was) at.push(x);
        was = red;
      }
      shown = at.join("-");
    };
    // A red box over the left half of a stage of 100 by 100.
    const fill = root => {
      const box = root.createEmptyMovieClip("box", 1);
      box.beginFill(0xff0000);
      box.lineTo(50, 0);
      box.lineTo(50, 100);
      box.lineTo(0, 100);
      box.endFill();
    };
    const layouts = [];
    p.addEventListener("stagelayout", e => layouts.push(e.detail.scaleMode + "/" + e.detail.align));

    await p.load({width: 100, height: 100, actionScript: 2});
    const movie = scripting(p, "avm1");
    const {root} = movie;
    const {Stage} = movie.global;
    fill(root);
    const told = [];
    const listener = movie.create("Object");
    listener.onResize = movie.fn(() => { told.push(Stage.width + "x" + Stage.height); });
    Stage.addListener(listener);
    const size = () => Stage.width + "x" + Stage.height;
    const drawn = () => { step(); step(); return shown; };

    // showAll fits the stage whole, 200 pixels wide in the middle.
    check(drawn() === "100-200" && size() === "100x100", "showAll " + shown + " " + size());
    Stage.scaleMode = "noScale";
    check(told.join() === "400x200" && size() === "400x200", "onResize within the setter " + told);
    check(drawn() === "150-200", "noScale " + shown);
    Stage.scaleMode = "noScale";
    Stage.align = "TL";
    check(drawn() === "" && told.length === 1, "at the top, clear of the row " + shown + " " + told);
    Stage.align = "L";
    check(drawn() === "0-50" && Stage.align === "L", "left " + shown);
    Stage.scaleMode = "exactFit";
    check(size() === "100x100" && told.length === 1, "exactFit " + size() + " " + told);
    Stage.scaleMode = "noScale";
    check(told.join() === "400x200,400x200", "noScale again " + told);

    // The element resized, in noScale alone.
    p.setAttribute("width", "300");
    await settle(() => told.length === 3, "onResize as the element is resized");
    check(told[2] === "300x200", "resized " + told);
    Stage.scaleMode = "showAll";
    p.setAttribute("width", "400");
    await new Promise(done => setTimeout(done, 100));
    step();
    check(told.length === 3 && size() === "100x100", "showAll keeps the SWF's " + told);
    await Promise.resolve();
    // Each tells what the stage has once the script that set it is done.
    check(layouts[0] === "showAll/" && layouts.length === 7 && layouts.at(-1) === "showAll/L",
      "stagelayout " + layouts);

    // Another SWF in level 0: its size and frame rate, on the first one's colour.
    const url = URL.createObjectURL(new Blob([
      blankSwf({width: 200, height: 100, frameRate: 12, background: 0x336699, actionScript: 2}),
    ]));
    root.loadMovie(url);
    await settle(() => p.player.frameRate === 12, "level 0's frame rate");
    check(size() === "200x100" && p.player.width === 200, "level 0's size " + size());
    check(p.player.background === 0xffffff, "the first one's colour");
    step();
    step();
    fill(movie.root);
    Stage.align = "";
    check(drawn() === "0-100", "level 0's stage fills the element " + shown);
    check(p.offsetWidth === 400, "the element's own size");
    p.remove();

    // The embedding's scale and salign, until a script sets others.
    p.setAttribute("scale", "noScale");
    p.setAttribute("salign", "R");
    document.body.append(p);
    await p.load({width: 100, height: 100, actionScript: 2});
    const again = scripting(p, "avm1");
    const stage = again.global.Stage;
    check(stage.scaleMode + stage.align + stage.width === "noScaleR400",
      "the element's own " + [stage.scaleMode, stage.align, stage.width]);
    fill(again.root);
    check(drawn() === "300-350", "right " + shown);
    p.setAttribute("salign", "L");
    check(drawn() === "0-50", "the page's change " + shown);
    stage.align = "R";
    p.setAttribute("salign", "");
    check(drawn() === "300-350", "a script's setting stays " + shown);
    p.remove();
    return "ok";
  })()`;

/** A movie whose clicks take full screen and leave it, playing by the page's own frames. */
const FULL_SCREEN = `(async () => {
    const {configure, scripting} = await import("@swf2es/web");
    configure({cache:false, loadingScreen:false, fullScreen: window.ownScreen});
    window.told = [];
    window.player = document.createElement("swf2es-player");
    player.style.cssText = "position:fixed;left:0;top:0;width:200px;height:100px;z-index:1000";
    document.body.append(player);
    await player.load({width: 100, height: 100, actionScript: 2, version: 9});
    const movie = scripting(player, "avm1");
    const {Stage, Mouse, Key} = movie.global;
    window.stage = Stage;
    window.made = () => movie.create("Object");
    Stage.scaleMode = "noScale";
    const listener = movie.create("Object");
    listener.onFullScreen = movie.fn(full => { told.push(full + " " + Stage.displayState); });
    listener.onMouseUp = movie.fn(() => {
      Stage.displayState = Stage.displayState === "normal" ? "fullScreen" : "normal";
      told.push("click " + Stage.displayState);
    });
    Stage.addListener(listener);
    Mouse.addListener(listener);
    return true;
  })()`;

await withPage("runSwf", async (evaluate, send, fresh) => {
  const ask = async <T>(expression: string): Promise<T> => {
    const { value, exception } = await evaluate<T>(expression);
    assert.equal(exception, null, exception ?? "browser exception");
    return value as T;
  };
  const until = async (what: string, expression: string) => {
    for (let i = 0; i < 100; i++) {
      if (await ask<boolean>(expression)) {
        return;
      }

      await new Promise((done) => setTimeout(done, 50));
    }

    assert.fail(`never: ${what}, told ${JSON.stringify(await ask("told"))}`);
  };
  const click = async () => {
    const at = { x: 50, y: 50, button: "left", clickCount: 1 };
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at, button: "none" });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
    await until("the click", 'told.some(line => line.startsWith("click"))');
  };
  const told = () => ask<string[]>("told.splice(0)");

  assert.equal(await ask(LAID_OUT), "ok");
  await fresh();

  // As the plug-in: not without the page's word for it, and only on a click.
  await ask(FULL_SCREEN);
  await click();
  assert.deepEqual(await told(), ["click normal"]);
  await ask('player.setAttribute("allowfullscreen", "true"); true');
  await click();
  assert.deepEqual(await told(), ["true fullScreen", "click fullScreen"]);
  await until("full screen", "document.fullscreenElement === player");
  await until("noScale's stage as wide as the page", "stage.width === innerWidth");
  // Its source rect, 50 by 100 of the stage, fitted to the screen.
  await ask(
    "stage.fullScreenSourceRect = Object.assign(made(), {x: 0, y: 0, width: 50, height: 100}); true",
  );
  await until(
    "the source rect on the screen",
    `(() => {
    const {width, height} = player.shadowRoot.querySelector("canvas").getBoundingClientRect();
    return Math.round(height) === innerHeight && Math.round(width) === Math.round(innerHeight / 2);
  })()`,
  );

  await ask("stage.fullScreenSourceRect = null; true");
  await until("the whole stage on the screen", "stage.width === innerWidth");

  // The browser leaves, as on the user's Esc.
  await ask("document.exitFullscreen().then(() => true)");
  await until("the way out told", "told.length > 0");
  assert.deepEqual(await told(), ["false normal"]);
  await until("the element's stage again", "stage.width === 200");
  await ask('stage.displayState = "fullScreen"; true');
  assert.equal(await ask("stage.displayState"), "normal");
  assert.deepEqual(await told(), []);

  // A click in and a click out.
  await click();
  await until("full screen again", "document.fullscreenElement === player");
  await told();
  await click();
  assert.deepEqual(await told(), ["false normal", "click normal"]);
  await until("the page again", "document.fullscreenElement === null");
  await fresh();

  // An embedder's own window: at any time, with no attribute.
  await ask(`window.asked = [];
    window.ownScreen = {
      set: full => { asked.push(full); },
      onChange: listener => { window.changed = listener; return () => {}; },
    };
    true`);
  await ask(FULL_SCREEN);
  await ask('stage.displayState = "fullScreen"; true');
  assert.deepEqual(await told(), ["true fullScreen"]);
  await ask("changed(false); true");
  assert.deepEqual(await told(), ["false normal"]);
  await ask('stage.displayState = "FULLSCREEN"; player.remove(); true');
  assert.deepEqual(await ask("asked"), [true, true, false]);
});
console.log(
  "an AVM1 movie's own stage: scaled, aligned, resized, replaced and in full screen as in Flash Player",
);
