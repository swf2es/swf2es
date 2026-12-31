// Fuzzes the host's path through stepped revivals (Codegen.reviveDomain
// with stepped, packages/codegen/src/revivals.ts): A, a compiler large enough
// that a revival needing a rebuild is left to a move, is driven as the
// player drives it, asking for revivals of nested chains of evicted
// domains, asking again after each part of a move with the chain's bytes
// as they are then, compacting a part at a time, evicting, dropping,
// adding and compiling meanwhile, now and then a panic recovered from or
// a revival finished at once; B, the reference, never compacts and
// revives in place the moment A's revival lands. Every domain's liveness,
// and every live ABC's module, must be B's, and no move may be refused.
// Each seed gives a move's spare parts of its own size, down to a body a
// part, and bodies from a length of its own verified across parts, down
// to every body an instruction a part, so that the verifications its
// rebuild and catch-up do are cut anywhere, mid-body too; and now and
// then the spare panics in a part that has a body under way, which gives
// the move up, the host going on as before. Half of compactStep's slices
// have no time; the rest a few milliseconds, a millisecond a part, past
// which a move's rebuild goes on to its floor and a catch-up outrun long
// to its overrun.
//
//   node tests/fuzz/stepped.ts [seeds, 3] [first seed, 1] [steps, 200]
//   (VERBOSE=1)
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const TREE = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
const { createCodegen } = await import(`${TREE}/packages/codegen/dist/index.js`);
const { builtinLibrary, playerglobalLibrary } = await import(
  `${TREE}/packages/player/dist/playerglobal/libraries.js`
);
const { classes, mn, METHOD, SLOT } = await import(`${TREE}/tests/unit/codegen/link-cases.ts`);
const { script } = await import(`${TREE}/tests/unit/codegen/ir-cases.ts`);
const { TESTED, testingModule } = await import(`${TREE}/tests/unit/codegen/testing-module.ts`);

const seeds = Number(process.argv[2] ?? 3);
const first = Number(process.argv[3] ?? 1);
const steps = Number(process.argv[4] ?? 200);
const VERBOSE = process.env.VERBOSE === "1";
const PANIC = new TextEncoder().encode("\0panic");
const NO_TIME = { timeRemaining: () => 0 };
/** A deadline `given` milliseconds long, a millisecond gone each time it is asked, as a part takes. */
const ticking = (given: number) => {
  let elapsed = 0;
  return { timeRemaining: () => given - elapsed++ };
};
// A slice's spare rebuild steps and replays, and the slices that made more
// of either than their time allowed: the floor's and the overrun's.
let sliceSteps = 0;
let sliceReplays = 0;
let floorSlices = 0;
let overrunSlices = 0;

