import assert from "node:assert/strict";
import { test } from "node:test";
import { responseBytes } from "../../../packages/player/dist/responses.js";

const HEAD = { status: 200, headers: [] };

/** A response of `pieces`, telling `length` where given. */
function response(pieces: string[], length?: number): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(new TextEncoder().encode(piece));
      }

      controller.close();
    },
  });
  return new Response(body, {
    headers: length === undefined ? {} : { "content-length": String(length) },
  });
}

/** What a reader hears of it, and the bytes it is given at the end. */
async function read(of: Response, piecesOnly?: boolean): Promise<[string[], string]> {
  const told: string[] = [];
  const progress = {
    piecesOnly,
    open: (_: unknown, total: number) => told.push(`open ${total}`),
    data: (chunk: Uint8Array) => told.push(new TextDecoder().decode(chunk)),
  };
  const bytes = await responseBytes(of, HEAD, progress);
  return [told, new TextDecoder().decode(bytes)];
}

test("a body is told by its pieces and given whole, whatever length was told", async () => {
  assert.deepEqual(await read(response(["ab", "c", "de"], 5)), [
    ["open 5", "ab", "c", "de"],
    "abcde",
  ]);
  assert.deepEqual(await read(response(["ab", "c"])), [["open 0", "ab", "c"], "abc"]);
  assert.deepEqual(await read(response(["ab", "c"], 2)), [["open 2", "ab", "c"], "abc"]);
  assert.equal(new TextDecoder().decode(await responseBytes(response(["ab", "c"]), HEAD)), "abc");
});

test("a body wanted by its pieces alone is not held for the end", async () => {
  for (const length of [undefined, 5]) {
    const [told, whole] = await read(response(["ab", "c", "de"], length), true);
    assert.deepEqual(told, [`open ${length ?? 0}`, "ab", "c", "de"]);
    assert.equal(whole, "");
  }
});
