import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  Buffer3D,
  Context3D,
  Program3D,
  Stage3DHost,
  Texture3D,
} from "../../../../../packages/context3d/dist/index.js";
import { registerContext } from "../../../../../packages/player/dist/playerglobal/context3d/context.js";
import { refusalTeller } from "../../../../../packages/player/dist/playerglobal/context3d/errors.js";
import {
  type AsObject,
  type ContextState,
  createBindings,
} from "../../../../../packages/player/dist/playerglobal/context3d/lifecycle.js";
import type { Scripting } from "../../../../../packages/player/dist/scripting.js";
import type { avm2 } from "../../../../../packages/runtime/dist/index.js";

/** A context with a program, its vertex stream and indices set, whose draws `drawn` counts. */
function ready(warned: string[]) {
  const s = {
    contentsScaleListeners: new Set(),
    warn: (line: string) => warned.push(line),
    rt: {
      swfVersion: 30,
      error: (kind: string, id: number, ...values: unknown[]) =>
        new Error([kind, id, ...values].join(" ")),
    },
  } as unknown as Scripting;
  const natives: avm2.Natives = {};
  const bindings = createBindings(s, {} as Stage3DHost);
  registerContext(natives, s, bindings, refusalTeller(s));
  const drawn = { count: 0 };
  const context = { $checking: false } as unknown as AsObject;
  const program = {} as AsObject;
  const indices = {} as AsObject;
  const entry = {
    backend: {
      disposed: false,
      clear: () => {},
      draw: () => drawn.count++,
      present: () => {},
    } as unknown as Context3D,
    backWidth: 64,
    backHeight: 64,
    cleared: 1,
    outputs: [null, null, null],
    program,
    streams: 1,
  } as unknown as ContextState;
  bindings.contexts.set(context, entry);
  const resource = { owner: context, disposed: false };
  bindings.programs.set(program, {
    ...resource,
    value: { attributes: 1, outputs: 1 } as unknown as Program3D,
    reference: new WeakRef(program),
  });
  bindings.buffers.set(indices, {
    ...resource,
    value: {} as Buffer3D,
    reference: new WeakRef(indices),
  });
  const call = (name: string, ...args: unknown[]) =>
    (natives[`flash.display3D::Context3D#${name}`](s.rt) as (...args: unknown[]) => void).apply(
      context,
      args,
    );

  return { bindings, call, context, drawn, entry, indices };
}

const target = { width: 8, height: 8, format: "bgra" } as Texture3D;
const other = { width: 4, height: 4, format: "bgra" } as Texture3D;
const output = { object: {} as AsObject, value: other, depth: false, antiAlias: 0 };

/** What each refusal needs of the context, the call that meets it, and Flash's error. */
const REFUSALS: [string, number, (r: ReturnType<typeof ready>) => void][] = [
  ["drawTriangles", 3694, (r) => r.bindings.contexts.delete(r.context)],
  ["clear", 3694, (r) => r.bindings.contexts.delete(r.context)],
  ["present", 3694, (r) => r.bindings.contexts.delete(r.context)],
  ["drawTriangles", 3746, (r) => (r.entry.compressedTarget = true)],
  ["clear", 3746, (r) => (r.entry.compressedTarget = true)],
  ["drawTriangles", 3698, (r) => (r.entry.backWidth = 0)],
  ["clear", 3698, (r) => (r.entry.backWidth = 0)],
  [
    "present",
    3692,
    (r) => {
      r.entry.backWidth = 0;
      r.entry.cleared = 0;
    },
  ],
  [
    "drawTriangles",
    3692,
    (r) => {
      r.entry.pendingBackBuffer = true;
      r.entry.cleared = 0;
    },
  ],
  ["drawTriangles", 3607, (r) => (r.entry.streams = 0b101)],
  ["drawTriangles", 3728, (r) => (r.entry.outputs[0] = output)],
  ["clear", 3728, (r) => (r.entry.outputs[0] = output)],
  [
    "drawTriangles",
    3729,
    (r) => {
      r.entry.target = { value: target, initialized: true } as ContextState["target"];
      r.entry.outputs[0] = output;
    },
  ],
  [
    "drawTriangles",
    3774,
    (r) => {
      r.entry.target = { value: target, initialized: true } as ContextState["target"];
      r.entry.targetDepth = false;
      r.entry.targetAntiAlias = 0;
      r.entry.outputs[0] = { ...output, value: target };
    },
  ],
  [
    "drawTriangles",
    3601,
    (r) => {
      const indices = r.bindings.buffers.get(r.indices);
      if (indices) {
        indices.disposed = true;
      }
    },
  ],
];

test("what a draw, clear or present refuses with error checking off is named once as a warning", () => {
  for (const [name, id, spoil] of REFUSALS) {
    const warned: string[] = [];
    const r = ready(warned);
    r.call("drawTriangles", r.indices);
    r.call("clear");
    assert.equal(r.drawn.count, 1);
    assert.deepEqual(warned, [], "nothing to say of a draw that is done");

    spoil(r);
    for (let i = 0; i < 3; i++) {
      r.call(name, ...(name === "drawTriangles" ? [r.indices] : []));
    }

    assert.equal(r.drawn.count, 1, `${name} #${id} drew`);
    assert.equal(warned.length, 1, `${name} #${id}: ${warned.join("\n")}`);
    assert.match(
      warned[0],
      new RegExp(`^swf2es: flash.display3D::Context3D#${name}: .* \\(Error #${id}\\)$`),
    );
  }
});

test("the same is an error alone with error checking on", () => {
  for (const [name, id, spoil] of REFUSALS) {
    const warned: string[] = [];
    const r = ready(warned);
    r.call("clear");
    spoil(r);
    r.context.$checking = true;
    assert.throws(
      () => r.call(name, ...(name === "drawTriangles" ? [r.indices] : [])),
      new RegExp(`Error ${id}`),
      `${name} #${id}`,
    );
    assert.deepEqual(warned, []);
  }
});
