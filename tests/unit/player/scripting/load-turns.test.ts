// Loads on their own: one whose server never answers, or whose import's
// does not, holds no other, and each comes in the frame after its answer,
// whatever the order asked, as in Flash Player 32's projector over HTTP.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import type { FetchResult } from "../../../../packages/player/dist/hosts.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-load-turns/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const png = readFileSync(new URL("../../../player/images/p.png", import.meta.url));

/** An AVM1 SWF of one frame, which imports from `url` if it is given one. */
function avm1Swf(url?: string): Uint8Array {
  const actions = [...script(`trace("avm1");`, 8)(flashAssembler()).end().bytes()];
  return w.swf({
    version: 8,
    width: 20,
    height: 20,
    frameRate: 24,
    frameCount: 1,
    tags: [
      ...(url === undefined ? [] : [w.importAssets(url, [[9, "Shared"]])]),
      w.doAction(actions),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** An AS3 SWF whose document class traces `name`, which imports from `url` if it is given one. */
function as3Swf(name: string, url?: string): Uint8Array {
  const abc = compiler(out)(
    name,
    `package {
      import flash.display.Sprite;
      public class ${name} extends Sprite { public function ${name}() { trace("${name}"); } }
    }`,
  );
  return w.swf({
    version: 11,
    width: 20,
    height: 20,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      ...(url === undefined ? [] : [w.importAssets(url, [[9, "Shared"]])]),
      w.doAbc(abc, name),
      w.symbolClass([[0, name]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** A player whose fetches wait for `answer`, and what its Loaders' LoaderInfos and SWFs say. */
async function loading() {
  const lines: string[] = [];
  const warnings: string[] = [];
  const waiting = new Map<string, (result: FetchResult) => void>();
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    warn: (message) => warnings.push(message),
    url: "http://example.test/main.swf",
    decodeImage: async () => ({ width: 2, height: 1, rgba: new Uint8Array(8).fill(255) }),
    fetch: ({ url }) =>
      new Promise((resolve) => {
        waiting.set(url.slice(url.lastIndexOf("/") + 1), resolve);
      }),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const root = compiler(out)(
    "TurnsRoot",
    `package {
      import flash.display.Loader;
      import flash.display.Sprite;
      import flash.events.Event;
      import flash.events.IOErrorEvent;
      public class TurnsRoot extends Sprite {
        public function listen(loader:Loader, name:String):void {
          addChild(loader);
          loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void {
            trace(name + " complete");
          });
          loader.contentLoaderInfo.addEventListener(IOErrorEvent.IO_ERROR, function(e:Event):void {
            trace(name + " failed");
          });
        }
      }
    }`,
  );
  const player = new Player(bare(root, 1, "TurnsRoot"), scripting);
  await player.start();

  const rt = scripting.rt;
  const made = (name: string) => {
    const loader = rt.construct(rt.classNamed("flash.display::Loader")) as avm2.AsObject;
    rt.callProperty(player.root.object, rt.publicName("listen"), loader, name);
    return loader;
  };

  return {
    player,
    scripting,
    lines,
    warnings,
    load(url: string) {
      const loader = made(url);
      scripting.loads.requestLoadUrl(loader, url);
      return loader;
    },
    loadBytes(name: string, bytes: Uint8Array) {
      scripting.loads.requestLoad(made(name), bytes);
    },
    answer(url: string, bytes: Uint8Array | null) {
      waiting.get(url)?.({ bytes, status: bytes ? 200 : 404, headers: [] });
    },
    /** Frames until `line` is traced, or enough of them to tell that it never is. */
    async until(line: string) {
      for (let i = 0; i < 500 && !lines.includes(line); i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        player.tick();
      }

      assert.ok(lines.includes(line), `no "${line}" among ${lines.join(", ")}`);
    },
  };
}

test("a load whose server never answers holds none asked after it", { skip }, async (t) => {
  const { player, lines, load, loadBytes, answer, until } = await loading();
  t.after(() => player.destroy());
  load("never.swf");
  load("as3.swf");
  load("avm1.swf");
  load("image.png");
  load("missing.swf");
  loadBytes("bytes", as3Swf("TurnsBytes"));
  await until("bytes complete");

  answer("as3.swf", as3Swf("TurnsUrl"));
  await until("as3.swf complete");
  answer("avm1.swf", avm1Swf());
  await until("avm1.swf complete");
  answer("image.png", png);
  await until("image.png complete");
  answer("missing.swf", null);
  await until("missing.swf failed");

  // And comes itself, however late.
  answer("never.swf", avm1Swf());
  await until("never.swf complete");
  assert.equal(lines.filter((line) => line.endsWith("complete")).length, 5);
});

test("loads come as their servers answer, those of one frame in the order asked", {
  skip,
}, async (t) => {
  const { player, scripting, lines, load, answer, until } = await loading();
  t.after(() => player.destroy());
  load("first.swf");
  load("second.swf");
  load("third.swf");
  answer("third.swf", as3Swf("TurnsThird"));
  await until("third.swf complete");

  answer("second.swf", as3Swf("TurnsSecond"));
  answer("first.swf", as3Swf("TurnsFirst"));
  await scripting.settled();
  player.tick();
  assert.deepEqual(
    lines.filter((line) => line.endsWith("complete")),
    ["third.swf complete", "first.swf complete", "second.swf complete"],
  );
});

test("a load whose import never comes holds no other", { skip }, async (t) => {
  const { player, load, answer, until } = await loading();
  t.after(() => player.destroy());
  load("avm1.swf");
  load("as3.swf");
  load("next.swf");
  answer("avm1.swf", avm1Swf("never1.swf"));
  answer("as3.swf", as3Swf("TurnsImporter", "never2.swf"));
  answer("next.swf", as3Swf("TurnsNext"));
  await until("next.swf complete");

  // Without what they import, which failed, both play on, as Flash has them.
  answer("never1.swf", null);
  await until("avm1.swf complete");
  answer("never2.swf", null);
  await until("as3.swf complete");
});

test("a load whose host never settles its closed fetch is let go of", { skip }, async (t) => {
  const { player, scripting, load } = await loading();
  t.after(() => player.destroy());
  const loader = load("never.swf");
  scripting.loads.closeLoad(loader);
  player.tick();
  assert.equal((scripting.loads as unknown as { loads: unknown[] }).loads.length, 0);
});

test("the host's log is told of each load that brought nothing, and not of one closed", {
  skip,
}, async (t) => {
  const { player, scripting, warnings, load, loadBytes, answer, until } = await loading();
  t.after(() => player.destroy());
  load("missing.swf");
  load("busy.swf");
  load("cut.swf");
  scripting.loads.closeLoad(load("closed.swf"));
  const whole = avm1Swf();
  answer("missing.swf", null);
  answer("busy.swf", new TextEncoder().encode("<html>busy</html>"));
  answer("cut.swf", whole.slice(0, whole.length - 3));
  answer("closed.swf", null);
  await until("busy.swf failed");
  await until("cut.swf complete");
  loadBytes("bytes", new Uint8Array(9));
  await until("bytes failed");

  assert.deepEqual(warnings.sort(), [
    "swf2es: http://example.test/busy.swf did not load: its 17 bytes are no SWF or image",
    `swf2es: http://example.test/cut.swf came cut short: ${whole.length - 3} of its ${whole.length} bytes`,
    "swf2es: http://example.test/main.swf/[[DYNAMIC]]/1 did not load: its 9 bytes are no SWF or image",
    "swf2es: http://example.test/missing.swf did not load: the server answered 404",
  ]);
});
