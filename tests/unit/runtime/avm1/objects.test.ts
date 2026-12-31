// Where an AVM1 array keeps its elements: apart by index, holes among
// them, or in its Map where most are missing. Neither may be told apart by
// what a script reads or for..in lists.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Avm1Object,
  dropped,
  type Host,
  keys,
  letGo,
  Runtime,
  trackHolders,
  type Value,
} from "../../../../packages/runtime/dist/avm1/index.js";

const rt = new Runtime();
const host: Host = { trace() {}, play() {}, stop() {}, halt() {} };
rt.shared.current = rt.activation([], [], {}, rt.newObject(), host);
const V = rt.version(8);
const cx = rt.activation([], [], {}, rt.newObject(), host);

const array = (): Avm1Object => rt.realm.newArray([], 8);
const set = (a: Avm1Object, i: number | string, value: Value) => V.setMember(cx, value, i, a);
const read = (a: Avm1Object, i: number | string): Value => V.getMember(cx, i, a);

/** `a.name(...args)`, as CallMethod calls it. */
function call(a: Avm1Object, name: string, ...args: Value[]): Value {
  cx.st.push(...args.reverse(), args.length, a, name);
  V.callMethod(cx);
  return cx.st.pop();
}

/** An array that keeps its elements in its Map whatever happens, as the reference. */
function mapped(): Avm1Object {
  const a = array();
  a.sparse();
  a.holes = Number.POSITIVE_INFINITY;
  return a;
}

/** What a script can tell of an array: its names in order, their values, its length. */
const seen = (a: Avm1Object) =>
  JSON.stringify([keys(a, 8).map((k) => [k, String(read(a, k))]), read(a, "length")]);

test("objects without properties share one map, which none of them writes to", () => {
  const [a, b] = [new Avm1Object(), new Avm1Object()];
  assert.equal(a.props, b.props);

  set(a, "x", 1);
  assert.equal(read(a, "x"), 1);
  assert.equal(b.props.size, 0);
  assert.equal(new Avm1Object().props, b.props);

  V.deleteMember(cx, "x", b);
  assert.equal(read(a, "x"), 1);
});

test("an array filled from its end, from index 1 or after a deletion keeps its elements by index", () => {
  for (const n of [5, 150, 4096]) {
    const down = array();
    set(down, "length", n);
    for (let i = n - 1; i >= 0; i--) {
      set(down, i, i);
    }

    const gap = array();
    set(gap, 1, 1);
    for (let i = 0; i < n; i++) {
      set(gap, i, i);
    }

    const again = array();
    for (let i = 0; i < n; i++) {
      set(again, i, i);
    }

    V.deleteMember(cx, 2, again);
    assert.equal(read(again, 2), undefined);
    assert.equal(keys(again, 8).includes("2"), false);
    set(again, 2, 2);

    for (const [name, a] of Object.entries({ down, gap, again })) {
      assert.equal(a.elems?.length, n, `${name} of ${n}`);
      assert.equal(a.holes, 0, `${name} of ${n}`);
      assert.equal(read(a, n - 1), n - 1);
    }

    // for..in lists the last added first.
    assert.deepEqual(keys(down, 8).slice(0, 3), ["0", "1", "2"]);
    assert.equal(keys(gap, 8).at(-1), "1");
    assert.equal(keys(again, 8)[0], "2");
  }
});

test("an array of far apart indices takes no room for what is missing", () => {
  const ids = array();
  for (let i = 1; i <= 200; i++) {
    set(ids, i * 1000, i);
  }

  assert.equal(ids.elems, null);
  assert.equal(read(ids, 5000), 5);
  assert.equal(read(ids, "length"), 200_001);

  // A queue whose first elements are deleted one after the other.
  const queue = array();
  for (let i = 0; i < 5000; i++) {
    set(queue, i, i);
    V.deleteMember(cx, i - 10, queue);
  }

  assert.equal(queue.elems, null);
  assert.equal(keys(queue, 8).length, 10);
});

test("an element that stays past a shortened length grows it once set again", () => {
  // Flash Player 32: "0=1 length 0", then "0=9 length 1".
  const a = array();
  call(a, "push", 1, 2, 3);
  (a.exact("0") as { flags: number }).flags = 2;
  set(a, "length", 0);
  assert.equal(seen(a), '[[["0","1"]],0]');
  set(a, 0, 9);
  assert.equal(seen(a), '[[["0","9"]],1]');
});

