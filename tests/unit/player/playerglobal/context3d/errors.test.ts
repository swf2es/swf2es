import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Context3DError,
  context3DErrorKind,
  isContext3DError,
  TextureBindingError,
  VertexOffsetError,
} from "../../../../../packages/context3d/dist/index.js";
import { translateErrors } from "../../../../../packages/player/dist/playerglobal/context3d/errors.js";
import type { Scripting } from "../../../../../packages/player/dist/scripting.js";
import type { avm2 } from "../../../../../packages/runtime/dist/index.js";

test("a refused Context3D call is Flash's bare error to the SWF, and named once as a warning", () => {
  const thrown: [string, number][] = [];
  const warned: string[] = [];
  const s = {
    warn: (line: string) => warned.push(line),
    rt: {
      error: (kind: string, id: number) => {
        thrown.push([kind, id]);
        return new Error(`${kind} #${id}`);
      },
    },
  } as unknown as Scripting;
  const natives = {
    "flash.display3D::Context3D#configureBackBuffer": () => () => {
      throw new Context3DError("unsupported", "Context3D does not support best resolution yet");
    },
  } as unknown as avm2.Natives;
  translateErrors(natives, s);
  const call = natives["flash.display3D::Context3D#configureBackBuffer"](
    {} as avm2.Runtime,
  ) as () => void;

  for (let i = 0; i < 3; i++) {
    assert.throws(() => call.call(null), /Error #3708/);
  }

  assert.deepEqual(thrown, [
    ["Error", 3708],
    ["Error", 3708],
    ["Error", 3708],
  ]);
  assert.deepEqual(warned, [
    "swf2es: flash.display3D::Context3D#configureBackBuffer: Context3D does not support best resolution yet (Error #3708)",
  ]);
});

test("an error of another copy of the backend's package is Flash's error too, by its brand", () => {
  // As the backend's own copy brands its errors (packages/context3d/src/errors.ts): a page's
  // bundle has classes of its own, which instanceof against the player's would not know.
  class ForeignContext3DError extends Error {
    readonly reason = "limit";
  }
  Object.defineProperty(ForeignContext3DError.prototype, Symbol.for("swf2es.context3d.error"), {
    value: "context3d",
  });
  assert.equal(isContext3DError(new ForeignContext3DError("too many")), true);
  assert.equal(context3DErrorKind(new Context3DError("limit", "too many")), "context3d");
  assert.equal(context3DErrorKind(new Error("plain")), null);

  const thrown: [string, number][] = [];
  const s = {
    warn: () => {},
    rt: {
      error: (kind: string, id: number) => {
        thrown.push([kind, id]);
        return new Error(`${kind} #${id}`);
      },
    },
  } as unknown as Scripting;
  const natives = {
    "flash.display3D::Context3D#createVertexBuffer": () => () => {
      throw new ForeignContext3DError("Too many vertex buffers");
    },
  } as unknown as avm2.Natives;
  translateErrors(natives, s);
  const call = natives["flash.display3D::Context3D#createVertexBuffer"](
    {} as avm2.Runtime,
  ) as () => void;
  assert.throws(() => call.call(null), /Error #3691/);

  assert.deepEqual(thrown, [["Error", 3691]]);
});

test("a backend error of a reason this player does not know stays the backend's own", () => {
  // As a newer copy of the backend's package might throw, branded but not in ERROR_IDS.
  const unknown = Object.assign(new Context3DError("limit", "from the future"), {
    reason: "fromTheFuture",
  });
  const s = { rt: { error: () => new Error("translated") } } as unknown as Scripting;
  const natives = {
    "flash.display3D::Context3D#present": () => () => {
      throw unknown;
    },
  } as unknown as avm2.Natives;
  translateErrors(natives, s);
  const call = natives["flash.display3D::Context3D#present"]({} as avm2.Runtime) as () => void;
  assert.throws(
    () => call.call(null),
    (error) => error === unknown,
  );
});

test("an error's message names what the backend's names", () => {
  const told: unknown[][] = [];
  const s = {
    warn: () => {},
    rt: {
      swfVersion: 30,
      error: (...args: unknown[]) => {
        told.push(args);
        return new Error("translated");
      },
    },
  } as unknown as Scripting;
  const errors = [
    new Context3DError("agalMask", "no mask", ["fragment", "destination operand", 3]),
    new VertexOffsetError("past its stride", 2),
    new TextureBindingError("conflicting", 1, 4),
    new TextureBindingError("format", 5),
  ];
  for (const error of errors) {
    const natives = {
      "flash.display3D::Program3D#upload": () => () => {
        throw error;
      },
    } as unknown as avm2.Natives;
    translateErrors(natives, s);
    const call = natives["flash.display3D::Program3D#upload"]({} as avm2.Runtime) as () => void;
    assert.throws(() => call.call(null), /translated/);
  }

  assert.deepEqual(told, [
    ["Error", 3653, "fragment", "destination operand", 3],
    ["RangeError", 3610, 2],
    ["Error", 3695, 1, 4],
    ["Error", 3763, 5, -1],
  ]);
});

test("a draw refused without error checking is a warning alone", () => {
  const warned: string[] = [];
  const s = {
    warn: (line: string) => warned.push(line),
    rt: { swfVersion: 30, error: () => new Error("translated") },
  } as unknown as Scripting;
  const refuse = () => () => {
    throw new Context3DError("program", "Context3D draw needs an uploaded program");
  };
  const natives = {
    "flash.display3D::Context3D#drawTriangles": refuse,
    "flash.display3D::Context3D#setProgram": refuse,
  } as unknown as avm2.Natives;
  translateErrors(natives, s);
  const rt = {} as avm2.Runtime;
  const draw = natives["flash.display3D::Context3D#drawTriangles"](rt) as () => void;
  const set = natives["flash.display3D::Context3D#setProgram"](rt) as () => void;

  draw.call({ $checking: false });
  draw.call({});
  assert.throws(() => draw.call({ $checking: true }), /translated/);
  assert.throws(() => set.call({}), /translated/);
  assert.equal(warned.length, 2);
  assert.match(
    warned[0],
    /drawTriangles: Context3D draw needs an uploaded program \(Error #3600\)/,
  );
});
