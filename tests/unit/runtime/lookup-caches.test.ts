// The runtime's lookup caches against what a full lookup finds, as the
// bindings and properties a lookup found change after it was cached.
import assert from "node:assert/strict";
import { test } from "node:test";
import { avm2 } from "@swf2es/runtime";
import { CONSTANT_Qname } from "../../../packages/runtime/dist/avm2/names.js";
import {
  IC_Call,
  IC_Const,
  IC_Dynamic,
  IC_Get,
  IC_GetSet,
  IC_Method,
  IC_Native,
  IC_None,
  IC_Set,
  IC_Slot,
  IC_Var,
  invalidate,
  NO_ENTRY,
} from "../../../packages/runtime/dist/avm2/property-cache.js";
import type { Runtime } from "../../../packages/runtime/dist/avm2/runtime.js";
import {
  BIND_Const,
  BIND_Get,
  BIND_GetSet,
  BIND_Method,
  BIND_Var,
  Traits,
} from "../../../packages/runtime/dist/avm2/traits.js";

const name = (rt: Runtime, local: string) =>
  rt.name([avm2.publicNs], [255], CONSTANT_Qname, [0], local);

/** Sealed traits with a public slot for each of `names`, holding `value`, from slot `first`. */
function slots(base: Traits | null, names: string[], value: unknown, first = 0): Traits {
  const traits = new Traits(`T${names.join("")}`, base);
  traits.describe({
    slots: first + names.length,
    defaults: names.map((_, i) => [first + i, value, null]),
    bindings: names.map((n, i) => [avm2.publicNs, 0, n, ((first + i) << 3) | BIND_Var]),
    methods: [],
  });
  return traits;
}

/** The error `f` throws, as the runtime words it without builtins: "ReferenceError: Error #1069". */
const thrown = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return String((e as Error).message);
  }

  return "no error";
};

test("a name looked up on more traits than its cache keeps finds each one's own", () => {
  const rt = avm2.createRuntime();
  const x = name(rt, "x");
  // Described first: describing traits empties every cache.
  const base = slots(rt.objectTraits, ["x"], 1);
  const late = slots(rt.objectTraits, ["a", "x"], 2);
  const without = slots(rt.objectTraits, ["y"], 3);
  const many = [base, ...Array.from({ length: 30 }, () => new Traits("Sub", base))];
  for (const t of many) {
    assert.equal(rt.getProperty(t.instance(), x), 1);
  }

  // Past every entry the name keeps: x in another slot, on another class.
  const o = late.instance();
  for (let i = 0; i < 3; i++) {
    assert.equal(rt.getProperty(o, x), 2);
  }

  rt.setProperty(o, x, 7);
  assert.equal(rt.getProperty(o, x), 7);
  assert.equal(rt.getProperty(many[30].instance(), x), 1);
  assert.equal(late.manyTraitsEntries?.has(x), true);
  for (let i = 0; i < 2; i++) {
    assert.equal(
      thrown(() => rt.getProperty(without.instance(), x)),
      "ReferenceError: Error #1069",
    );
  }

  const other = slots(rt.objectTraits, ["x"], 4);
  assert.equal(late.manyTraitsEntries, null);
  assert.equal(rt.getProperty(other.instance(), x), 4);
  assert.equal(rt.getProperty(o, x), 7);
});

test("a sealed object's name its prototype has is found until the prototype loses it", () => {
  const rt = avm2.createRuntime();
  const kind = name(rt, "kind");
  const proto = rt.objectTraits.instance();
  const sealed = slots(rt.objectTraits, ["m"], 1);
  sealed.proto.$p = proto;
  const o = sealed.instance();
  rt.setProperty(proto, kind, "first");
  for (let i = 0; i < 3; i++) {
    assert.equal(rt.getProperty(o, kind), "first");
  }

  rt.setProperty(proto, kind, "second");
  assert.equal(rt.getProperty(o, kind), "second");
  assert.equal(
    thrown(() => rt.setProperty(o, kind, "own")),
    "ReferenceError: Error #1056",
  );
  rt.deleteProperty(proto, kind);
  assert.equal(
    thrown(() => rt.getProperty(o, kind)),
    "ReferenceError: Error #1069",
  );
});

