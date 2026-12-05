import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { abc, tables, u30 } from "./abc-builder.ts";
import {
  classes,
  GETTER,
  linkCases,
  METHOD,
  mn,
  OVERRIDE,
  resolveCases,
  SETTER,
  SLOT,
} from "./link-cases.ts";
import { testing } from "./testing-module.ts";

const NS_PUBLIC = 0;
const SWF_31 = 50;
const VM_INTERNAL = 52;
const mark = (version: number) => String.fromCharCode(0xe294 + version);

/** An ABC whose script defines a slot for each of `names`, as [URI, name]. */
function definitions(names: [string, string][], kind = 0x16): Uint8Array {
  const strings = names.flat();
  const pool = {
    strings,
    namespaces: names.map((_, i) => [kind, ...u30(2 * i + 1)]),
    multinames: names.map((_, i) => [0x07, ...u30(i + 1), ...u30(2 * i + 2)]),
  };
  const traits = names.map((_, i) => ({ name: i + 1, kind: 0 }));
  return abc(pool, tables({ methods: [{}], scripts: [{ init: 0, traits }] }));
}

const METHOD_M = { name: mn("m"), kind: METHOD };

const find = (uri: string, name: string, version = SWF_31) =>
  testing.domainFind(NS_PUBLIC, uri, name, version) as string;

test("names are interned across ABCs, and the first definition wins", () => {
  testing.domainReset(SWF_31);
  assert.equal(testing.domainAdd(definitions([["p", "a"]]), false), 0);
  assert.equal(
    testing.domainAdd(
      definitions([
        ["q", "b"],
        ["p", "a"],
      ]),
      false,
    ),
    0,
  );
  assert.equal(find("p", "a"), "abc 0 script 0 trait 0");
  assert.equal(find("q", "b"), "abc 1 script 0 trait 0");
  assert.equal(find("q", "a"), "none");
  assert.match(testing.domainSummary() as string, /^strings 4 namespaces 2 bindings 3 /);
});

test("application domains see their chain's names, from the root down, and what they found", () => {
  testing.domainReset(SWF_31);
  const at = (d: number, uri: string, name: string) =>
    testing.domainFind(NS_PUBLIC, uri, name, SWF_31, d) as string;
  assert.equal(testing.domainAdd(definitions([["p", "a"]]), false), 0);
  const child = testing.domainChild(0) as number;
  const sibling = testing.domainChild(0) as number;
  assert.equal(
    testing.domainAdd(
      definitions([
        ["p", "b"],
        ["p", "c"],
      ]),
      false,
      child,
    ),
    0,
  );
  assert.equal(testing.domainAdd(definitions([["p", "b"]]), false, sibling), 0);
  assert.equal(at(child, "p", "a"), "abc 0 script 0 trait 0");
  assert.equal(at(child, "p", "b"), "abc 1 script 0 trait 0");
  assert.equal(at(sibling, "p", "b"), "abc 2 script 0 trait 0");
  assert.equal(at(0, "p", "b"), "none");

  // The root defines b too: each child finds the root's, first from the
  // root down, until the runtime reports that one has found its own.
  assert.equal(testing.domainAdd(definitions([["p", "b"]]), false), 0);
  assert.equal(at(child, "p", "b"), "abc 3 script 0 trait 0");
  testing.domainFound(child, NS_PUBLIC, "p", "b", 1, false);
  assert.equal(at(child, "p", "b"), "abc 1 script 0 trait 0");
  // Reported again, as the runtime does for each ABC the domain loads, it is kept once.
  testing.domainFound(child, NS_PUBLIC, "p", "b", 1, false);
  assert.match(testing.domainSummary() as string, / found 1 /);
  assert.equal(at(sibling, "p", "b"), "abc 3 script 0 trait 0");
  assert.equal(at(child, "p", "c"), "abc 1 script 0 trait 1");

  // A module is compiled after the ABCs its domain sees, in load order.
  assert.equal(testing.domainAdd(definitions([["p", "d"]]), false, child), 0);
  assert.match(
    testing.domainModule("h0\nh1\nh2\nh3\nh4") as string,
    /linked: \["h0", "h1", "h3"\]/,
  );
});