type Codegen = Awaited<ReturnType<typeof createCodegen>>;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let r = rng(1);
// A compaction is wanted, a move, at random while A's compactStep asks;
// never in place, nor by B, which compactStep never asks.
let compacting = false;
// The garbage a part of a move makes, the seed's (0 for the host's own), and
// the parts of verifications catch-up replayed after their first.
const BUDGETS = [0, 1, 64, 4096];
let budget = 0;
let verifyParts = 0;
// The length of code from which a body is verified across parts, the
// seed's (0 for the compiler's own); the rebuild's steps that left a body
// under way; and how many of A's spare's parts with a body under way
// panicked, one in PANIC_Odds. Only A's compactStep calls a spare's parts.
const SPLITS = [0, 1, 64];
let split = 0;
let midBodySteps = 0;
let inCompactStep = false;
const PANIC_Odds = 0.05;
let panicked = 0;
const module = await testingModule(TESTED);
const instantiate = WebAssembly.instantiate;
WebAssembly.instantiate = (async (source: WebAssembly.Module, imports: object) => {
  const instance = await instantiate(source, imports);
  const raw = instance.exports as Record<string, (...args: number[]) => number>;
  raw.domainPartBudget(1 << 16);
  const exports: Record<string, unknown> = { ...instance.exports };
  exports.domainWantsCompact = (want: number) =>
    want === 3 || (want === 2 && compacting && r() < 0.5) ? 1 : 0;
  exports.domainRebuildBudget = (bytes: number) => raw.domainRebuildBudget(budget || bytes);
  raw.domainSplitLength(split);
  const memory = instance.exports.memory as WebAssembly.Memory;
  // A part of A's spare that has a body under way, which now and then panics.
  const panicking = (midBody: boolean) => {
    if (!(inCompactStep && midBody && r() < PANIC_Odds)) {
      return;
    }

    panicked++;
    raw.testingPanic();
  };
  let midBody = false;
  let verifying = false;
  // Whether this instance is a spare rebuilding for a move, which a panic
  // gives up; a rebuild in place, in A's own instance, is recovered from.
  let moving = false;
  exports.domainLoadRebuild = () => {
    moving = inCompactStep;
    return raw.domainLoadRebuild();
  };
  exports.domainRebuildStep = () => {
    sliceSteps += moving && inCompactStep ? 1 : 0;
    panicking(moving && midBody);
    const result = raw.domainRebuildStep();
    moving &&= result === 0;
    const work = new TextDecoder().decode(
      new Uint8Array(memory.buffer, raw.domainRebuildStepWork(), raw.outputLength()),
    );
    midBody = result === 0 && work.endsWith(" 1");
    midBodySteps += midBody ? 1 : 0;
    return result;
  };
  exports.replayEntryStepped = (...args: number[]) => {
    sliceReplays += inCompactStep ? 1 : 0;
    const result = raw.replayEntryStepped(...args);
    verifying = result === 0;
    return result;
  };
  exports.replayEntryStep = () => {
    sliceReplays += inCompactStep ? 1 : 0;
    verifyParts++;
    panicking(verifying);
    const result = raw.replayEntryStep();
    verifying = result === 0;
    return result;
  };
  return { exports };
}) as typeof WebAssembly.instantiate;

function randomAbc(): Uint8Array {
  if (r() < 0.4) {
    return script([0x24, Math.floor(r() * 100), 0x48]);
  }

  const names = ["A", "B", "F"].filter(() => r() < 0.5);
  return classes(
    (names.length ? names : ["A"]).map((name) => ({
      name: mn(name),
      base: mn(r() < 0.3 && name !== "A" ? "A" : "Object"),
      traits: [
        { name: mn("x"), kind: SLOT, index: mn(r() < 0.5 ? "A" : "Object") },
        { name: mn("m"), kind: METHOD },
      ],
    })),
    r() < 0.7,
  );
}

const outcome = <T>(call: () => T): { value?: T; error?: string } => {
  try {
    return { value: call() };
  } catch (error) {
    return { error: (error as Error).message.replace(/\d+/g, "#").slice(0, 80) };
  }
};

