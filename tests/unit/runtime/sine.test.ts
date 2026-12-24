// AS3's Math.sin and Math.cos (natives/sine.ts) against the exact values,
// worked out in whole numbers of 2^-400, and which engines are given them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { numberNatives } from "../../../packages/runtime/dist/avm2/natives/number.js";
import { sineNatives } from "../../../packages/runtime/dist/avm2/natives/sine.js";

const BITS = 400n;
const ONE = 1n << BITS;

/** The arc whose tangent is 1 / n. */
function arcOf(n: bigint): bigint {
  let term = ONE / n;
  let sum = term;
  for (let i = 3n; term; i += 2n) {
    term = -term / (n * n);
    sum += term / i;
  }

  return sum;
}

const PI = 4n * (4n * arcOf(5n) - arcOf(239n));

function exactly(x: number): bigint {
  let whole = Math.abs(x);
  let places = 0n;
  while (!Number.isInteger(whole)) {
    whole *= 2;
    places++;
  }

  return (BigInt(Math.sign(x) * whole) << BITS) >> places;
}

function exactSine(angle: bigint): bigint {
  let x = angle % (2n * PI);
  if (x > PI) {
    x -= 2n * PI;
  } else if (x < -PI) {
    x += 2n * PI;
  }

  let term = x;
  let sum = x;
  for (let i = 1n; term; i += 2n) {
    term = (((-term * x) >> BITS) * x) >> BITS;
    term /= (i + 1n) * (i + 2n);
    sum += term;
  }

  return sum;
}

/** How far `got` is from the exact value, in units in the last place of a double its size. */
function off(got: number, exact: bigint): number {
  const place = 2 ** (Math.floor(Math.log2(Math.abs(got))) - 52);
  return Math.abs(Number(((exactly(got) - exact) << 64n) / exactly(place))) / 2 ** 64;
}

const nearest = (exact: bigint) => Number(exact) / 2 ** Number(BITS);

/** An engine of the slow kind, whatever node's own is: every result the nearest double. */
const slow = {
  sin: (x: number) => nearest(exactSine(exactly(x))),
  cos: (x: number) => nearest(exactSine(exactly(x) + PI / 2n)),
};
const rt = { toNumber: Number } as never;
const own = sineNatives(slow);
const sin = own["Math.sin"](rt) as (x: unknown) => number;
const cos = own["Math.cos"](rt) as (x: unknown) => number;

let seed = 1;
const random = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
  return seed / 4294967296;
};

test("a sine and a cosine are within 0.52 of a unit in the last place, near always the nearest", () => {
  const angles: (() => number)[] = [
    () => random() * 2 - 1,
    () => (random() - 0.5) * 20,
    () => (random() - 0.5) * 99999,
    () => (random() - 0.5) * 2 ** -Math.floor(random() * 60),
    // Degrees, and the angles nearest a step and half a step, where a sum cancels.
    () => (Math.round((random() - 0.5) * 7200) * Math.PI) / 180,
    () => (Math.round((random() - 0.5) * 20000) * Math.PI) / 128,
    () => (Math.round((random() - 0.5) * 60000) * Math.PI) / 2,
  ];
  let results = 0;
  let missed = 0;
  for (const angle of angles) {
    for (let i = 0; i < 3000; i++) {
      const x = angle();
      if (x === 0) {
        continue;
      }

      const at = exactly(x);
      for (const [name, got, exact] of [
        ["sin", sin(x), exactSine(at)],
        ["cos", cos(x), exactSine(at + PI / 2n)],
      ] as const) {
        const error = off(got, exact);
        assert.ok(error < 0.52, `${name}(${x}) is ${got}, ${error} units off`);
        results++;
        missed += error > 0.5 ? 1 : 0;
      }
    }
  }

  assert.ok(missed < results / 300, `${missed} of ${results} are not the nearest double`);
});

test("a sine is odd and a cosine even, past the range they are worked out in too", () => {
  for (let i = 0; i < 2000; i++) {
    const x = random() * 10 ** (random() * 6);
    assert.equal(sin(-x), -sin(x));
    assert.equal(cos(-x), cos(x));
  }
});

test("angles without a sine of their own, and those left to the engine", () => {
  assert.ok(Object.is(sin(0), 0));
  assert.ok(Object.is(sin(-0), -0));
  assert.equal(cos(0), 1);
  assert.equal(cos(-0), 1);
  assert.equal(sin(5e-324), 5e-324);
  assert.equal(cos(5e-324), 1);
  assert.equal(sin(Math.PI), 1.2246467991473532e-16);
  assert.equal(cos(Math.PI / 2), 6.123233995736766e-17);
  assert.equal(sin(Math.PI / 2), 1);
  assert.equal(cos(Math.PI), -1);
  for (const x of [NaN, Infinity, -Infinity]) {
    assert.ok(Number.isNaN(sin(x)));
    assert.ok(Number.isNaN(cos(x)));
  }
  for (const x of [50000, -50000, 1e9, -1e300]) {
    assert.equal(sin(x), Math.sin(x));
    assert.equal(cos(x), Math.cos(x));
  }
});

test("an engine that always gives the nearest double has them in Math and Number", () => {
  assert.deepEqual(Object.keys(own).sort(), ["Math.cos", "Math.sin", "Number.cos", "Number.sin"]);
  assert.equal(own["Number.sin"](rt)("2"), sin(2));
  assert.equal(own["Number.cos"](rt)("2"), cos(2));
});

test("an engine a last digit off at any one of the angles asked keeps its own", () => {
  const asked: ["cos" | "sin", number][] = [];
  const noted = (name: "cos" | "sin") => (x: number) => {
    asked.push([name, x]);
    return slow[name](x);
  };
  sineNatives({ sin: noted("sin"), cos: noted("cos") });
  assert.equal(asked.length, 16);
  for (const [name, angle] of asked) {
    const off = (x: number) => slow[name](x) * (x === angle ? 1 + 2 ** -52 : 1);
    assert.deepEqual(sineNatives({ ...slow, [name]: off }), {});
  }
});

test("node's own are taken unless they always give the nearest double", () => {
  const angles = Array.from({ length: 3000 }, () => (random() - 0.5) * 200);
  const always = angles.every((x) => Math.sin(x) === slow.sin(x) && Math.cos(x) === slow.cos(x));
  assert.deepEqual(Object.keys(sineNatives(Math)), always ? Object.keys(own) : []);

  const taken = always ? { sin, cos } : Math;
  for (const owner of ["Math", "Number"]) {
    for (const x of [...angles, "2", 1e9, NaN]) {
      assert.ok(Object.is(numberNatives[`${owner}.sin`](rt)(x), taken.sin(Number(x))));
      assert.ok(Object.is(numberNatives[`${owner}.cos`](rt)(x), taken.cos(Number(x))));
    }
  }
});