test("a captured chain's scope for a name follows its bindings, and a with scope's properties", () => {
  const rt = avm2.createRuntime();
  const a = name(rt, "a");
  const outer = slots(rt.objectTraits, ["b"], 0).instance();
  const binds = slots(rt.objectTraits, ["a"], 0).instance();
  const innerTraits = slots(rt.objectTraits, ["c"], 0);
  const inner = innerTraits.instance();
  const chain = rt.scope(rt.empty, [outer, binds, inner], 0);
  for (let i = 0; i < 3; i++) {
    assert.equal(rt.findProperty(a, chain, [], 0), binds);
  }

  // The innermost scope's traits come to bind it too.
  innerTraits.describe({
    slots: 2,
    defaults: [[1, 0, null]],
    bindings: [[avm2.publicNs, 0, "a", (1 << 3) | BIND_Var]],
    methods: [],
  });
  assert.equal(rt.findProperty(a, chain, [], 0), inner);

  // A with scope has it once it has the property.
  const withObject = rt.objectTraits.instance();
  const withChain = rt.scope(rt.empty, [outer, binds, withObject], 0b100);
  assert.equal(rt.findProperty(a, withChain, [], 0), binds);
  rt.setProperty(withObject, a, 1);
  assert.equal(rt.findProperty(a, withChain, [], 0), withObject);
});

test("an entry's kind is on the side compiled code compares it for", () => {
  // The numbers emit/objects/properties.zig writes: a get reads a field in
  // place below 4, a set writes one at 1, a call calls a method past 8.
  const inPlace = [IC_Var, IC_Slot, IC_Const];
  const methods = [IC_Method, IC_Native, IC_Call];
  const rest = [IC_Get, IC_GetSet, IC_Set, IC_Dynamic, IC_None];
  assert.equal(IC_Var, 1);
  assert.ok(inPlace.every((kind) => kind < 4));
  assert.ok(methods.every((kind) => kind > 8));
  assert.ok(rest.every((kind) => kind >= 4 && kind <= 8));
  // getBy calls a getter for every kind before IC_Set it is given.
  assert.ok(IC_Get < IC_Set && IC_GetSet < IC_Set && IC_Dynamic > IC_Set && IC_None > IC_Set);
  assert.equal(NO_ENTRY.kind, IC_None);
});

/** Traits with x and y of slots, accessors g and gs, a method m and a native n of one argument. */
function members(rt: Runtime): Traits {
  const traits = new Traits("Members", rt.objectTraits);
  const native = Object.assign((v: unknown) => `native ${v}`, { $min: 1, $max: 1 });
  const bind = (
    n: string,
    id: number,
    kind: number,
  ): [typeof avm2.publicNs, number, string, number] => [avm2.publicNs, 0, n, (id << 3) | kind];
  traits.describe({
    slots: 2,
    defaults: [
      [0, "x", null],
      [1, "y", null],
    ],
    bindings: [
      bind("x", 0, BIND_Var),
      bind("y", 1, BIND_Const),
      bind("g", 0, BIND_Get),
      bind("gs", 0, BIND_GetSet),
      bind("m", 2, BIND_Method),
      bind("n", 3, BIND_Method),
    ],
    methods: [],
  });
  const proto = traits.proto as Record<string, unknown>;
  let kept: unknown = "kept";
  proto[avm2.methodKey(0)] = () => kept;
  proto[avm2.methodKey(1)] = (v: unknown) => {
    kept = v;
  };
  proto[avm2.methodKey(2)] = function (this: unknown, ...args: unknown[]) {
    return [this, ...args];
  };
  proto[avm2.methodKey(3)] = native;
  return traits;
}