async function run(
  seed: number,
): Promise<{ moves: number; revived: number; stepped: number; panicked: number }> {
  r = rng(seed);
  budget = BUDGETS[seed % BUDGETS.length];
  split = SPLITS[Math.floor(seed / BUDGETS.length) % SPLITS.length];
  panicked = 0;
  const below = (n: number) => Math.floor(r() * n);
  const pick = <T>(list: T[]) => list[below(list.length)];
  const a: Codegen = await createCodegen(module);
  const b: Codegen = await createCodegen(module);
  const say = (line: string) => {
    if (VERBOSE) {
      console.log(`${seed}: ${line}`);
    }
  };

  // The model: domains, kept 1 holding the weight, never let go of; ABCs,
  // the heavy ones never compiled.
  const domains: { parent: number; state: number }[] = [{ parent: -1, state: 0 }];
  const abcs: { domain: number; bytes: Uint8Array; heavy: boolean }[] = [];
  const hashes = () => abcs.map((_, i) => `h${i}`);
  const each = (call: (g: Codegen) => unknown) => {
    const results = [a, b].map((g) => outcome(() => call(g)));
    assert.deepEqual(results[0], results[1]);
    return results[1].value;
  };
  for (const [bytes, domain] of [
    [builtinLibrary, 0],
    [playerglobalLibrary, 0],
    [playerglobalLibrary, 1],
    [playerglobalLibrary, 1],
  ] as const) {
    if (domain === 1 && domains.length === 1) {
      each((g) => g.childDomain(0));
      domains.push({ parent: 0, state: 0 });
    }

    assert.equal(
      each((g) => g.add(bytes, true, domain)),
      0,
    );
    abcs.push({ domain, bytes, heavy: true });
  }

  assert.ok(a.usage().live > 4 << 20, `live ${a.usage().live}`);
  // The domains A was asked to revive and has not yet, as links wait for them.
  const waiting = new Set<number>();
  let stepped = 0;
  let revived = 0;
  const chainOf = (d: number) => {
    const chain = new Set<number>();
    for (let p = d; p > 0 && domains[p].state === 1; p = domains[p].parent) {
      chain.add(p);
    }

    return chain;
  };
  const bytesOf = (d: number) => {
    const chain = chainOf(d);
    return new Map(
      abcs
        .map((abc, i) => [i, abc] as const)
        .filter(([, abc]) => chain.has(abc.domain))
        .map(([i, abc]) => [i, abc.bytes] as const),
    );
  };
  const mark = () => {
    for (let k = 0; k < domains.length; k++) {
      const live = b.isLive(k);
      if (domains[k].state !== 2) {
        domains[k].state = live ? 0 : 1;
      }
    }
  };
  // B revives `d` as A did: the domains then live must be alike.
  const landed = (d: number, why: string) => {
    say(`revived ${d} (${why})`);
    revived++;
    waiting.delete(d);
    assert.equal(b.reviveDomain(d, bytesOf(d)), true, `B revives ${d}`);
    mark();
  };
  // Each revival waiting asked again, as the link waiting for it does once told.
  const askAgain = (inPlace: boolean) => {
    for (const d of [...waiting]) {
      // Dropped, or revived with another's chain.
      if (domains[d].state !== 1) {
        waiting.delete(d);
      } else if (a.isLive(d)) {
        landed(d, "by a move");
      } else if (a.reviveDomain(d, bytesOf(d), !inPlace)) {
        landed(d, inPlace ? "in place" : "asked again");
      }
    }
  };
  const check = (what: string) => {
    askAgain(false);
    for (let d = 0; d < domains.length; d++) {
      assert.equal(a.isLive(d), b.isLive(d), `${what}: domain ${d} live`);
    }

    for (let i = 0; i < abcs.length; i++) {
      if (!abcs[i].heavy && domains[abcs[i].domain].state === 0 && r() < 0.3) {
        const results = [a, b].map((g) => outcome(() => g.compileModule(hashes(), i)));
        assert.deepEqual(results[0], results[1], `${what}: module ${i}`);
      }
    }
  };

  for (let step = 0; step < steps; step++) {
    const at = `seed ${seed} step ${step}`;
    const x = r();
    const live = domains.map((d, i) => (d.state === 0 ? i : -1)).filter((i) => i >= 0);
    const letGo = domains.map((d, i) => (i > 1 && d.state !== 2 ? i : -1)).filter((i) => i >= 0);
    if (x < 0.2) {
      const others = live.filter((d) => d > 1);
      const domain = others.length && r() < 0.8 ? pick(others) : 0;
      const bytes = randomAbc();
      const error = each((g) => g.add(bytes, false, domain));
      say(`add to ${domain} -> ${error}`);
      if (error === 0) {
        abcs.push({ domain, bytes, heavy: false });
        each((g) => g.compileModule(hashes(), abcs.length - 1));
      }
    } else if (x < 0.3) {
      const parent = pick(live.filter((d) => d !== 1));
      const made = each((g) => g.childDomain(parent)) as number;
      assert.equal(made, domains.length);
      domains.push({ parent, state: 0 });
      say(`child ${made} of ${parent}`);
    } else if (x < 0.42 && letGo.length) {
      const d = pick(letGo);
      each((g) => g.evictDomain(d));
      mark();
      say(`evict ${d}`);
    } else if (x < 0.46 && letGo.length) {
      const d = pick(letGo);
      each((g) => g.dropDomain(d));
      for (let k = 0; k < domains.length; k++) {
        if (chainHas(domains, k, d)) {
          domains[k].state = 2;
        }
      }

      say(`drop ${d}`);
    } else if (x < 0.54) {
      const evicted = domains.map((dd, i) => (dd.state === 1 ? i : -1)).filter((i) => i >= 0);
      if (!evicted.length) {
        continue;
      }

      const d = pick(evicted);
      const result = outcome(() => a.reviveDomain(d, bytesOf(d), true));
      say(`revive ${d} -> ${JSON.stringify(result)}`);
      if (result.error !== undefined) {
        assert.deepEqual(outcome(() => b.reviveDomain(d, bytesOf(d))).error, result.error, at);
      } else if (result.value) {
        landed(d, "at once");
      } else {
        stepped++;
        waiting.add(d);
      }
    } else if (x < 0.85) {
      // Parts of A's move, each followed by the waiting links asking again.
      compacting = true;
      const parts = 1 + below(24);
      for (let k = 0; k < parts; k++) {
        inCompactStep = true;
        sliceSteps = 0;
        sliceReplays = 0;
        const given = r() < 0.5 ? 0 : 0.5 + below(6);
        let progress: string;
        try {
          progress = a.compactStep(given ? ticking(given) : NO_TIME);
        } finally {
          inCompactStep = false;
        }

        // A part each millisecond given, one more as the deadline is asked after a part.
        floorSlices += sliceSteps > Math.ceil(given) + 1 ? 1 : 0;
        overrunSlices += sliceReplays > Math.ceil(given) + 1 ? 1 : 0;
        say(`compactStep -> ${progress} ${JSON.stringify(a.usage().moves)}`);
        askAgain(false);
        if (progress === "none") {
          break;
        }
      }

      compacting = false;
      // A spare, which compactStep asks for, made between steps.
      await new Promise((resolve) => setImmediate(resolve));
    } else if (x < 0.88) {
      // A link that waited too long, or in a hidden page, has the rest made at once.
      askAgain(true);
    } else if (x < 0.9) {
      const where = pick(live);
      assert.equal(a.add(PANIC, false, where), 1107, at);
      say(`panic in ${where}`);
    } else {
      check(at);
    }

    assert.equal(a.usage().moves.aborted.refused, 0, `${at}: a move was refused`);
  }

  askAgain(true);
  assert.equal(waiting.size, 0, "every revival landed");
  check(`seed ${seed} at the end`);
  for (let i = 0; i < abcs.length; i++) {
    if (!abcs[i].heavy && domains[abcs[i].domain].state === 0) {
      const results = [a, b].map((g) => outcome(() => g.compileModule(hashes(), i)));
      assert.deepEqual(results[0], results[1], `seed ${seed}: final module ${i}`);
    }
  }

  const moves = a.usage().moves;
  // A move given up only by a panic injected into its spare.
  assert.deepEqual(
    [moves.aborted.spare, moves.aborted.refused, moves.aborted.unjournaled],
    [panicked, 0, 0],
  );
  return { moves: moves.revived, revived, stepped, panicked };
}

