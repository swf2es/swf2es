// A player whose loads' links wait until a test lets them go, for the tests of
// the frames that wait for them (loads.test.ts) and of the images decoded
// meanwhile (load-images.test.ts).
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/**
 * A player by the real clock whose root traces each ENTER_FRAME, has
 * arm(ms) trace "timeout <ms>" after `ms` and every(ms) "tick" each `ms`,
 * its loads' links held until `release` is called; `step` moves the clock
 * by a 60 Hz display's interval and advances. `out` is the test file's own.
 */
export async function heldLoading(
  out: string,
  options: Partial<ConstructorParameters<typeof Scripting>[1]> = {},
) {
  const compile = compiler(out);
  const lines: string[] = [];
  let now = 0;
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: () => now,
    ...options,
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const root = compile(
    "HoldRoot",
    `package {
      import flash.display.Sprite;
      import flash.events.Event;
      import flash.utils.setInterval;
      import flash.utils.setTimeout;
      public class HoldRoot extends Sprite {
        public function HoldRoot() {
          addEventListener(Event.ENTER_FRAME, function(e:Event):void { trace("frame"); });
        }
        public function arm(ms:int):void {
          setTimeout(function():void { trace("timeout " + ms); }, ms);
        }
        public function every(ms:int):void {
          setInterval(function():void { trace("tick"); }, ms);
        }
      }
    }`,
  );
  const player = new Player(bare(root, 1, "HoldRoot"), scripting);
  await player.start();

  const code = scripting.code as unknown as { link: (...args: unknown[]) => Promise<unknown> };
  const link = code.link.bind(code);
  // hold() makes the links from then on wait for the next release.
  let release = () => {};
  let held = Promise.resolve();
  const hold = () => {
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  hold();
  code.link = async (...args) => {
    await held;
    return link(...args);
  };

  const rt = scripting.rt;
  const loader = rt.construct(rt.classNamed("flash.display::Loader")) as avm2.AsObject;
  rt.callProperty(player.root.object, rt.publicName("addChild"), loader);
  const step = (calls = 1) => {
    for (let i = 0; i < calls; i++) {
      now += 1000 / 60;
      player.advance(1000 / 60);
    }
  };
  // The host's typical interval, known.
  step(10);
  lines.length = 0;
  const arm = (ms: number) => rt.callProperty(player.root.object, rt.publicName("arm"), ms);
  const every = (ms: number) => rt.callProperty(player.root.object, rt.publicName("every"), ms);
  const content = () => rt.getProperty(loader, rt.publicName("content"));
  return { scripting, loader, lines, step, arm, every, content, hold, release: () => release() };
}