test("a dropped application domain is seen no more, and later ABCs keep their indices", () => {
  testing.domainReset(SWF_31);
  const at = (d: number, uri: string, name: string) =>
    testing.domainFind(NS_PUBLIC, uri, name, SWF_31, d) as string;
  assert.equal(testing.domainAdd(definitions([["p", "a"]]), false), 0);
  const child = testing.domainChild(0) as number;
  const grandchild = testing.domainChild(child) as number;
  const sibling = testing.domainChild(0) as number;
  assert.equal(
    testing.domainAdd(
      definitions([
        ["p", "b"],
        ["p", "c"],
      ]),
      false,
      child,
    ),
    0,
  );
  assert.equal(testing.domainAdd(definitions([["p", "d"]]), false, grandchild), 0);
  assert.equal(testing.domainAdd(definitions([["p", "b"]]), false, sibling), 0);
  const hashes = "h0\nh1\nh2\nh3";
  const module = testing.domainModule(hashes, 3) as string;
  assert.match(module, /linked: \["h0"\]/);
  assert.match(testing.domainSummary() as string, /^strings 5 namespaces 1 bindings 5 /);

  // The child and its descendants: they take no more ABCs or children,
  // and their ABCs compile no more.
  testing.domainDrop(child);
  assert.equal(testing.domainChild(child), -1);
  assert.equal(testing.domainChild(grandchild), -1);
  assert.equal(testing.domainAdd(definitions([["p", "e"]]), false, grandchild), -1);
  assert.equal(testing.domainModule(hashes, 1), "");
  assert.equal(testing.domainModule(hashes, 2), "");
  assert.equal(at(sibling, "p", "b"), "abc 3 script 0 trait 0");

  // Not worth a rebuild yet: they hold too little. Rebuilt without them,
  // a name only they spelled is gone, one the sibling spells too stays,
  // and the sibling's ABC compiles as it did.
  assert.equal(testing.domainCompact(), false);
  assert.equal(testing.domainRebuild(), true);
  assert.match(testing.domainSummary() as string, /^strings 3 namespaces 1 bindings 2 /);
  assert.equal(at(sibling, "p", "b"), "abc 3 script 0 trait 0");
  assert.equal(at(sibling, "p", "a"), "abc 0 script 0 trait 0");
  assert.equal(testing.domainModule(hashes, 3), module);
  assert.equal(testing.domainModule(hashes, 1), "");

  // The next ABC is the fifth, in a domain numbered after the dropped.
  const next = testing.domainChild(0) as number;
  assert.equal(next, 4);
  assert.equal(testing.domainAdd(definitions([["p", "c"]]), false, next), 0);
  assert.equal(at(next, "p", "c"), "abc 4 script 0 trait 0");
  assert.equal(testing.domainCompact(), false);

  // The root is never dropped, nor a domain never made.
  testing.domainDrop(0);
  testing.domainDrop(99);
  testing.domainDrop(-1);
  assert.equal(at(0, "p", "a"), "abc 0 script 0 trait 0");
});

test("what a live domain found holds after a rebuild, and a dropped one's is gone", () => {
  testing.domainReset(SWF_31);
  const at = (d: number, uri: string, name: string) =>
    testing.domainFind(NS_PUBLIC, uri, name, SWF_31, d) as string;
  assert.equal(testing.domainAdd(definitions([["p", "a"]]), false), 0);
  const child = testing.domainChild(0) as number;
  const other = testing.domainChild(0) as number;
  assert.equal(testing.domainAdd(definitions([["p", "b"]]), false, child), 0);
  // Large enough, against the live ABCs, for a rebuild to be worth it.
  const many = ["x", "y", "z", "w", "v"].map((name): [string, string] => ["p", name]);
  assert.equal(testing.domainAdd(definitions(many), false, other), 0);
  assert.equal(testing.domainAdd(definitions([["p", "b"]]), false), 0);
  testing.domainFound(child, NS_PUBLIC, "p", "b", 1, false);
  testing.domainFound(other, NS_PUBLIC, "p", "x", 2, false);
  assert.equal(at(child, "p", "b"), "abc 1 script 0 trait 0");
  assert.match(testing.domainSummary() as string, / found 2 /);

  testing.domainDrop(other);
  // Found in a dropped domain, or of a dropped domain's ABC: not recorded.
  testing.domainFound(other, NS_PUBLIC, "p", "x", 2, false);
  testing.domainFound(child, NS_PUBLIC, "p", "x", 2, false);
  assert.equal(testing.domainRebuild(), true);
  assert.match(testing.domainSummary() as string, / found 1 /);
  assert.equal(at(child, "p", "b"), "abc 1 script 0 trait 0");
  assert.equal(at(0, "p", "b"), "abc 3 script 0 trait 0");
});

