// The ramps' builder (webgl/ramps.ts) against a recording GL: what it makes as the context comes
// and goes, and which records it uploads; the sRGB table it builds them through, pinned.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { ShaderError } from "../../../../packages/context3d/dist/device/programs.js";
import { RAMP_BYTES, TO_LINEAR, TO_SRGB } from "../../../../packages/render/dist/ramps.js";
import { RampBuilder } from "../../../../packages/render/dist/webgl/ramps.js";

type Gl = ConstructorParameters<typeof RampBuilder>[0];
type State = ConstructorParameters<typeof RampBuilder>[1];
type Gpu = Parameters<RampBuilder["build"]>[0];
type Sampler = Parameters<RampBuilder["build"]>[1];

interface Call {
  name: string;
  args: unknown[];
}

/**
 * A GL that records every call by name and answers a status as true; on a lost context
 * (`lost`) it makes no objects, as WebGL makes none then.
 */
function recordingGl(lost = false): { gl: Gl; calls: Call[] } {
  const calls: Call[] = [];
  const gl = new Proxy(
    {},
    {
      get(_, name) {
        if (typeof name !== "string") {
          return undefined;
        }

        if (/^[A-Z0-9_]+$/.test(name)) {
          return name;
        }

        return (...args: unknown[]) => {
          calls.push({ name, args });
          if (name.startsWith("create")) {
            return lost ? null : {};
          }

          if (name === "isContextLost") {
            return lost;
          }

          return name.startsWith("get") && name.endsWith("Parameter") ? true : null;
        };
      },
    },
  ) as Gl;

  return { gl, calls };
}

/** A GlState that takes every call and does nothing. */
const quietState = new Proxy({}, { get: () => () => {} }) as State;

const sampler = {} as Sampler;

const named = (calls: Call[], name: string) => calls.filter((c) => c.name === name);

test("the ramps' builder set up and destroyed on a lost context compiles nothing and throws nothing", () => {
  const { gl, calls } = recordingGl(true);
  const ramps = new RampBuilder(gl, quietState);
  ramps.setUp();
  ramps.destroy();
  assert.equal(named(calls, "createShader").length, 0);
  assert.equal(named(calls, "createProgram").length, 0);

  // Linking is what throws there, the last of the backend's setUp.
  assert.throws(
    () => ramps.link(),
    (e) => e instanceof ShaderError && e.stage === "allocate" && e.lost,
  );
  ramps.destroy();
});

test("the ramps' builder deletes the program it linked, its shaders gone at the link, and makes none again", () => {
  const { gl, calls } = recordingGl();
  const ramps = new RampBuilder(gl, quietState);
  ramps.setUp();
  ramps.link();
  assert.equal(named(calls, "createShader").length, 2);
  assert.equal(named(calls, "deleteShader").length, 2);

  ramps.destroy();
  assert.equal(named(calls, "createShader").length, 2);
  assert.equal(named(calls, "createProgram").length, 1);
  assert.equal(named(calls, "deleteProgram").length, 1);
  assert.notEqual(named(calls, "deleteProgram")[0]?.args[0], null);
});

test("records are uploaded whole as their texture is made, then from the first line built to the last", () => {
  const { gl, calls } = recordingGl();
  const ramps = new RampBuilder(gl, quietState);
  ramps.setUp();
  ramps.link();
  const rampRecords = new Uint8Array(32 * RAMP_BYTES);
  let done = 0;
  const gpu = (builds: number[], lineRoom = 32) =>
    ({
      lines: {},
      builds,
      lineRoom,
      rampRecords,
      builtAll() {
        done++;
      },
    }) as unknown as Gpu;
  const records = () =>
    calls.filter(
      (c) =>
        (c.name === "texImage2D" || c.name === "texSubImage2D") && c.args.includes(rampRecords),
    );
  const runs = () => named(calls, "texSubImage2D").filter((c) => c.args[6] === "RG_INTEGER");

  ramps.build(gpu([9, 3, 4]), sampler);
  assert.deepEqual(
    records().map((c) => [c.name, c.args[2], c.args[4]]),
    [["texImage2D", "RGBA8UI", 32]],
  );
  // Two runs, [3, 5) and [9, 10), in one instanced draw.
  const list = runs()[0]?.args[8] as Int32Array;
  assert.deepEqual([...list.subarray(0, 4)], [3, 5, 9, 10]);
  assert.equal(named(calls, "drawArraysInstanced")[0]?.args[3], 2);

  calls.length = 0;
  ramps.build(gpu([7, 5]), sampler);
  const sub = records();
  assert.equal(sub.length, 1);
  // Lines 5 to 7, three rows, from line 5's record.
  assert.deepEqual(
    [sub[0]?.name, sub[0]?.args[3], sub[0]?.args[5], sub[0]?.args[9]],
    ["texSubImage2D", 5, 3, 5 * RAMP_BYTES],
  );

  // The lines' texture grown: the records' made again at its rows.
  calls.length = 0;
  ramps.build(gpu([40], 64), sampler);
  assert.deepEqual(
    records().map((c) => [c.name, c.args[4]]),
    [["texImage2D", 64]],
  );
  assert.equal(done, 3);
});

test("the sRGB tables a linear ramp's entries go through are floored, as Flash's", () => {
  assert.equal(TO_SRGB[255], 254);
  assert.equal(TO_LINEAR[255], 255);
  assert.deepEqual(
    [0, 1, 10, 12, 64, 128, 188, 254].map((i) => [TO_LINEAR[i], TO_SRGB[i]]),
    [
      [0, 0],
      [0, 12],
      [0, 55],
      [0, 61],
      [13, 137],
      [55, 187],
      [128, 222],
      [252, 254],
    ],
  );
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  assert.equal(
    digest(TO_LINEAR),
    "c591cfaf42a42e1af8fe11928d07ef19a4230a2f68dd24765ff1e606cfe3f247",
  );
  assert.equal(digest(TO_SRGB), "97bb4c3713598b8292adb54ca80fb808cdd5786bd207ecef3785a90795a84946");
});