test("where an array keeps its elements changes nothing a script sees", () => {
  let seed = 1;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 8) % n;
  };

  let byIndex = 0;
  let withHoles = 0;
  for (let round = 0; round < 400; round++) {
    const a = array();
    const b = mapped();
    const reach = [4, 20, 200, 2000][round & 3];
    for (let step = 0; step < 60; step++) {
      const op = random(20);
      const i = random(reach);
      const value = random(1000);
      const both = (f: (x: Avm1Object) => unknown) => {
        const [x, y] = [f(a), f(b)];
        // Values only: a method that gives an array gives each its own.
        assert.equal(String(x), String(y));
      };

      switch (op) {
        case 0:
          both((x) => call(x, "push", value, value + 1));
          break;
        case 1:
          both((x) => call(x, "pop"));
          break;
        case 2:
          both((x) => call(x, "shift"));
          break;
        case 3:
          both((x) => call(x, "unshift", value));
          break;
        case 4:
          both((x) => call(x, "splice", i, value % 2, value) && 0);
          break;
        case 5:
          both((x) => call(x, "reverse") && 0);
          break;
        case 6:
          both((x) => call(x, "sort", 16) && 0);
          break;
        case 7:
          both((x) => set(x, "length", i));
          break;
        case 8:
          both((x) => set(x, `n${i % 5}`, value));
          break;
        case 9:
          // DONT_ENUM, DONT_DELETE or READ_ONLY on one of them.
          both((x) => {
            const p = x.exact(String(i));
            if (p !== undefined && value % 8 === 0) {
              p.flags = 1 << (value % 3);
            }
          });
          break;
        case 10:
        case 11:
        case 12:
          both((x) => V.deleteMember(cx, i, x));
          break;
        case 13:
          // Many in a row from the top.
          both((x) => {
            for (let k = i; k >= 0; k--) {
              set(x, k, k);
            }
          });
          break;
        default:
          both((x) => set(x, i, value));
          break;
      }

      assert.equal(seen(a), seen(b), `round ${round}, step ${step}, op ${op}`);
      assert.equal(b.elems, null);
      if (a.elems !== null) {
        byIndex++;
        withHoles += a.holes > 0 ? 1 : 0;
        assert.equal(a.holes, a.elems.filter((p) => p === undefined).length);
        assert.notEqual(a.elems.length > 0 ? a.elems.at(-1) : null, undefined);
      }
    }
  }

  // Each way was taken often.
  assert.ok(
    withHoles > 1000 && byIndex > withHoles,
    `${byIndex} by index, ${withHoles} with holes`,
  );
  assert.ok(byIndex < 400 * 60);
});

test("a tracked object knows when no property has it, one of an object that is gone counted out", () => {
  const [clip, other, more] = [new Avm1Object(), new Avm1Object(), new Avm1Object()];
  const [tracked, second] = [new Avm1Object(), new Avm1Object()];
  const all = () => true;
  trackHolders(tracked, rt.shared);
  trackHolders(second, rt.shared);
  assert.equal(dropped(tracked), false, "never stored");

  set(clip, "o", tracked);
  set(other, "p", tracked);
  set(other, "p", null);
  assert.equal(dropped(tracked), false);
  assert.equal(letGo(other, all), false, "it has it not");
  assert.equal(dropped(tracked), false);
  set(clip, "s", second);
  assert.equal(
    letGo(clip, (o) => o === tracked),
    true,
  );
  assert.deepEqual([dropped(tracked), dropped(second)], [true, false], "one of two");

  // Stored again, in the same property too.
  set(clip, "o", tracked);
  assert.equal(dropped(tracked), false);
  set(more, "o", tracked);
  letGo(clip, all);
  assert.deepEqual([dropped(tracked), dropped(second)], [false, true]);
  letGo(more, all);
  assert.equal(dropped(tracked), true);

  // An array's elements hold it as properties do, however they are set.
  const list = array();
  call(list, "push", tracked);
  assert.equal(dropped(tracked), false);
  call(list, "pop");
  assert.equal(dropped(tracked), true);
  rt.realm.newArray([1, tracked], 8);
  assert.equal(dropped(tracked), false);
});

test("a tracked object that very many hold counts as held for good, and remembers none of them", () => {
  const [few, many] = [new Avm1Object(), new Avm1Object()];
  const noted = (o: Avm1Object, holders: number) => {
    trackHolders(o, rt.shared);
    const held = Array.from({ length: holders }, () => new Avm1Object());
    let most = 0;
    for (const holder of held) {
      set(holder, "o", o);
      most = Math.max(most, (o.holders as unknown as { list: unknown[] }).list.length);
    }

    for (const holder of held) {
      set(holder, "o", null);
    }

    return most;
  };
  assert.equal(noted(few, 60), 60);
  assert.equal(dropped(few), true);
  assert.equal(noted(many, 5000), 64);
  assert.equal(dropped(many), false);
});