test("an evicted domain is revived as it was, given its ABCs again once a rebuild let them go", () => {
  testing.domainReset(SWF_31);
  const at = (d: number, uri: string, name: string) =>
    testing.domainFind(NS_PUBLIC, uri, name, SWF_31, d) as string;
  assert.equal(testing.domainAdd(definitions([["p", "a"]]), false), 0);
  const child = testing.domainChild(0) as number;
  const grandchild = testing.domainChild(child) as number;
  const many = ["b", "c", "d", "e", "f"].map((name): [string, string] => ["p", name]);
  const childAbc = definitions(many);
  const grandchildAbc = definitions([["p", "g"]]);
  assert.equal(testing.domainAdd(childAbc, false, child), 0);
  assert.equal(testing.domainAdd(grandchildAbc, false, grandchild), 0);
  // The root defines b after the child did; the child found its own.
  assert.equal(testing.domainAdd(definitions([["p", "b"]]), false), 0);
  testing.domainFound(child, NS_PUBLIC, "p", "b", 1, false);
  const hashes = "h0\nh1\nh2\nh3";
  const module = testing.domainModule(hashes, 2) as string;

  // Evicted with its descendants, as dropped; revived before a rebuild,
  // it is as it was, and its descendants stay evicted until revived too.
  testing.domainEvict(child);
  assert.deepEqual([testing.domainState(child), testing.domainState(grandchild)], [1, 1]);
  assert.equal(testing.domainChild(child), -1);
  assert.equal(at(child, "p", "c"), "none");
  assert.equal(testing.domainRevive(child), 0);
  assert.deepEqual([testing.domainState(child), testing.domainState(grandchild)], [0, 1]);
  assert.equal(at(child, "p", "c"), "abc 1 script 0 trait 1");
  assert.equal(at(child, "p", "b"), "abc 1 script 0 trait 0");
  assert.equal(testing.domainRevive(grandchild), 0);

  // Let go of by a rebuild, they are revived only given their ABCs again,
  // and link as they did, what they found with them.
  testing.domainEvict(child);
  assert.equal(testing.domainRebuild(), true);
  assert.match(testing.domainSummary() as string, / found 0 /);
  assert.equal(testing.domainRevive(child), -1);
  assert.equal(testing.domainRestore(0, childAbc), -1);
  assert.equal(testing.domainRestore(1, new Uint8Array([16, 0, 46, 0])), 1107);
  assert.equal(testing.domainRestore(1, childAbc), 0);
  assert.equal(testing.domainRevive(child), 1);
  assert.equal(at(child, "p", "c"), "abc 1 script 0 trait 1");
  assert.equal(at(child, "p", "b"), "abc 1 script 0 trait 0");
  assert.match(testing.domainSummary() as string, / found 1 /);
  assert.equal(testing.domainRevive(grandchild), -1);
  assert.equal(testing.domainRestore(2, grandchildAbc), 0);
  assert.equal(testing.domainRevive(grandchild), 1);
  assert.equal(testing.domainModule(hashes, 2), module);

  // A grandchild revives its evicted ancestors with it, by one rebuild.
  testing.domainEvict(child);
  assert.equal(testing.domainRebuild(), true);
  assert.equal(testing.domainRestore(2, grandchildAbc), 0);
  assert.equal(testing.domainRevive(grandchild), -1);
  assert.equal(testing.domainRestore(1, childAbc), 0);
  assert.equal(testing.domainRevive(grandchild), 1);
  assert.deepEqual([testing.domainState(child), testing.domainState(grandchild)], [0, 0]);
  assert.equal(testing.domainModule(hashes, 2), module);

  // Dropped while evicted, it is gone for good.
  testing.domainEvict(child);
  testing.domainDrop(child);
  assert.deepEqual([testing.domainState(child), testing.domainState(grandchild)], [2, 2]);
  assert.equal(testing.domainRestore(1, childAbc), -1);
  assert.equal(testing.domainRevive(child), -1);
  assert.equal(testing.domainState(99), -1);
});

test("a domain revived with findings and no ABCs keeps its findings through a rebuild", () => {
  testing.domainReset(SWF_31);
  assert.equal(testing.domainAdd(definitions([["p", "a"]]), false), 0);
  const parent = testing.domainChild(0) as number;
  assert.equal(testing.domainAdd(definitions([["p", "a"]]), false, parent), 0);
  const empty = testing.domainChild(parent) as number;
  const find = () => testing.domainFind(NS_PUBLIC, "p", "a", SWF_31, empty) as string;
  assert.equal(find(), "abc 0 script 0 trait 0");
  testing.domainFound(empty, NS_PUBLIC, "p", "a", 1, false);
  assert.equal(find(), "abc 1 script 0 trait 0");

  // Rebuilt while it was evicted, it has no ABC to restore, and is rebuilt
  // again to record its finding.
  testing.domainEvict(empty);
  assert.equal(testing.domainRebuild(), true);
  assert.equal(testing.domainRevive(empty), 1);
  assert.equal(find(), "abc 1 script 0 trait 0");
});

test("an ABC that does not parse is not added", () => {
  testing.domainReset(SWF_31);
  assert.equal(testing.domainAdd(abc({}, tables({ methods: [{ flags: 0x20 }] })), false), 1079);
  assert.match(testing.domainSummary() as string, /^strings 0 namespaces 0 bindings 0 /);
});

