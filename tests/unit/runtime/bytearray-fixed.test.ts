// ByteArray's reads and writes of a fixed size, which a compiled module does
// in place (the compiler's emit/objects/bytes.zig) where the runtime says
// the bytes are direct: the compiler's table names the natives the runtime
// watches for an override of, a class that overrides one is told apart, and
// the room for a write in place follows the buffer and who else has it,
// for the natives' own writes too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  Bytes,
  byteArrayCapacity,
  FIXED_SIZE,
  fixedSizeNatives,
} from "../../../packages/runtime/dist/avm2/natives/bytes.js";
import type { Runtime } from "../../../packages/runtime/dist/avm2/runtime.js";

const runtime = { defaultObjectEncoding: 3 } as unknown as Runtime;

test("the compiler's table is of the natives the runtime watches", () => {
  const zig = readFileSync(
    new URL("../../../packages/codegen/zig/src/avm2/emit/objects/bytes.zig", import.meta.url),
    "utf8",
  );
  const names = [...zig.matchAll(/\.name = "(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), [...FIXED_SIZE].sort());
});

test("bytes are direct unless their owner's class overrides a fixed-size native", () => {
  const native = () => {};
  const other = () => {};
  fixedSizeNatives([native]);
  // A class's prototype, its methods by dispatch id, and classes below it.
  const base = { $m3: native, $m4: other };
  const inheriting = Object.create(base);
  const overriding = Object.assign(Object.create(base), { $m3: () => {} });
  const overridingOther = Object.assign(Object.create(base), { $m4: () => {} });
  const direct = (proto: object) => new Bytes(runtime, Object.create(proto)).direct;
  assert.equal(direct(base), true);
  assert.equal(direct(inheriting), true);
  assert.equal(direct(overridingOther), true);
  assert.equal(direct(overriding), false);
  assert.equal(direct(Object.create(overriding)), false);
  // Asked again, as every ByteArray of the class asks.
  assert.equal(direct(overriding), false);
  assert.equal(direct(inheriting), true);
  // An accessor under a method's key, or a native under another key, is not read.
  const guarded = Object.create(base, {
    $m4: {
      get: () => {
        throw new Error("read");
      },
      enumerable: true,
    },
    $g3: { value: native, enumerable: true },
  });
  assert.equal(direct(guarded), true);
});

test("a native's write within the room raises the length without asking for more", () => {
  const plain = new Bytes(runtime, {});
  plain.setLength(4);
  const buffer = plain.buffer;
  plain.position = 4;
  assert.deepEqual([plain.shortWrite(4), plain.length, plain.position], [4, 8, 8]);
  // Past the length, the position stays where it was set.
  plain.position = 20;
  assert.deepEqual([plain.shortWrite(2), plain.length, plain.position], [20, 22, 22]);
  // Inside the length nothing grows.
  plain.position = 3;
  assert.deepEqual([plain.shortWrite(1), plain.length, plain.position], [3, 22, 4]);
  assert.equal(plain.buffer, buffer);
  // Past the room, the buffer is another.
  plain.position = buffer.length - 1;
  assert.deepEqual([plain.shortWrite(8), plain.length], [buffer.length - 1, buffer.length + 7]);
  assert.notEqual(plain.buffer, buffer);

  // What bounds the length is asked even inside the buffer.
  const asked: number[] = [];
  class Bounded extends Bytes {
    protected override bounded(): boolean {
      return true;
    }

    override setLength(length: number, fromSetter = false): void {
      asked.push(length);
      super.setLength(length, fromSetter);
    }
  }
  const bounded = new Bounded(runtime, {});
  bounded.setLength(4);
  bounded.position = 4;
  bounded.shortWrite(4);
  assert.deepEqual(asked, [4, 8]);
});

test("the room to write in place is the buffer's, while storing the length is all it takes", () => {
  // A runtime of its own, for its capacity count.
  const runtime = { defaultObjectEncoding: 3 } as unknown as Runtime;
  const native = () => {};
  fixedSizeNatives([native]);
  const base = { $m3: native };
  const overriding = Object.assign(Object.create(base), { $m3: () => {} });
  const plain = new Bytes(runtime, Object.create(base));
  assert.equal(plain.room, 0);
  plain.setLength(10);
  assert.ok(plain.buffer.length >= 10);
  assert.equal(plain.room, plain.buffer.length);
  // Grown, cleared and given bytes it did not make: the buffer it has now.
  plain.setLength(100000);
  assert.equal(plain.room, plain.buffer.length);
  plain.clear();
  assert.equal(plain.room, 0);
  plain.wrap(new Uint8Array(8));
  assert.deepEqual([plain.room, plain.length], [8, 8]);
  // Part of a larger memory: its view starts where it does.
  const part = new Uint8Array(new ArrayBuffer(32), 4, 8);
  part[0] = 7;
  plain.wrap(part);
  assert.deepEqual([plain.room, plain.length, plain.view.getUint8(0)], [8, 8, 7]);
  assert.equal(byteArrayCapacity(runtime), 8);

  // The domain memory is told its length, so every write asks; then no longer.
  plain.subscribe(true);
  assert.equal(plain.room, 0);
  plain.subscribe(false);
  assert.equal(plain.room, 8);

  // A class that overrides a native has its own writes called, which the
  // module tells by `direct`: the natives it calls from them have the room.
  const called = new Bytes(runtime, Object.create(overriding));
  called.setLength(10);
  assert.deepEqual([called.direct, called.room], [false, called.buffer.length]);

  // Something else than the buffer bounds it.
  class Bounded extends Bytes {
    protected override bounded(): boolean {
      return true;
    }
  }
  const bounded = new Bounded(runtime, Object.create(base));
  bounded.setLength(10);
  assert.deepEqual([bounded.direct, bounded.room], [true, 0]);

  // Shared with a worker, its length is the memory's word.
  plain.adopt({ id: 1, meta: new SharedArrayBuffer(8), data: new SharedArrayBuffer(16) });
  assert.equal(plain.room, 0);
  plain.setLength(12);
  assert.deepEqual([plain.room, plain.length], [0, 12]);
});
