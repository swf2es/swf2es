// The compiler's instance (packages/codegen/src/instances.ts), once another
// has taken its place, is let go of with its memory: tens of megabytes of a
// large application's, that any part of the wrapper would hold by keeping
// the instance rather than asking for it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { queryObjects } from "node:v8";
import { type Codegen, createCodegen } from "../../../packages/codegen/dist/index.js";
import { builtinLibrary } from "../../../packages/player/dist/playerglobal/libraries.js";
import { script } from "./ir-cases.ts";
import { testingModule } from "./testing-module.ts";

const module = await testingModule("testing");
const PANIC = new TextEncoder().encode("\0panic");

/**
 * Instances whose domain wants a rebuild by a move, with a spare made ahead,
 * while `want` says so. Not node's mock, which keeps what each call gave.
 */
function instrument(t: { after(fn: () => void): void }) {
  const state = { want: false };
  const { instantiate, Instance } = WebAssembly;
  const wrapped = async (from: WebAssembly.Module, imports: object) => ({
    exports: {
      ...new Instance(from, imports).exports,
      domainWantsCompact: (want: number) => (state.want && want >= 2 ? 1 : 0),
    },
  });
  WebAssembly.instantiate = wrapped as unknown as typeof instantiate;
  t.after(() => {
    WebAssembly.instantiate = instantiate;
  });
  return state;
}

/** Once what this job and its promises held is let go of: the compilers' memories alive after a full collection. */
async function memories(): Promise<number> {
  await new Promise((resolve) => setImmediate(resolve));
  return queryObjects((WebAssembly as unknown as { Memory: new () => object }).Memory as never, {
    format: "count",
  }) as unknown as number;
}

/** A compiler that has used each part of the wrapper: a library, a compile and its key, a child evicted, a SWF held. */
function used(c: Codegen): void {
  c.reset();
  assert.equal(c.add(builtinLibrary, true), 0);
  const child = c.childDomain(0);
  assert.equal(c.add(script([0x24, 7, 0x48]), false, child), 0);
  c.compileModule([], 1);
  assert.ok(c.keyContext(1));
  c.evictDomain(child);
  c.compileActionBlocks(swf, actions, [0]);
}

const swf = new Uint8Array(16);
const actions = { version: 8, blocks: [{ offset: 0, length: 1 }] };

/** What puts another instance in the place of the one in use. */
const REPLACED: Record<string, (c: Codegen) => Promise<void>> = {
  "a move": async (c) => {
    const { completed } = c.usage().moves;
    for (let tries = 0; c.usage().moves.completed === completed; tries++) {
      assert.ok(tries < 1000, "no move was made");
      c.compactStep({ timeRemaining: () => 50 });
      await new Promise((resolve) => setImmediate(resolve));
    }
  },
  "a compaction in the spare": async (c) => {
    for (let tries = 0; !c.compact(); tries++) {
      assert.ok(tries < 10, "no spare was made");
      await new Promise((resolve) => setImmediate(resolve));
    }
  },
  "a recovery": async (c) => {
    assert.equal(c.add(PANIC), 1107);
  },
  "a domain lost": async (c) => {
    // The instance recovery makes is refused, and the fresh one after it is not.
    const { Instance } = WebAssembly;
    let refused = false;
    WebAssembly.Instance = new Proxy(Instance, {
      construct(target, args) {
        if (!refused) {
          refused = true;
          throw new Error("refused for the test");
        }

        return Reflect.construct(target, args);
      },
    });
    try {
      assert.throws(() => c.add(PANIC), /its domain lost/);
    } finally {
      WebAssembly.Instance = Instance;
    }

    used(c);
  },
};

for (const [what, replace] of Object.entries(REPLACED)) {
  test(`the instance ${what} takes the place of is let go of`, async (t) => {
    const state = instrument(t);
    const before = await memories();
    const c = await createCodegen(module);
    used(c);
    for (let i = 0; i < 3; i++) {
      state.want = what === "a move" || what === "a compaction in the spare";
      await replace(c);
      state.want = false;
      c.compileModule([], 0);
      c.compileActionBlocks(swf, actions, [0]);
      assert.ok((await memories()) <= before + 1, "the instance in use alone");
    }

    assert.ok(c.revision());
  });
}