test("a builtin ABC's version marks are stripped and set the binding's version", () => {
  testing.domainReset(SWF_31);
  const builtin = definitions([
    [`p${mark(12)}`, "since12"],
    ["p", "internal"],
    ["other", "all"],
  ]);
  assert.equal(testing.domainAdd(builtin, true), 0);
  assert.equal(find("p", "since12", 12), "abc 0 script 0 trait 0");
  assert.equal(find("p", "since12", 10), "none");
  // A public name in a URI that has marks elsewhere, but not here, is VM-internal.
  assert.equal(find("p", "internal"), "none");
  assert.equal(find("p", "internal", VM_INTERNAL), "abc 0 script 0 trait 1");
  assert.equal(find("other", "all", 0), "abc 0 script 0 trait 2");
  assert.match(testing.domainSummary() as string, / versioned p$/);
});

test("a library's internal mark is 52, or 42 in one marking nothing later, as Flash's playerglobal", () => {
  const SWF_27 = 42;
  const AIR_20_0 = 51;
  // Of the AIR 15 SDK's table, as Flash Player's playerglobal: 42 is VM_INTERNAL.
  testing.domainReset(SWF_31);
  assert.equal(testing.domainAdd(definitions([[`p${mark(SWF_27)}`, "a"]]), true), 0);
  assert.equal(find("p", "a"), "none");
  assert.equal(find("p", "a", VM_INTERNAL), "abc 0 script 0 trait 0");

  // Of core/api-versions.h's, as swf2es' playerglobal: 42 is SWF_27, and
  // marks up to 51 are versions, the highest included.
  testing.domainReset(AIR_20_0);
  const library = definitions([
    [`p${mark(SWF_27)}`, "a"],
    [`p${mark(AIR_20_0)}`, "b"],
    [`p${mark(VM_INTERNAL)}`, "c"],
  ]);
  assert.equal(testing.domainAdd(library, true), 0);
  // AIR's series: SWF_27 moves to AIR_16_0, 43.
  assert.equal(find("p", "a", 43), "abc 0 script 0 trait 0");
  assert.equal(find("p", "a", 41), "none");
  assert.equal(find("p", "b", AIR_20_0), "abc 0 script 0 trait 1");
  assert.equal(find("p", "c", AIR_20_0), "none");

  // Its highest mark a version, with no internal names.
  testing.domainReset(AIR_20_0);
  assert.equal(testing.domainAdd(definitions([[`p${mark(AIR_20_0)}`, "b"]]), true), 0);
  assert.equal(find("p", "b", AIR_20_0), "abc 0 script 0 trait 0");
});

test("user ABCs' marks are stripped, but their public names get the domain's version", () => {
  testing.domainReset(SWF_31);
  assert.equal(testing.domainAdd(definitions([[`p${mark(12)}`, "a"]]), false), 0);
  assert.equal(find("p", "a"), "abc 0 script 0 trait 0");
  assert.equal(find("p", "a", SWF_31 - 2), "none");
});

// avmshell's own API versioning fixtures, from the avmplus submodule. The
// expected visibility is what Tamarin's versioning/globals.as expects at
// FP_10_0 and FP_10_0_32, and what avmshell prints at its default, SWF_31.
const generated = new URL("../../../oracle/avmplus/generated/", import.meta.url);
test("names are visible as avmshell's versioning tests expect", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  testing.domainReset(SWF_31);
  for (const name of ["builtin", "shell_toplevel"]) {
    const bytes = new Uint8Array(readFileSync(new URL(`${name}.abc`, generated)));
    assert.equal(testing.domainAdd(bytes, true), 0, name);
  }

  const visible = (name: string) =>
    [2, 5, SWF_31].map((v) => (find("avmshell", name, v) === "none" ? "-" : "+")).join("");
  assert.deepEqual(
    Object.fromEntries(
      [
        "public_var",
        "public_var_AIR_1_0",
        "public_var_FP_10_0",
        "public_var_AIR_1_5",
        "public_var_AIR_1_5_1",
        "public_var_FP_10_0_32",
        "public_var_AIR_1_5_2",
        "public_var_AIR_1_0_FP_10_0",
        "public_var_AIR_1_5_1_FP_10_0_AIR_1_5_2",
        "public_var_FP_10_0_32_AIR_1_0_FP_10_0",
      ].map((n) => [n, visible(n)]),
    ),
    {
      public_var: "+++",
      public_var_AIR_1_0: "---",
      public_var_FP_10_0: "+++",
      public_var_AIR_1_5: "---",
      public_var_AIR_1_5_1: "---",
      public_var_FP_10_0_32: "-++",
      public_var_AIR_1_5_2: "---",
      public_var_AIR_1_0_FP_10_0: "+++",
      public_var_AIR_1_5_1_FP_10_0_AIR_1_5_2: "+++",
      public_var_FP_10_0_32_AIR_1_0_FP_10_0: "+++",
    },
  );
  assert.notEqual(find("", "Object"), "none");
  assert.notEqual(find("__AS3__.vec", "Vector"), "none");
});

