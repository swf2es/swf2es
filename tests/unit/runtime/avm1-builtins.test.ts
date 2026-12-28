// AVM1's Number, Math, the global functions and AS2's class actions in node,
// each expectation what adl traces for the same code (the avm1-number,
// -math, -globals and -classes player cases trace them in Flash), where
// Ruffle's are not.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  escapeAvm1,
  parseIntAvm1,
  unescapeAvm1,
} from "../../../packages/runtime/dist/avm1/globals/global.js";
import { toRadix } from "../../../packages/runtime/dist/avm1/globals/number.js";
import {
  type Avm1Function,
  type Avm1Object,
  type Host,
  Runtime,
  TimedOut,
  type Value,
} from "../../../packages/runtime/dist/avm1/index.js";

const rt = new Runtime();
const lines: string[] = [];
const host: Host = { trace: (text) => lines.push(text), play() {}, stop() {}, halt() {} };
rt.shared.current = rt.activation([], [], {}, rt.newObject(), host);

function frame(version: number) {
  const cx = rt.activation([], [], {}, rt.newObject(), host);
  return { V: rt.version(version), cx };
}

/** `self.name(...args)`, as CallMethod calls it. */
function call(self: Value, name: string, args: Value[], version = 7): Value {
  const { V, cx } = frame(version);
  cx.st.push(...[...args].reverse(), args.length, self, name);
  V.callMethod(cx);
  return cx.st.pop();
}

test("toString's radixes write a number past an int as Flash's digits of -2^31", () => {
  assert.equal(toRadix(255, 16), "ff");
  assert.equal(toRadix(-3.75, 16), "-3");
  assert.equal(toRadix(1e20, 16), "-(0000000");
  assert.equal(toRadix(Number.NaN, 3), "-/.//./..././/0.0./0.");
  assert.equal(call(255, "toString", [37]), "255");
});

test("Math takes too few arguments as NaN up to SWF 6, and rounds a half up", () => {
  const math = rt.realm.Math;
  assert.ok(Number.isNaN(call(math, "min", [5], 6) as number));
  assert.equal(call(math, "min", [], 6), Number.POSITIVE_INFINITY);
  assert.equal(call(math, "round", [-2.5]), -2);
  assert.equal(call(math, "pow", [true], 7), 1);
});

test("escape and unescape go by bytes, unescape's read as a SWF 6's strings are", () => {
  assert.equal(escapeAvm1("a b+é", 6), "a%20b%2B%C3%A9");
  assert.equal(unescapeAvm1("a%20b+c%2Bd%e9%C3%A9%u00e9%zz", 6), "a b c+dꃩ00e9z");
  assert.equal(unescapeAvm1("%e9", 5), "é");
});

test("unescape drops the characters an escape cut short took, and %00 by the version", () => {
  // Flash Player 32's, alike from SWF 5 to 15 but where a third string gives them from SWF 9.
  const cases: [string, string, string?][] = [
    ["A%42%43", "ABC"],
    ["A%", "A"],
    ["A%4", "A"],
    ["A%4G1", "A1"],
    ["A%G41", "A41"],
    ["A%G%B", "A"],
    ["A%4%42", "A42"],
    ["A%%20B", "A20B"],
    ["A%0%30B", "A30B"],
    ["%%%41", "A"],
    ["%4%4", "4"],
    ["A%4+B", "AB"],
    ["A%+41", "A41"],
    ["%1-%2500", "%00"],
    ["%%00", "00"],
    ["A%0", "A"],
    ["A%00B", "A", "A%00B"],
    ["%00%41", "", "%00A"],
    ["A%000%42", "A", "A%000B"],
  ];
  for (const [text, early, late = early] of cases) {
    for (const version of [5, 6, 8]) {
      assert.equal(unescapeAvm1(text, version), early, `${text} in SWF ${version}`);
    }

    for (const version of [9, 15]) {
      assert.equal(unescapeAvm1(text, version), late, `${text} in SWF ${version}`);
    }
  }

  // Within a UTF-8 sequence: cut short with the string, or taken into it.
  assert.equal(unescapeAvm1("%C3%00B", 5), "Ã");
  assert.equal(unescapeAvm1("%C3%00B", 8), "");
  assert.equal(unescapeAvm1("%C3%00B", 9), "e00B");
});

test("escape and unescape give a SWF 5 undefined where they write nothing", () => {
  const global = (name: string, arg: string, version: number) => {
    const f = rt.realm.global.own(name, version)?.value as Avm1Function;
    return f.call(undefined, [arg], version);
  };
  for (const [name, arg] of [
    ["escape", ""],
    ["unescape", ""],
    ["unescape", "%"],
    ["unescape", "%4G"],
  ]) {
    assert.equal(global(name, arg, 5), undefined);
    assert.equal(global(name, arg, 6), "");
  }

  assert.equal(global("unescape", "%00", 5), "");
});

test("parseInt's prefixes, as Ruffle has them and adl agrees", () => {
  assert.equal(parseIntAvm1("0x  -10", undefined, false, 7), -16);
  assert.ok(Number.isNaN(parseIntAvm1("+0x10", undefined, false, 7)));
  assert.equal(parseIntAvm1("-0x10", 34, true, 7), 38182);
  assert.equal(parseIntAvm1("-010", undefined, false, 7), -8);
  assert.equal(parseIntAvm1("019", undefined, false, 7), 19);
});

test("Extends gives a prototype without its own constructor, and ImplementsOp counts once", () => {
  const { V, cx } = frame(7);
  const A = rt.realm.newFunction(cx, () => undefined, [], 0, 7);
  const B = rt.realm.newFunction(cx, () => undefined, [], 0, 7);
  V.extends(cx, A, B);
  const proto = B.own("prototype", 7)?.value as Avm1Object;
  assert.equal(proto.own("constructor", 7), undefined);
  assert.equal(proto.own("__constructor__", 7)?.value, A);

  const I1 = rt.realm.newFunction(cx, () => undefined, [], 0, 7);
  const I2 = rt.realm.newFunction(cx, () => undefined, [], 0, 7);
  cx.st.push(I1, 1, B);
  V.implementsOp(cx);
  cx.st.push(I2, 1, B);
  V.implementsOp(cx);
  const b = rt.realm.construct(B, [], 7);
  assert.equal(V.instanceOf(cx, I1, b), true);
  assert.equal(V.instanceOf(cx, I2, b), false);
  assert.equal(V.instanceOf(cx, A, b), true);
  assert.equal(V.castOp(cx, b, I2), null);

  lines.length = 0;
  V.extends(cx, 5, B);
  assert.deepEqual(lines, [
    "Parameters of primitive types are no longer coerced into the required type - Object.",
  ]);
});

test("AVM1 array natives charge the budget and time out on huge sparse arrays", () => {
  const timed = new Runtime();
  const cx = timed.activation([], [], {}, timed.newObject(), host);
  timed.shared.current = cx;
  timed.shared.clock = () => 100;
  timed.shared.deadline = 50;
  timed.shared.budget = 5;
  const sparse = timed.realm.newArray([], 7);
  sparse.add("length", 1_000_000, 0);
  const V = timed.version(7);
  cx.st.push(",", 1, sparse, "join");
  assert.throws(() => V.callMethod(cx), TimedOut);
});
