// Fuzzes the compiler's application domains against a reference that never
// lets go of one. Two instances of the test build are given the same ABCs,
// child domains and findings in the same random order; one of them also
// drops, evicts, revives and rebuilds domains at random (a revival in one
// call, a part at a time, or in a new instance whose load revives it, as
// Codegen.reviveDomain stepped does), and every module,
// entry and method compiled alone of a live ABC must come out of both the
// same, byte for byte: what a rebuild links and resolves again must be what
// the reference linked and resolved the first time (docs/architecture/compiler.md,
// "Parsing, linking and verifying").
//
// The ABCs are the conformance cases, compiled into this package's out/,
// and classes made by hand to collide: an A, a B and an F of different
// layouts, B's slot typed A, so that a domain's type resolved before an
// ancestor defines another A of the same name is resolved again after
// it. A failure prints the step and where the two modules part.
//
// And each ABC's module key context, as either instance's chains keep it
// from the start (packages/codegen/src/keys.ts), must be the one taken
// from nothing, and name the log domainContext gives; and a third
// instance, given what the reference is and ABCs besides in a domain of
// its own below the root, which no other sees, must key alike every ABC
// whose context is the reference's: a key may not depend on ABCs added
// where its domain does not see.
//
//   node tests/fuzz/domains.ts [steps, 3000] [seed, 1]
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { KeyChains, type KeyLog } from "@swf2es/codegen";
import { containerEngine, libraries, runOracle } from "../../oracle/oracle.ts";
import { classes, GETTER, METHOD, mn, OVERRIDE, SLOT } from "../unit/codegen/link-cases.ts";
import { loadTesting, TESTED } from "../unit/codegen/testing-module.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const out = `${here}out/`;
const steps = Number(process.argv[2] ?? 3000);
const seed = Number(process.argv[3] ?? 1);

let engine: string;
try {
  engine = containerEngine();
} catch (e) {
  console.log(`domains: skipped (${(e as Error).message})`);
  process.exit(0);
}

const roots = libraries(["builtin", "shell_toplevel"], `${out}lib`, { engine }).map((l) => l.abc);
const cases = `${here}../conformance/cases/`;
const pool: Uint8Array[] = [];
for (const result of runOracle(
  readdirSync(cases)
    .filter((f) => f.endsWith(".as"))
    .map((f) => ({ source: `${cases}${f}`, ascArgs: ["-md"] })),
  out,
  { engine },
)) {
  if (result.compiled) {
    pool.push(new Uint8Array(readFileSync(`${out}${result.name}.abc`)));
  }
}

// The names each made-up ABC defines, which a domain may be told it found.
const defines = new Map<Uint8Array, string[]>();
const made = (names: string[], abc: Uint8Array) => {
  defines.set(abc, names);
  return abc;
};
const colliding = [
  made(
    ["A"],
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
      ],
      true,
    ),
  ),
  made(
    ["A"],
    classes(
      [
        {
          name: mn("A"),
          base: mn("Object"),
          traits: [
            { name: mn("x"), kind: SLOT },
            { name: mn("n"), kind: SLOT },
          ],
        },
      ],
      true,
    ),
  ),
  made(
    ["B"],
    classes(
      [
        {
          name: mn("B"),
          base: mn("A"),
          traits: [
            { name: mn("m"), kind: METHOD, attr: OVERRIDE },
            { name: mn("F"), kind: METHOD },
          ],
        },
      ],
      true,
    ),
  ),
  // Resolved by a lookup alone, and as created.
  made(
    ["B"],
    classes([
      {
        name: mn("B"),
        base: mn("Object"),
        traits: [{ name: mn("x"), kind: SLOT, index: mn("A") }],
      },
    ]),
  ),
  made(
    ["B", "F"],
    classes(
      [
        {
          name: mn("B"),
          base: mn("Object"),
          traits: [{ name: mn("x"), kind: SLOT, index: mn("A") }],
        },
        { name: mn("F"), base: mn("B"), traits: [{ name: mn("n"), kind: SLOT, index: mn("A") }] },
      ],
      true,
    ),
  ),
  made(
    ["F"],
    classes([{ name: mn("F"), base: mn("A"), traits: [{ name: mn("n"), kind: SLOT }] }], true),
  ),
];
for (let k = 0; k < 4; k++) {
  pool.push(...colliding);
}