// Tamarin's versioning/globals.as expectations at AIR's versions, which its
// avm_args run avmshell at: a Flash Player version moves to the next AIR one.
test("names are visible in AIR's series as avmshell's versioning tests expect", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const AIR = [1, 3, 4, 6];
  const seen = new Map<string, string>();
  for (const version of AIR) {
    testing.domainReset(version);
    for (const name of ["builtin", "shell_toplevel"]) {
      const bytes = new Uint8Array(readFileSync(new URL(`${name}.abc`, generated)));
      assert.equal(testing.domainAdd(bytes, true), 0, name);
    }

    for (const name of [
      "public_var",
      "public_var_AIR_1_0",
      "public_var_FP_10_0",
      "public_var_AIR_1_5",
      "public_var_AIR_1_5_1",
      "public_var_FP_10_0_32",
      "public_var_AIR_1_5_2",
      "public_var_AIR_1_0_FP_10_0",
      "public_var_AIR_1_5_1_FP_10_0_AIR_1_5_2",
      "public_var_FP_10_0_32_AIR_1_0_FP_10_0",
    ]) {
      const visible = find("avmshell", name, version) === "none" ? "-" : "+";
      seen.set(name, (seen.get(name) ?? "") + visible);
    }
  }

  assert.deepEqual(Object.fromEntries(seen), {
    public_var: "++++",
    public_var_AIR_1_0: "++++",
    public_var_FP_10_0: "-+++",
    public_var_AIR_1_5: "-+++",
    public_var_AIR_1_5_1: "--++",
    public_var_FP_10_0_32: "---+",
    public_var_AIR_1_5_2: "---+",
    public_var_AIR_1_0_FP_10_0: "++++",
    public_var_AIR_1_5_1_FP_10_0_AIR_1_5_2: "-+++",
    public_var_FP_10_0_32_AIR_1_0_FP_10_0: "++++",
  });
});

// A builtin ABC whose class B overrides A's m, named in a namespace marked
// FP_10_0. In AIR's series the binding moves to AIR_1_5; so must the
// override's lookup, as AvmCore::newNamespace moves every namespace, or B
// finds nothing to override (VerifyError #1053), as playerglobal's
// classes did before.
test("in AIR's series a builtin's override in a Flash Player version finds its base's", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const METHOD_TRAIT = 1;
  const pool = {
    strings: ["", "Object", "A", "B", "m", `p${mark(2)}`],
    namespaces: [
      [0x16, ...u30(1)],
      [0x16, ...u30(6)],
    ],
    multinames: [
      [0x07, ...u30(1), ...u30(2)],
      [0x07, ...u30(1), ...u30(3)],
      [0x07, ...u30(1), ...u30(4)],
      [0x07, ...u30(2), ...u30(5)],
    ],
  };
  const overriding = abc(
    pool,
    tables({
      methods: Array.from({ length: 7 }, () => ({})),
      classes: [
        {
          instance: {
            name: 2,
            base: 1,
            init: 0,
            traits: [{ name: 4, kind: METHOD_TRAIT, index: 4 }],
          },
          init: 1,
        },
        {
          instance: {
            name: 3,
            base: 2,
            init: 2,
            traits: [{ name: 4, kind: METHOD_TRAIT, attr: OVERRIDE, index: 5 }],
          },
          init: 3,
        },
      ],
      scripts: [
        {
          init: 6,
          traits: [
            { name: 2, kind: 4, id: 1, index: 0 },
            { name: 3, kind: 4, id: 2, index: 1 },
          ],
        },
      ],
      bodies: [{ method: 6 }],
    }),
  );
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  for (const version of [SWF_31, 51]) {
    testing.domainReset(version);
    assert.equal(testing.domainAdd(builtin, true), 0);
    assert.equal(testing.domainAdd(overriding, true), 0, `at ${version}`);
  }
});

test("classes link to their bases and interfaces as avmplus links them", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  for (const c of linkCases) {
    testing.domainReset(SWF_31);
    assert.equal(testing.domainAdd(builtin, true), 0);
    assert.equal(testing.domainAdd(c.abc, false), c.error ?? 0, c.name);
  }
});

test("members bind to slot and dispatch ids after their base's", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  testing.domainReset(SWF_31);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  const first = testing.domainTraitsCount() as number;
  const layered = classes([
    {
      name: mn("A"),
      base: mn("Object"),
      traits: [
        { name: mn("m"), kind: METHOD },
        { name: mn("x"), kind: GETTER },
        { name: mn("x"), kind: SETTER },
        { name: mn("prototype"), kind: SLOT },
      ],
    },
    {
      name: mn("B"),
      base: mn("A"),
      traits: [
        { name: mn("m"), kind: METHOD, attr: OVERRIDE },
        { name: mn("F"), kind: METHOD },
        { name: mn("I"), kind: SLOT },
      ],
    },
  ]);
  assert.equal(testing.domainAdd(layered, false), 0);

  // Object's instances have 3 methods; kinds: 1 method, 2 var, 7 get and set.
  const lines = (testing.domainTraits(first) as string).split("\n");
  assert.deepEqual(lines.slice(0, 9), [
    `traits ${first} kind 1 base 0 slots 1 methods 6`,
    "  ::m 1 3",
    "  ::x 7 4",
    "  ::prototype 2 0",
    `traits ${first + 1} kind 1 base ${first} slots 2 methods 7`,
    "  ::m 1 3",
    "  ::F 1 6",
    "  ::I 2 1",
    `traits ${first + 2} kind 2 base 1 slots 0 methods 5`,
  ]);
});

