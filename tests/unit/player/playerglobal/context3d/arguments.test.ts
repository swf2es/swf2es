import assert from "node:assert/strict";
import { test } from "node:test";
import { argumentChecks } from "../../../../../packages/player/dist/playerglobal/context3d/arguments.js";
import type { ContextState } from "../../../../../packages/player/dist/playerglobal/context3d/lifecycle.js";
import type { Scripting } from "../../../../../packages/player/dist/scripting.js";

test("a compressed texture has a side of 4 at least from SWF 17", () => {
  const at = (swfVersion: number, width: number, height: number) => {
    const rt = { swfVersion, error: (kind: string, id: number) => new Error(`${kind} ${id}`) };
    const { levelledTexture } = argumentChecks({ rt } as unknown as Scripting);
    const entry = { profile: "baseline" } as ContextState;
    return levelledTexture(entry, "compressed", width, height, 0, 2048, 3683);
  };

  for (const [width, height] of [
    [1, 1],
    [2, 2],
    [4, 2],
    [2, 4],
  ]) {
    assert.equal(at(16, width, height), "compressed");
    assert.throws(() => at(17, width, height), /ArgumentError 3745/);
  }

  assert.equal(at(17, 4, 4), "compressed");
});
