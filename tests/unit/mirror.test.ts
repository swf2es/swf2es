import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The player's unit tests mirror its sources (docs/architecture/player.md, "Source
// layout"): tests/unit/player/<path>.test.ts tests packages/player/src/<path>.ts,
// so that a module's tests are where its path says.
const tests = fileURLToPath(new URL("player/", import.meta.url));
const sources = fileURLToPath(new URL("../../packages/player/src/", import.meta.url));

// Tests that mirror no one file, each with why.
const crossCutting: Record<string, string> = {
  "time.test.ts": "the player's clock and pacing, apart from player.test.ts's frame counts",
  "display/transform.test.ts": "a display object's scales and rotation, apart from display.test.ts",
  "media/timeline-sounds.test.ts":
    "timeline sounds through the timeline, audio.ts, sounds.ts and the player",
  "media/mp3-unavailable.test.ts":
    "an engine that cannot compile the MP3 decoder, through library loading, extract.ts and Sound",
  "media/stream-sync.test.ts":
    "stream cursors and catch-up across the player, audio hosts, AVM1 and AS3 loaders",
  "playerglobal/natives-coverage.test.ts":
    "the natives the player's libraries declare against the runtime's and playerglobal's",
  "allow-networking.test.ts":
    "allowNetworking's modes over everything that asks the network or the page, in both VMs",
  "avm1/globals/AsBroadcaster.test.ts":
    "AsBroadcaster is the runtime's; the player's own broadcasters, TextField and MovieClipLoader, on it",
  "playerglobal/flash/text/default-formats.test.ts":
    "a field's default format and selection through TextField, TextFormat, textobjects.ts and text.ts",
  "playerglobal/flash/display/points.test.ts":
    "globalToLocal and localToGlobal from an AS3 script, apart from DisplayObject.test.ts",
  "playerglobal/flash/display/boxes.test.ts":
    "sizes, bounds and pixelBounds of nested turned objects from an AS3 script, apart from DisplayObject.test.ts",
  "playerglobal/flash/display/turns.test.ts":
    "scales, rotations and matrices from an AS3 script, apart from DisplayObject.test.ts",
  "playerglobal/flash/display/bitmaps.test.ts":
    "BitmapData's refusals, rects and files from an AS3 script, apart from BitmapData.test.ts's numbers",
  "playerglobal/nulls.test.ts":
    "what setters and methods that take strings and arrays say of null, over many of playerglobal's classes",
  "input/avm1-keys.test.ts":
    "keys and focus between an AS3 host and the AVM1 movies it loads: keyboard.ts, avm1.ts and AVM1's focus",
  "input/avm1-focus.test.ts":
    "one focus and one Selection across an AS3 host and its AVM1 movies: keyboard.ts, avm1.ts, Selection",
  "avm1/callbacks.test.ts":
    "clips removed by what the player calls and by what the queue runs: timers.ts, loads, input and sockets",
  "avm1/super.test.ts":
    "where super starts in what the player and native classes call: the runtime's callMember, XML, LoadVars, flash.geom",
  "avm1/child-names.test.ts":
    "the names containers keep of their children under random scripts: paths.ts, container.ts and MovieClip",
  "avm1/looks.test.ts":
    "AVM1's timers on a real clock through Player.advance: timers.ts, clock.ts and the runtime's timers",
  "bitmap/library-bitmaps.test.ts":
    "a SWF's lossless bitmaps inflated when wanted and let go of once uploaded: timeline.ts, symbol-stores.ts, bitmap.ts, paints.ts",
  "bitmap/first-use.test.ts":
    "a SWF's images decoded at their first use, in both VMs: images.ts, bitmap.ts, timeline.ts and the hosts' option",
  "bitmap/store-textures.test.ts":
    "bitmaps uploaded in part, whatever writes them: bitmap.ts, ops.ts, paints.ts and the renderer's textures",
  "class-constructors.test.ts":
    "one hidden class for a class's objects from compiled new, rt.construct, allocate, Event.clone and AMF",
  "playerglobal/flash/geom/Matrix.test.ts":
    "Matrix's invert and concat, which playerglobal has in AS3: as3/playerglobal/src/flash/geom/Matrix.as",
  "playerglobal/flash/utils/describeType.test.ts":
    "flash.utils.describeType, which playerglobal has in AS3: as3/playerglobal/src/flash/utils/describeType.as",
  "scripting/avm1-loads.test.ts":
    "AVM1 SWFs as Loaders' content: loads.ts, load-content.ts and avm1-movies.ts",
  "scripting/disable-avm1-loading.test.ts":
    "Security.disableAVM1Loading over loads from URLs and bytes: loads.ts, load-progress.ts and Security",
  "scripting/due-scripts.test.ts":
    "which clips the rounds of frame scripts go by, counted and under random scripts: frame-scripts.ts, frame.ts, lifecycle.ts and movieclip.ts",
  "scripting/evicted-domains.test.ts":
    "loads into domains the compiler let go of: loads.ts, load-progress.ts and code.ts",
  "scripting/load-images.test.ts":
    "images as Loaders' content: loads.ts, load-content.ts and bitmap's decoders",
  "scripting/load-turns.test.ts":
    "loads answered in another order than asked, or never: loads.ts, imports.ts and avm1-movies.ts",
  "playerglobal/air-only.test.ts":
    "AIR's classes on the web and in AIR: playerglobal's marks, codegen's series, lookups by name",
};

test("each test under tests/unit/player mirrors a source of the player", () => {
  const files = readdirSync(tests, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".test.ts"));
  assert.ok(files.length > 0);

  const strays = files.filter(
    (file) =>
      !(file in crossCutting) && !existsSync(`${sources}${file.replace(/\.test\.ts$/, ".ts")}`),
  );
  assert.deepEqual(strays, []);

  const gone = Object.keys(crossCutting).filter((file) => !files.includes(file));
  assert.deepEqual(gone, [], "an allowed test that no longer exists");
});