test("a method that takes a slot's name leaves the slot its storage, in the module too", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  const slot = { name: mn("m"), kind: SLOT, index: mn("int"), value: 1, valueKind: 0x03 };
  const method = { name: mn("m"), kind: METHOD };
  const shapes = [
    { name: mn("A"), base: mn("Object"), traits: [slot, method] },
    { name: mn("A"), base: mn("Object"), traits: [{ ...slot, id: 1 }, method] },
    { name: mn("A"), base: mn("Object"), statics: [slot, method] },
  ];
  for (const [i, shape] of shapes.entries()) {
    testing.domainReset(SWF_31);
    assert.equal(testing.domainAdd(builtin, true), 0);
    const first = testing.domainTraitsCount() as number;
    assert.equal(testing.domainAdd(classes([shape], true), false), 0, `shape ${i}`);
    assert.match(testing.domainVerifyAll() as string, /^verified 2 of 2 bodies$/);
    const js = testing.domainModule("") as string;

    // m binds the method, after Object's 3 methods (Class's 5 for statics).
    const id = shape.statics ? 5 : 3;
    const lines = (testing.domainTraits(first + (shape.statics ? 1 : 0)) as string).split("\n");
    assert.deepEqual(lines.slice(1, 2), [`  ::m 1 ${id}`], `shape ${i}`);
    assert.ok(
      js.includes(
        `{ slots: 1, defaults: [[0, 3, "int"]], bindings: [[ns(0, ""), 50, "m", ${(id << 3) | 1}]]`,
      ),
      `shape ${i}`,
    );
    assert.ok(js.includes("fill: (o, v) => { o.$0 = 3; }"), `shape ${i}`);
  }

  // With more slots than the method's dispatch id, the slot is still its own,
  // not the one at the method's id.
  testing.domainReset(SWF_31);
  testing.domainAdd(builtin, true);
  const others = ["x", "n", "F"].map((name) => ({ name: mn(name), kind: SLOT }));
  const wide = classes([{ name: mn("A"), base: mn("Object"), traits: [slot, ...others, method] }]);
  assert.equal(testing.domainAdd(wide, false), 0);
  const js = testing.domainModule("") as string;
  assert.match(js, /defaults: \[\[0, 3, "int"\], \[1, void 0, null\], \[2, /);
  assert.ok(js.includes("o.$3 = void 0; o.$2 = void 0; o.$1 = void 0; o.$0 = 3; }"));
});

test("every class that links compiles, whatever its members' names share", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  for (const c of linkCases.filter((c) => c.error === undefined)) {
    testing.domainReset(SWF_31);
    assert.equal(testing.domainAdd(builtin, true), 0);
    assert.equal(testing.domainAdd(c.abc, false), 0, c.name);
    testing.domainVerifyAll();
    assert.match(testing.domainModule("") as string, /^export default function/, c.name);
  }

  // A setter, then a method of its name: the method binds it, after the
  // setter's two ids, and the setter has no id of its own left.
  testing.domainReset(SWF_31);
  testing.domainAdd(builtin, true);
  const first = testing.domainTraitsCount() as number;
  const setter = { name: mn("m"), kind: SETTER };
  const taken = classes([{ name: mn("A"), base: mn("Object"), traits: [setter, METHOD_M] }]);
  assert.equal(testing.domainAdd(taken, false), 0);
  const js = testing.domainModule("") as string;
  assert.deepEqual((testing.domainTraits(first) as string).split("\n").slice(0, 2), [
    `traits ${first} kind 1 base 0 slots 0 methods 6`,
    "  ::m 1 5",
  ]);
  assert.match(js, /bindings: \[\[ns\(0, ""\), 50, "m", 41\]\], methods: \[\[5, F\[4\], 4, null/);
});

test("classes resolve their types as avmplus resolves them when created", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  for (const c of resolveCases) {
    testing.domainReset(SWF_31);
    assert.equal(testing.domainAdd(builtin, true), 0);
    const first = testing.domainTraitsCount() as number;
    const error =
      (testing.domainAdd(c.abc, false) as number) || (testing.domainResolve(first) as number);
    assert.equal(error, c.error ?? 0, c.name);
  }
});

test("the first builtin ABC supplies the builtin types", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  testing.domainReset(SWF_31);
  testing.domainAdd(new Uint8Array(readFileSync(new URL("builtin.abc", generated))), true);
  const found = (testing.domainBuiltins() as string).split(" ");
  for (let i = 0; i < found.length; i += 2) {
    assert.ok(Number(found[i + 1]) >= 0, `${found[i]} not found`);
  }
});