/** mulberry32: a small generator whose sequence the seed fixes. */
function generator(start: number): () => number {
  let s = start >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = generator(seed);
const below = (n: number) => Math.floor(random() * n);
const pick = <T>(list: T[]) => list[below(list.length)];

// The subject is now and then rebuilt in a new instance, which takes its place (moved).
// biome-ignore lint/suspicious/noExplicitAny: the test build's exports are typed by their signatures alone
let current: any = await loadTesting(TESTED);
// biome-ignore lint/suspicious/noExplicitAny: the test build's exports are typed by their signatures alone
const subject: any = new Proxy({}, { get: (_, name) => current[name] });
const reference = await loadTesting(TESTED);
const elsewhere = await loadTesting(TESTED);
for (const t of [subject, reference, elsewhere]) {
  t.domainReset(50);
  for (const r of roots) {
    t.domainAdd(r, true, 0);
  }
}

// The third instance's own domain, 1, and so the number there of each domain and ABC of the others.
const aside = elsewhere.domainChild(0);
const there = (d: number) => (d === 0 ? 0 : d + 1);
const thereAbc = roots.map((_, i) => i);
let thereAbcs = roots.length;

// What both were given: each ABC's hash, bytes and domain, each domain's parent.
const hashes = roots.map((_, i) => `r${i}`);
const bytes: Uint8Array[] = [...roots];
const abcDomain = roots.map(() => 0);
const parent = [-1];
const failures: string[] = [];
const counts = { compiles: 0, drops: 0, evictions: 0, revivals: 0, rebuilds: 0, findings: 0 };
const decoder = new TextDecoder();

/** What KeyChains asks of an instance; without `inherit`, each domain's chain starts from nothing. */
// biome-ignore lint/suspicious/noExplicitAny: the test build's exports are typed by their signatures alone
function keyLog(t: any, inherit = true): KeyLog {
  return {
    header: (index) => decoder.decode(t.domainKeyHeaderBytes(index)),
    parent: (appDomain) => (inherit ? t.domainParent(appDomain) : -1),
    fork: (appDomain) => t.domainKeyFork(appDomain),
    log: (appDomain, after, from, to, block, filled) =>
      t.domainKeyLogBytes(appDomain, after, from, to, block, filled),
  };
}

const chains = [new KeyChains(keyLog(subject)), new KeyChains(keyLog(reference))];
const elsewhereChains = new KeyChains(keyLog(elsewhere));
let alike = 0;

/** Ask both the same; they must answer alike. */
// biome-ignore lint/suspicious/noExplicitAny: the test build's exports are typed by their signatures alone
function both<T>(ask: (t: any) => T): T {
  const answer = ask(subject);
  if (answer !== ask(reference)) {
    throw new Error("the instances answered differently");
  }

  return answer;
}

/** Add `abc` to domain `d` in all three: whether it was. */
function added(abc: Uint8Array, d: number): boolean {
  if (both((t) => t.domainAdd(abc, false, d)) !== 0) {
    return false;
  }

  if (elsewhere.domainAdd(abc, false, there(d)) !== 0) {
    throw new Error("the third instance did not add an ABC the others did");
  }

  thereAbc.push(thereAbcs++);
  return true;
}

const state = (d: number) => subject.domainState(d) as number;
const live = () => parent.map((_, d) => d).filter((d) => state(d) === 0);
const where = (text: string, at: number) => text.slice(Math.max(0, at - 150), at + 150);

/** ABC `i`'s key contexts in each instance, kept and from nothing, alike, and naming its log. */
function keys(step: number, i: number): void {
  for (const [k, t] of [subject, reference].entries()) {
    const which = k === 0 ? "subject" : "reference";
    for (const after of [0, roots.length]) {
      const kept = JSON.stringify(chains[k].context(i, after));
      const alone = JSON.stringify(new KeyChains(keyLog(t, false)).context(i, after));
      if (kept !== alone) {
        failures.push(
          `step ${step}: ABC ${i}'s key context after ${after} is not the one taken from nothing (${which})\n${kept}\n----\n${alone}`,
        );
        return;
      }

      const context: string = t.domainContext(i, after);
      const second = context.indexOf("\n", context.indexOf("\n") + 1);
      const appDomain = Number(decoder.decode(t.domainKeyHeaderBytes(i)).split("\n")[2]);
      const log = decoder.decode(t.domainKeyLogBytes(appDomain, after, 0, -1, 64, 0));
      if (log.replace(/\n[#$]\d+/g, "") !== (second < 0 ? "" : context.slice(second))) {
        failures.push(
          `step ${step}: ABC ${i}'s key log after ${after} is not its context's (${which})`,
        );
        return;
      }
    }
  }

  // Alike where the reference's context is the third instance's, the ABCs' indices aside.
  // biome-ignore lint/suspicious/noExplicitAny: the test build's exports are typed by their signatures alone
  const placed = (t: any, c: KeyChains, j: number, after: number) => {
    const context: string = t.domainContext(j, after);
    const key = c.context(j, after);
    return [
      context.slice(context.indexOf("\n")),
      JSON.stringify(key && { ...key, abcs: key.abcs.length }),
    ];
  };
  for (const after of [0, roots.length]) {
    const [context, key] = placed(reference, chains[1], i, after);
    const [thereContext, thereKey] = placed(elsewhere, elsewhereChains, thereAbc[i], after);
    if (context !== thereContext) {
      continue;
    }

    alike++;
    if (key !== thereKey) {
      failures.push(
        `step ${step}: ABC ${i}'s key after ${after} depends on ABCs it does not see\n${key}\n----\n${thereKey}`,
      );
      return;
    }
  }
}

/** Compare module, entries and methods compiled alone of ABC `i` in both. */
function compare(step: number, i: number): void {
  counts.compiles++;
  // Now and then an ABC in the third instance's own domain just before the key, which settles
  // nothing the ABC's domain sees.
  if (below(2) === 0 && elsewhere.domainAdd(pick(pool), false, aside) === 0) {
    thereAbcs++;
  }

  keys(step, i);
  const joined = hashes.join("\n");
  const a: string = subject.domainModule(joined, i, true);
  const b: string = reference.domainModule(joined, i, true);
  elsewhere.domainModule("", thereAbc[i], true);
  if (a !== b) {
    const at = [...a].findIndex((c, k) => c !== b[k]);
    failures.push(
      `step ${step}: ABC ${i}'s module differs\n${where(a, at)}\n----\n${where(b, at)}`,
    );
    return;
  }

  // What its classes' slots resolved to, which only code elsewhere that
  // reads them would show.
  for (let c = 0; ; c++) {
    const types: string = subject.domainSlotTypes(i, c);
    elsewhere.domainSlotTypes(thereAbc[i], c);
    if (types !== reference.domainSlotTypes(i, c)) {
      failures.push(`step ${step}: ABC ${i}'s class ${c} has slots of other types`);
      return;
    }

    if (types === "none") {
      break;
    }
  }

  const entries: string = subject.domainModuleEntries();
  if (entries !== reference.domainModuleEntries()) {
    failures.push(`step ${step}: ABC ${i}'s entries differ`);
    return;
  }

  const bodies = entries
    .split("\u0002")
    .map((e) => e.split("\u0001")[0])
    .filter((e) => e)
    .join(",");
  if (bodies) {
    elsewhere.domainEmitEach(bodies, false, thereAbc[i]);
  }

  if (
    bodies &&
    subject.domainEmitEach(bodies, below(2) === 0, i) !== reference.domainEmitEach(bodies, false, i)
  ) {
    failures.push(`step ${step}: ABC ${i}'s methods compiled alone differ`);
  }
}

/** A part budget picked at random, from a body's worth to one part for all, which a rebuild takes as it starts. */
const budget = () => pick([1, 64, 4096, 1 << 20, 0]);

/** The rebuild the subject started a part at a time, to its end: 1 if done, -1 if it failed. */
function stepRebuild(): number {
  let stepped = subject.domainRebuildStep();
  while (stepped === 0) {
    stepped = subject.domainRebuildStep();
  }

  subject.domainPartBudget(0);
  return stepped;
}

/** Start a rebuild in the subject with `start` under a part budget picked at random. */
function begun<T>(start: () => T): T {
  subject.domainPartBudget(budget());
  return start();
}

/**
 * The subject's domain, as it saves it, rebuilt in a new instance from its
 * live ABCs' bytes, which then takes its place, as the wrapper's compact
 * does: 1 if done, -1 if it failed.
 */
async function moved(): Promise<number> {
  const next = await loadTesting(TESTED);
  const out = (address: number) =>
    new Uint8Array(current.memory.buffer, address, current.outputLength()).slice();
  next.domainPartBudget(budget());
  if (!next.domainLoad(out(current.domainSaveBytes()))) {
    return -1;
  }

  for (let i = 0; i < hashes.length; i++) {
    const at = current.domainSavedAbcBytes(i);
    if (at !== 0 && next.domainLoadAbc(i, out(at)) !== 0) {
      return -1;
    }
  }

  if (!next.domainLoadRebuild()) {
    return -1;
  }

  const was = current;
  current = next;
  const stepped = stepRebuild();
  if (stepped < 0) {
    current = was;
  }

  was.domainPartBudget(0);
  return stepped;
}

/**
 * Evicted domain `d` revived, with its evicted ancestors, in a new instance
 * as the subject saves its domain, by the load there (domainLoadRevive),
 * given their ABCs' bytes with the live ones', and rebuilt there once; the
 * new instance then takes the subject's place, which never revived it: 1
 * if done, -1 if it failed.
 */
async function movedReviving(d: number): Promise<number> {
  const chain = new Set<number>();
  for (let x = d; x > 0 && state(x) === 1; x = parent[x]) {
    chain.add(x);
  }

  const next = await loadTesting(TESTED);
  const out = (address: number) =>
    new Uint8Array(current.memory.buffer, address, current.outputLength()).slice();
  next.domainPartBudget(budget());
  if (!next.domainLoad(out(current.domainSaveBytes())) || next.domainLoadRevive(d) !== 0) {
    return -1;
  }

  for (let i = 0; i < hashes.length; i++) {
    const at = current.domainSavedAbcBytes(i);
    const given = at !== 0 ? out(at) : chain.has(abcDomain[i]) ? bytes[i] : null;
    if (given && next.domainLoadAbc(i, given) !== 0) {
      return -1;
    }
  }

  if (!next.domainLoadRebuild()) {
    return -1;
  }

  const was = current;
  current = next;
  const stepped = stepRebuild();
  if (stepped < 0) {
    current = was;
  }

  was.domainPartBudget(0);
  return stepped;
}

/**
 * Revive evicted domain `d` in the subject with its evicted ancestors, given
 * their ABCs if asked, by a rebuild in one call, a part at a time, or in a
 * new instance after the subject started it; or by a new instance's load.
 */
async function revive(step: number, d: number): Promise<void> {
  const way = below(4);
  if (way === 3) {
    if (subject.domainReviveNeeds(d) < 0 || (await movedReviving(d)) < 0) {
      failures.push(`step ${step}: domain ${d} was not revived by a move`);
    }

    counts.revivals++;
    return;
  }

  const once = async () => {
    const revived = begun(() => subject.domainRevive(d, way > 0));
    if (revived !== 2) {
      subject.domainPartBudget(0);
      return revived;
    }

    return way === 1 ? stepRebuild() : await moved();
  };
  let revived = await once();
  if (revived < 0) {
    for (let i = 0; i < hashes.length; i++) {
      if (state(abcDomain[i]) === 1 && subject.domainRestore(i, bytes[i]) !== 0) {
        failures.push(`step ${step}: ABC ${i} was not restored`);
      }
    }

    revived = await once();
  }

  if (revived < 0) {
    failures.push(`step ${step}: domain ${d} was not revived`);
  }

  counts.revivals++;
}

/**
 * The pattern a rebuild once got wrong: a domain below the root has an A
 * and a B whose slot is typed A, and B resolves; then an ancestor gets an
 * A of its own, which a lookup from the domain now finds first. B's slot
 * must keep the A it resolved to, in a rebuild too.
 */
function shadow(step: number): void {
  const below0 = live().filter((d) => d > 0);
  if (!below0.length) {
    return;
  }

  const d = pick(below0);
  const add = (abc: Uint8Array, to: number) => {
    if (added(abc, to)) {
      hashes.push(`h${hashes.length}`);
      bytes.push(abc);
      abcDomain.push(to);
    }
  };
  add(colliding[0], d);
  add(pick([colliding[3], colliding[4]]), d);
  compare(step, hashes.length - 1);
  add(colliding[1], parent[d]);
}

const started = Date.now();
let step = 0;
for (; step < steps && failures.length === 0; step++) {
  const op = below(100);
  if (op < 12) {
    const p = pick(live());
    const d = both((t) => t.domainChild(p));
    if (elsewhere.domainChild(there(p)) !== there(d)) {
      throw new Error("the third instance numbered a domain otherwise");
    }

    parent.push(p);
  } else if (op < 40) {
    const d = pick(live());
    const abc = pick(pool);
    // Now and then an ABC first in the third instance's own domain, which no other sees.
    if (below(3) === 0 && elsewhere.domainAdd(pick(pool), false, aside) === 0) {
      thereAbcs++;
    }

    if (added(abc, d)) {
      hashes.push(`h${hashes.length}`);
      bytes.push(abc);
      abcDomain.push(d);
    }
  } else if (op < 60) {
    const compilable = hashes
      .map((_, i) => i)
      .filter((i) => i >= roots.length && state(abcDomain[i]) === 0);
    if (compilable.length) {
      compare(step, pick(compilable));
    }
  } else if (op < 66) {
    const droppable = live().filter((d) => d > 0);
    if (droppable.length) {
      subject.domainDrop(pick(droppable));
      counts.drops++;
    }
  } else if (op < 78) {
    const evictable = live().filter((d) => d > 0);
    if (evictable.length) {
      subject.domainEvict(pick(evictable));
      counts.evictions++;
    }
  } else if (op < 88) {
    const evicted = parent.map((_, d) => d).filter((d) => state(d) === 1);
    if (evicted.length) {
      await revive(step, pick(evicted));
    }
  } else if (op < 90) {
    shadow(step);
  } else if (op < 93) {
    // In one call, a part at a time, which a rebuild left part way leaves
    // as it was, or in a new instance.
    const way = below(4);
    if (way === 2) {
      subject.domainPartBudget(1);
      subject.domainRebuild(true);
      subject.domainRebuildStep();
      subject.domainPartBudget(0);
      // Evicting the root does nothing, but leave what is under way.
      subject.domainEvict(0);
    }

    const done =
      way === 3
        ? (await moved()) > 0
        : way === 1
          ? begun(() => subject.domainRebuild(true)) && stepRebuild() > 0
          : subject.domainRebuild();
    if (done) {
      counts.rebuilds++;
    } else {
      failures.push(`step ${step}: a rebuild failed`);
    }
  } else {
    // A live domain finds a name of a made-up ABC its chain has, which may
    // not be the first from the root down.
    const d = pick(live());
    const chain: number[] = [];
    for (let x = d; x >= 0; x = parent[x]) {
      chain.push(x);
    }

    const found = hashes
      .map((_, i) => i)
      .filter((i) => chain.includes(abcDomain[i]) && defines.has(bytes[i]));
    if (found.length) {
      const i = pick(found);
      const name = pick(defines.get(bytes[i]) ?? []);
      const asType = below(2) === 0;
      for (const t of [subject, reference]) {
        t.domainFound(d, 0, "", name, i, asType);
      }

      elsewhere.domainFound(there(d), 0, "", name, thereAbc[i], asType);

      counts.findings++;
    }
  }
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
const summary = `${step} steps (seed ${seed}), ${hashes.length} ABCs in ${parent.length} domains, ${counts.compiles} compiled, ${counts.drops} drops, ${counts.evictions} evictions, ${counts.revivals} revivals, ${counts.rebuilds} rebuilds, ${counts.findings} findings, ${alike} keys alike in another history`;
if (failures.length) {
  console.log(failures.join("\n"));
  console.log(`domains: failed after ${summary} (${seconds} s)`);
  process.exit(1);
}

console.log(`domains: ${summary}, all alike (${seconds} s)`);
