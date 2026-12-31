import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { playerNatives } from "../../../../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../../../../packages/player/dist/scripting.js";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

test("Capabilities reads each player's captured screen values", async () => {
  const first = new Scripting(await createCodegen(wasm), {
    screenCapabilities: {
      screenResolutionX: 1536,
      screenResolutionY: 864,
      pixelAspectRatio: 1,
      screenDPI: 72,
    },
  });
  const second = new Scripting(await createCodegen(wasm), {
    screenCapabilities: {
      screenResolutionX: 2560,
      screenResolutionY: 1440,
      pixelAspectRatio: 1.25,
      screenDPI: 96,
    },
  });
  const dpiOnly = new Scripting(await createCodegen(wasm), {
    screenCapabilities: { screenDPI: 96 },
  });
  const values = (s: Scripting) => {
    const natives = playerNatives(s);
    return ["screenResolutionX", "screenResolutionY", "pixelAspectRatio", "screenDPI"].map((name) =>
      natives[`flash.system::Capabilities.get:${name}`](s.rt).call(null),
    );
  };

  assert.deepEqual(values(first), [1536, 864, 1, 72]);
  assert.deepEqual(values(second), [2560, 1440, 1.25, 96]);
  assert.deepEqual(values(dpiOnly), [0, 0, 1, 96]);
  assert.deepEqual(values(first), [1536, 864, 1, 72]);
});

test("Capabilities._internal is 36, as Flash Player 32 and AIR 51.3 report it", async () => {
  const s = new Scripting(await createCodegen(wasm));
  assert.equal(playerNatives(s)["flash.system::Capabilities.get:_internal"](s.rt).call(null), 36);
});

test("an AIR application made for phones has the player's box as its screen, no other has", async () => {
  const run = async (profile: string, air = true) => {
    const s = new Scripting(await createCodegen(wasm), {
      air,
      application: {
        descriptor: `<application><id>a</id><supportedProfiles>${profile}</supportedProfiles></application>`,
        id: "a",
        arguments: [],
      },
      screenCapabilities: { screenResolutionX: 1920, screenResolutionY: 1080, screenDPI: 96 },
    });
    const natives = playerNatives(s);
    const screen = () =>
      ["screenResolutionX", "screenResolutionY", "screenDPI"].map((name) =>
        natives[`flash.system::Capabilities.get:${name}`](s.rt).call(null),
      );
    return { s, screen };
  };

  const phone = await run("mobileDevice");
  assert.deepEqual(phone.screen(), [1920, 1080, 96]);
  phone.s.setScreenBox(320, 480);
  assert.deepEqual(phone.screen(), [320, 480, 96]);
  phone.s.setScreenBox(480, 320);
  assert.deepEqual(phone.screen(), [480, 320, 96]);
  // An element hidden, which has no box.
  phone.s.setScreenBox(0, 0);
  assert.deepEqual(phone.screen(), [480, 320, 96]);

  for (const other of [await run("desktop"), await run("mobileDevice", false)]) {
    other.s.setScreenBox(320, 480);
    assert.deepEqual(other.screen(), [1920, 1080, 96]);
  }
});