test("each call giving the last one's memory back keeps the domain and frees what was dropped", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  testing.domainReset(SWF_31);
  testing.domainAdd(builtin, true);
  assert.notEqual(find("", "Object"), "none");
  assert.match(testing.domainVerifyAll() as string, /^verified 630 of 630 bodies$/);

  // Domains dropped by domainReset are freed, so memory stops growing.
  for (let i = 0; i < 50; i++) {
    testing.domainReset(SWF_31);
    testing.domainAdd(builtin, true);
    testing.domainVerifyAll();
  }

  const size = testing.memory.buffer.byteLength;
  for (let i = 0; i < 50; i++) {
    testing.domainReset(SWF_31);
    testing.domainAdd(builtin, true);
    testing.domainVerifyAll();
  }

  assert.equal(testing.memory.buffer.byteLength, size);
});

test("dropping other domains changes no module, and memory stops growing", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  const layered = (n: number) =>
    classes(
      [
        {
          name: mn("A"),
          base: mn("Object"),
          traits: [
            { name: mn("m"), kind: METHOD },
            { name: mn("x"), kind: GETTER },
          ],
        },
        {
          name: mn("B"),
          base: mn("A"),
          traits: [
            { name: mn("m"), kind: METHOD, attr: OVERRIDE },
            ...(n % 2 ? [{ name: mn("F"), kind: METHOD }] : []),
          ],
        },
      ],
      true,
    );
  const loads = 2000;
  const run = () => {
    testing.domainReset(SWF_31);
    testing.domainAdd(builtin, true);
    const domain = testing.domainChild(0) as number;
    assert.equal(testing.domainAdd(layered(0), false, domain), 0);
    const module = testing.domainModule("b\nx", 1) as string;

    let compacted = 0;
    let atThousand = 0;
    for (let n = 1; n <= loads; n++) {
      const other = testing.domainChild(0) as number;
      assert.equal(testing.domainAdd(layered(n), false, other), 0);
      assert.notEqual(testing.domainModule("", -1, false), "");
      testing.domainDrop(other);
      if (testing.domainCompact()) {
        compacted++;
      }

      if (n === 1000) {
        atThousand = testing.memory.buffer.byteLength;
      }
    }

    // Memory grows by whole pages as domain and ABC indices are given out,
    // about 220 bytes a load as measured: bounded per load.
    assert.ok(compacted > 0);
    const perLoad = (testing.memory.buffer.byteLength - atThousand) / (loads - 1000);
    assert.ok(perLoad <= 512, `${perLoad} bytes a load from load 1,000 on`);
    assert.equal(testing.domainModule("b\nx", 1), module);
    return module;
  };

  // Memory grows by pages as more domain and ABC indices are given out:
  // equal sessions are compared, once the free runs they leave have settled
  // (as measured, every session now ends at 2,883,584 bytes; the third and
  // fourth are compared, in case an earlier one ends lower).
  const module = run();
  assert.equal(run(), module);
  assert.equal(run(), module);
  const size = testing.memory.buffer.byteLength;
  assert.equal(run(), module);
  assert.equal(testing.memory.buffer.byteLength, size);

  // As compiled in a domain that never had the others.
  testing.domainReset(SWF_31);
  testing.domainAdd(builtin, true);
  testing.domainAdd(layered(0), false, testing.domainChild(0));
  assert.equal(testing.domainModule("b\nx", 1), module);
});

test("a compaction in place, a part at a time, never grows memory", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  // With no spare instance to move to: the new tables made beside the old
  // and the dead ones only where the three fit, each part's arena given
  // back as the next starts.
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  testing.domainReset(SWF_31);
  testing.domainAdd(builtin, true);
  const main = testing.domainChild(0) as number;
  for (let n = 0; n < 20; n++) {
    assert.equal(testing.domainAdd(builtin, true, main), 0);
    assert.notEqual(testing.domainModule("", -1, false), "");
  }

  // Release a previous workload to leave contiguous free runs beside the live ABCs.
  const previous = testing.domainChild(main) as number;
  for (let n = 0; n < 60; n++) {
    assert.equal(testing.domainAdd(builtin, true, previous), 0);
  }

  testing.domainDrop(previous);
  assert.ok(testing.domainRebuild());

  let compactions = 0;
  for (let n = 0; n < 150; n++) {
    const child = testing.domainChild(main) as number;
    assert.equal(testing.domainAdd(builtin, true, child), 0);
    assert.notEqual(testing.domainModule("", -1, false), "");
    testing.domainDrop(child);
    const before = testing.memory.buffer.byteLength;
    if (testing.domainCompact(true)) {
      if (compactions === 0) {
        // A repeated request can replace the pending rebuild or leave it in progress.
        testing.domainCompact(true);
      }

      let step = testing.domainRebuildStep();
      while (step === 0) {
        step = testing.domainRebuildStep();
      }

      assert.equal(step, 1);
      assert.equal(testing.memory.buffer.byteLength, before, `load ${n}`);
      compactions++;
    }
  }

  assert.ok(compactions > 0);
});

