// A field's selection and caret as Flash Player 32 draws them, their pixels
// read in both VMs: white on black with the focus, on dark grey where a
// field without it shows its selection always, and a caret that blinks.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { withPage } from "../player/chrome.ts";

/** Where to save the pictures of the fields, `--write DIR`. */
const at = process.argv.indexOf("--write");
const dir = at > 0 ? process.argv[at + 1] : null;

const { value, exception } = await withPage("runSwf", (evaluate) =>
  evaluate<string>(`(async () => {
    const {configure, scripting} = await import("@swf2es/web");
    configure({cache:false, loadingScreen:false});
    const wait = new Map();
    let next = 0;
    window.requestAnimationFrame = fn => { wait.set(++next, fn); return next; };
    window.cancelAnimationFrame = id => wait.delete(id);
    let now = 0;
    // One of the movie's frames at 24 a second.
    function step() {
      now += 1000 / 24 + 0.01;
      const callbacks = Array.from(wait.values());
      wait.clear();
      for (const fn of callbacks) fn(now);
    }
    function check(ok, message) {
      if (!ok) throw new Error(message);
    }
    const p = document.createElement("swf2es-player");
    p.style.cssText = "position:fixed;left:0;top:0";
    document.body.append(p);
    const pictures = [];
    let points = [];
    let seen = "";
    let draws = 0;
    p.frameListener = stats => {
      if (!stats.drew) return;
      draws++;
      const {gl} = p;
      const pixel = new Uint8Array(4);
      seen = points.map(([x, y]) => {
        gl.readPixels(x, gl.drawingBufferHeight - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return ((pixel[0] << 16) | (pixel[1] << 8) | pixel[2]).toString(16).padStart(6, "0");
      }).join();
      if (${dir !== null}) pictures.push(gl.canvas.toDataURL());
    };
    const drawn = () => {
      const before = draws;
      for (let i = 0; i < 3 && draws === before; i++) step();
      check(draws > before, "drawn");
      return seen;
    };
    // How many frames each of the caret's states lasts, over \`frames\`.
    const blinks = frames => {
      const lasted = [];
      let was = seen;
      let since = 0;
      for (let i = 0; i < frames; i++) {
        step();
        since++;
        if (seen !== was) {
          lasted.push(since);
          since = 0;
          was = seen;
        }
      }
      return lasted;
    };

    // A full block's glyph fills its place: the text's own colour, and the highlight in the gaps.
    const text = "\\u2588\\u2588\\u2588   \\u2588\\u2588\\u2588";
    await p.load({width: 200, height: 60});
    {
      const movie = scripting(p);
      const field = movie.create("flash.text.TextField");
      const format = movie.create("flash.text.TextFormat", "Arial", 18, 0xff0000);
      field.type = "input";
      field.defaultTextFormat = format;
      field.x = 10;
      field.y = 10;
      field.width = 180;
      field.height = 30;
      field.text = text;
      movie.root.addChild(field);
      const middle = i => {
        const box = field.getCharBoundaries(i);
        return [Math.round(10 + box.x + box.width / 2), Math.round(10 + box.y + box.height / 2)];
      };
      points = [0, 1, 4, 7, 8].map(middle);
      field.setSelection(1, 7);
      check(drawn() === "ff0000,ff0000,ffffff,ff0000,ff0000", "without the focus " + seen);
      field.alwaysShowSelection = true;
      check(drawn() === "ff0000,ffffff,555555,ff0000,ff0000", "always shown " + seen);
      movie.root.stage.focus = field;
      check(drawn() === "ff0000,ffffff,000000,ff0000,ff0000", "with the focus " + seen);
      const still = draws;
      for (let i = 0; i < 24; i++) step();
      check(draws === still, "a selection has no caret to blink " + (draws - still));

      // Its caret after the last character, in that one's colour.
      const last = field.getCharBoundaries(8);
      points = [[Math.floor(10 + last.x + last.width), Math.round(10 + last.y + last.height / 2)]];
      field.setSelection(9, 9);
      check(drawn() === "ff0000", "caret " + seen);
      const before = draws;
      const lasted = blinks(65);
      check(lasted.length > 5 && lasted.slice(1).every(n => n === 10), "blinks " + lasted);
      check(draws - before === lasted.length, "drawn for each blink alone " + (draws - before));
      while (seen !== "ffffff") step();
      field.setSelection(0, 0);
      field.setSelection(9, 9);
      check(drawn() === "ff0000", "shown as it moves " + seen);
      field.selectable = false;
      movie.root.stage.focus = null;
      movie.root.stage.focus = field;
      check(drawn() === "ffffff", "no caret in one not selectable " + seen);
      points = [0, 1, 4, 7, 8].map(middle);
    }

    await p.load({width: 200, height: 60, actionScript: 2});
    {
      const movie = scripting(p, "avm1");
      const {root} = movie;
      root.createTextField("field", 1, 10, 10, 180, 30);
      const {field} = root;
      field.type = "input";
      field.text = text;
      const format = movie.create("TextFormat", "Arial", 18, 0xff0000);
      field.setTextFormat(format);
      const selection = movie.global.Selection;
      selection.setFocus(field);
      selection.setSelection(1, 7);
      check(drawn() === "ff0000,ffffff,000000,ff0000,ff0000", "AVM1 " + seen);
      selection.setSelection(9, 9);
      check(drawn() === "ff0000,ff0000,ffffff,ff0000,ff0000", "AVM1's caret alone " + seen);
      const before = draws;
      for (let i = 0; i < 60; i++) step();
      check(draws - before === 6, "AVM1 blinks " + (draws - before));
      selection.setFocus(null);
      drawn();
      const still = draws;
      for (let i = 0; i < 24; i++) step();
      check(draws === still, "no blinking without the focus " + (draws - still));
    }

    p.remove();
    return JSON.stringify(pictures);
  })()`),
);
assert.equal(exception, null, exception ?? "browser exception");
if (dir !== null) {
  for (const [i, url] of (JSON.parse(value ?? "[]") as string[]).entries()) {
    writeFileSync(`${dir}/${i}.png`, Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
  }
}

console.log("a field's selection and its blinking caret, as Flash Player draws them");