test("what compiled code does with a name's entry is what the runtime's own get, set and call do", () => {
  const rt = avm2.createRuntime();
  const traits = members(rt);
  const o = traits.instance();
  const entry = (local: string) => {
    const mn = names.get(local) ?? name(rt, local);
    names.set(local, mn);
    return { mn, e: rt.entry(o.$traits, mn) };
  };
  const names = new Map<string, ReturnType<typeof name>>();
  const kinds: Record<string, number> = {};
  for (const [local, once] of [
    ["x", "x"],
    ["y", "y"],
    ["g", "kept"],
    ["gs", "kept"],
  ]) {
    // No entry yet: the full lookup's, which fills it.
    const first = entry(local);
    assert.equal(first.e, NO_ENTRY, local);
    assert.equal(rt.getBy(first.e, o, first.mn), once);
    const { mn, e } = entry(local);
    kinds[local] = e.kind;
    assert.equal(e.kind < 4 ? o[e.key] : rt.getBy(e, o, mn), once);
    assert.equal(rt.getProperty(o, mn), once);
  }

  assert.deepEqual(kinds, { x: IC_Var, y: IC_Const, g: IC_Get, gs: IC_GetSet });

  rt.setBy(entry("gs").e, o, entry("gs").mn, "given");
  assert.equal(rt.getBy(entry("g").e, o, entry("g").mn), "given");
  for (const local of ["y", "g"]) {
    assert.equal(
      thrown(() => rt.setBy(entry(local).e, o, entry(local).mn, 1)),
      "ReferenceError: Error #1074",
      local,
    );
  }

  rt.callProperty(o, entry("m").mn, 1);
  rt.callProperty(o, entry("n").mn, 1);
  assert.equal(entry("m").e.kind, IC_Method);
  assert.equal(entry("n").e.kind, IC_Native);
  assert.deepEqual(rt.callMethod(entry("m").e, o, 1, 2), [o, 1, 2]);
  assert.equal(rt.callMethod(entry("n").e, o, 1), "native 1");
  assert.equal(
    thrown(() => rt.callMethod(entry("n").e, o)),
    "ArgumentError: Error #1063",
  );
  // A method read as a value is its closure, the same each time.
  assert.equal(rt.getBy(entry("m").e, o, entry("m").mn), rt.getProperty(o, entry("m").mn));
});

test("values without traits have no entry, whatever the name's cache holds", () => {
  const rt = avm2.createRuntime();
  const x = name(rt, "x");
  assert.equal(rt.entry(undefined, x), NO_ENTRY);
  const o = slots(rt.objectTraits, ["x"], 1).instance();
  rt.getProperty(o, x);
  assert.notEqual(rt.entry(o.$traits, x), NO_ENTRY);
  assert.equal(rt.entry(undefined, x), NO_ENTRY);
  // Emptied, its entries stay in the list, of no traits.
  invalidate();
  assert.equal(rt.entry(undefined, x), NO_ENTRY);
  assert.equal(rt.entry(o.$traits, x), NO_ENTRY);
});

test("an entry's traits past those a name's cache keeps are found, and emptied with it", () => {
  const rt = avm2.createRuntime();
  const x = name(rt, "x");
  const base = slots(rt.objectTraits, ["x"], 1);
  const late = slots(rt.objectTraits, ["a", "x"], 2);
  for (let i = 0; i < 30; i++) {
    rt.getProperty(new Traits("Sub", base).instance(), x);
  }

  assert.equal(rt.entry(late, x), NO_ENTRY);
  const o = late.instance();
  rt.getProperty(o, x);
  assert.equal(late.manyTraitsEntries?.get(x), rt.entry(late, x));
  assert.equal(o[rt.entry(late, x).key], 2);
  invalidate();
  assert.equal(rt.entry(late, x), NO_ENTRY);
});

test("a dynamic name's entry finds the object's own, its prototype's, or what neither has", () => {
  const rt = avm2.createRuntime();
  const kind = name(rt, "kind");
  const proto = rt.objectTraits.instance();
  const o = rt.objectTraits.instance();
  o.$p = proto;
  const get = () => rt.getBy(rt.entry(o.$traits, kind), o, kind);
  assert.equal(get(), undefined);
  assert.equal(rt.entry(o.$traits, kind).kind, IC_Dynamic);
  rt.setProperty(proto, kind, "prototype's");
  assert.equal(get(), "prototype's");
  rt.setBy(rt.entry(o.$traits, kind), o, kind, undefined);
  assert.equal(o.$d.has("kind"), true);
  assert.equal(get(), undefined);
  rt.deleteProperty(o, kind);
  assert.equal(get(), "prototype's");
});

test("a name nowhere on a sealed object throws from its entry too", () => {
  const rt = avm2.createRuntime();
  const kind = name(rt, "kind");
  const sealed = slots(rt.objectTraits, ["x"], 1);
  const o = sealed.instance();
  const proto = rt.objectTraits.instance();
  o.$p = proto;
  rt.setProperty(proto, kind, "prototype's");
  assert.equal(rt.getProperty(o, kind), "prototype's");
  const get = () => rt.getBy(rt.entry(o.$traits, kind), o, kind);
  assert.equal(rt.entry(o.$traits, kind).kind, IC_Dynamic);
  assert.equal(get(), "prototype's");
  rt.deleteProperty(proto, kind);
  assert.equal(thrown(get), "ReferenceError: Error #1069");
});