/** Whether domain `k` is `d` or under it. */
function chainHas(domains: { parent: number }[], k: number, d: number): boolean {
  for (let p = k; p >= 0; p = domains[p].parent) {
    if (p === d) {
      return true;
    }
  }

  return false;
}

let failures = 0;
const total = { moves: 0, revived: 0, stepped: 0, panicked: 0 };
for (let seed = first; seed < first + seeds; seed++) {
  try {
    const counts = await run(seed);
    total.moves += counts.moves;
    total.revived += counts.revived;
    total.stepped += counts.stepped;
    total.panicked += counts.panicked;
  } catch (error) {
    failures++;
    console.log(`FAIL seed ${seed}: ${(error as Error).message.slice(0, 3000)}`);
  }
}

console.log(
  `stepped: ${seeds} seeds from ${first}, ${steps} steps each: ${total.revived} revivals, ` +
    `${total.stepped} left to a move, ${total.moves} made by one, ` +
    `${verifyParts} parts of verifications replayed, ${midBodySteps} rebuild steps ended ` +
    `mid-body, ${total.panicked} panics mid-body, ${floorSlices} slices to the rebuild's floor, ` +
    `${overrunSlices} past their deadline catching up, ${failures} failures`,
);
if (
  failures > 0 ||
  total.moves === 0 ||
  (seeds >= BUDGETS.length && verifyParts === 0) ||
  (seeds >= BUDGETS.length * SPLITS.length && midBodySteps === 0)
) {
  process.exitCode = 1;
}