test("what resolved lazily resolves alike after a rebuild, though an ancestor defines its type later", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  // B's slot x is of type A, which its domain defines; once B resolved, the
  // main domain above defines another A, which a lookup from the domain
  // now finds first. B's slot keeps the A it resolved to, and a rebuild,
  // which resolves B again, must resolve it to that A as well.
  // Resolved as its script creates it, and by a lookup alone.
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  for (const created of [true, false]) {
    testing.domainReset(SWF_31);
    testing.domainAdd(builtin, true);
    const main = testing.domainChild(0) as number;
    const domain = testing.domainChild(main) as number;
    const a = classes([
      { name: mn("A"), base: mn("Object"), traits: [{ name: mn("m"), kind: METHOD }] },
    ]);
    const b = classes(
      [
        {
          name: mn("B"),
          base: mn("Object"),
          traits: [{ name: mn("x"), kind: SLOT, index: mn("A") }],
        },
      ],
      created,
    );
    assert.equal(testing.domainAdd(a, false, domain), 0);
    assert.equal(testing.domainAdd(b, false, domain), 0);
    if (created) {
      assert.notEqual(testing.domainModule("", 2), "");
    }

    assert.equal(testing.domainSlotTypes(2, 0), "abc 1 class 0");
    const other = classes([
      {
        name: mn("A"),
        base: mn("Object"),
        traits: [
          { name: mn("n"), kind: METHOD },
          { name: mn("m"), kind: METHOD },
        ],
      },
    ]);
    assert.equal(testing.domainAdd(other, false, main), 0);
    assert.equal(testing.domainSlotTypes(2, 0), "abc 1 class 0");

    assert.equal(testing.domainRebuild(), true);
    assert.equal(testing.domainSlotTypes(2, 0), "abc 1 class 0");
    // Evicted and revived by a rebuild, the same.
    testing.domainEvict(domain);
    assert.equal(testing.domainRebuild(), true);
    assert.equal(testing.domainRestore(1, a), 0);
    assert.equal(testing.domainRestore(2, b), 0);
    assert.equal(testing.domainRevive(domain), 1);
    assert.equal(testing.domainSlotTypes(2, 0), "abc 1 class 0");
  }
});

test("an ABC rejected after it named a class leaves no class by that name to the next", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  testing.domainReset(SWF_31);
  testing.domainAdd(builtin, true);
  const child = testing.domainChild(0) as number;
  // A is named, then B fails to link: it overrides nothing.
  const rejected = classes([
    { name: mn("A"), base: mn("Object") },
    {
      name: mn("B"),
      base: mn("Object"),
      traits: [{ name: mn("m"), kind: METHOD, attr: OVERRIDE }],
    },
  ]);
  assert.equal(testing.domainAdd(rejected, false, child), 1053);
  // The next ABC takes the rejected one's index: a finding of A as a type of it binds nothing.
  assert.equal(
    testing.domainAdd(classes([{ name: mn("F"), base: mn("Object") }]), false, child),
    0,
  );
  const revision = testing.domainRevision();
  testing.domainFound(child, NS_PUBLIC, "", "A", 1, true);
  assert.equal(testing.domainRevision(), revision);
  // Nor does a later ABC extend A.
  assert.equal(testing.domainAdd(classes([{ name: mn("B"), base: mn("A") }]), false, child), 1014);
  assert.equal(find("", "A"), "none");
});

test("a first builtin ABC rejected after its builtin classes were set leaves none of them", {
  skip: !existsSync(generated) && "oracle/avmplus missing",
}, () => {
  const builtin = new Uint8Array(readFileSync(new URL("builtin.abc", generated)));
  const user = classes(
    [
      {
        name: mn("A"),
        base: mn("Object"),
        traits: [{ name: mn("x"), kind: SLOT, index: mn("A") }],
      },
    ],
    true,
  );
  const compiled = () => {
    assert.equal(testing.domainAdd(builtin, true), 0);
    assert.equal(testing.domainAdd(user, false, testing.domainChild(0)), 0);
    return testing.domainModule("", -1, false, false) as string;
  };
  testing.domainReset(SWF_31);
  const want = compiled();

  // Its classes link, then its class objects' layout fails: a static
  // method that overrides nothing.
  const rejected = classes([
    { name: mn("Object"), statics: [{ name: mn("m"), kind: METHOD, attr: OVERRIDE }] },
  ]);
  testing.domainReset(SWF_31);
  assert.equal(testing.domainAdd(rejected, true), 1053);
  assert.equal(compiled(), want);
});
