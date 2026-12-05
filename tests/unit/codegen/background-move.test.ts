// Codegen.compactStep's move a part at a time (packages/codegen/src/index.ts):
// the host's calls go on meanwhile and are replayed into the spare, which
// then takes the old instance's place; any failure of the spare, and any
// call that leaves it unable to catch up, gives the move up and leaves the
// domain as it was. Every module is the one a compiler that never
// compacted writes.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Codegen,
  type CompactDeadline,
  createCodegen,
} from "../../../packages/codegen/dist/index.js";
import {
  builtinLibrary,
  playerglobalLibrary,
} from "../../../packages/player/dist/playerglobal/libraries.js";
import { script } from "./ir-cases.ts";
import { linkAbcs } from "./link-abc.ts";
import { testingModule } from "./testing-module.ts";

const module = await testingModule("testing");
const PANIC = new TextEncoder().encode("\0panic");
const NO_TIME = { timeRemaining: () => 0 };

type Fault = {
  /** The instance, by the order they were made in: 0 the first, 1 the first spare. */
  instance: number;
  name: string;
  kind: "panic" | "oom" | "refuse";
  /** Calls of `name` to let by first. */
  skip: number;
  /** Only once the rebuild's last step left a body's verification under way. */
  midBody?: boolean;
};

/**
 * Instances of the test build with a small part budget, so that a rebuild
 * takes many steps; compaction wanted as `want` says, a move (with a spare
 * made ahead), in place, or neither; a move's parts made `budget` bytes of
 * garbage where it is set, 1 for a body a part when catch-up replays a
 * compile's verification; bodies from `split` bytes of code long verified
 * across parts where it is set, 1 for every body; and `fault` injected once.
 */
function instrument(t: { mock: { method: typeof import("node:test").mock.method } }) {
  const state = {
    want: "move" as "move" | "in place" | "no",
    fault: null as Fault | null,
    made: 0,
    /** Calls of domainCompact, a rebuild in place begun. */
    inPlace: 0,
    /** Calls of domainLoadAbc, a move's ABCs given to its spare. */
    loadedAbcs: 0,
    budget: null as number | null,
    split: null as number | null,
    /** Whether the rebuild's last step left a body's verification under way, and how many did. */
    midBody: false,
    midBodySteps: 0,
    /** Parts of verifications catch-up replayed after their first (replayEntryStep). */
    verifyParts: 0,
    /** Whether the spare has a verification under way. */
    verifying: false,
    /** Calls made of a spare's exports that do a move's parts. */
    spareCalls: 0,
    /** Calls of a spare's domainRebuildStep. */
    rebuildSteps: 0,
    /** spareCalls as of a spare's last domainAdd, that call counted. */
    spareAddAt: 0,
    /** Entries replayed into the newest instance, a move's spare while one is under way. */
    spareReplays: 0,
  };
  t.mock.method(WebAssembly, "instantiate", async (module: WebAssembly.Module, imports: object) => {
    const instance = new WebAssembly.Instance(module, imports);
    // biome-ignore lint/suspicious/noExplicitAny: the test build's raw exports
    const raw = instance.exports as any;
    raw.domainPartBudget(4096);
    const n = state.made++;
    let oom = false;
    // biome-ignore lint/suspicious/noExplicitAny: as above
    const exports: any = { ...raw };
    exports.domainWantsCompact = (want: number) =>
      want === 3 || (want === 2 && state.want === "move") || (want < 2 && state.want === "in place")
        ? 1
        : 0;
    exports.codegenError = () => {
      if (oom) {
        oom = false;
        return 1;
      }

      return raw.codegenError();
    };
    exports.domainCompact = (...args: number[]) => {
      state.inPlace++;
      return raw.domainCompact(...args);
    };
    exports.domainRebuildBudget = (bytes: number) => raw.domainRebuildBudget(state.budget ?? bytes);
    for (const name of [
      "domainLoad",
      "domainLoadAbc",
      "domainLoadRebuild",
      "domainRebuildStep",
      "domainAdd",
      "domainRevive",
      "domainRestore",
      "replayEntry",
      "replayEntryStepped",
      "replayEntryStep",
      "journalBytes",
    ]) {
      exports[name] = (...args: number[]) => {
        raw.domainSplitLength(state.split ?? 0);
        state.loadedAbcs += name === "domainLoadAbc" ? 1 : 0;
        state.spareCalls += n === 0 ? 0 : 1;
        state.spareAddAt = n !== 0 && name === "domainAdd" ? state.spareCalls : state.spareAddAt;
        const fault = state.fault;
        if (
          fault &&
          fault.instance === n &&
          fault.name === name &&
          (!fault.midBody || state.midBody) &&
          fault.skip-- <= 0
        ) {
          state.fault = null;
          switch (fault.kind) {
            case "panic":
              raw.testingPanic();
              break;
            case "oom":
              oom = true;
              break;
            case "refuse":
              return name === "domainRebuildStep" || name.startsWith("replayEntryStep") ? -1 : 0;
          }
        }

        const result = raw[name](...args);
        state.rebuildSteps += n !== 0 && name === "domainRebuildStep" ? 1 : 0;
        const replay = name === "domainAdd" || name.startsWith("replayEntry");
        state.spareReplays += n === state.made - 1 && replay ? 1 : 0;
        if (name === "domainRebuildStep") {
          const work = Buffer.from(
            raw.memory.buffer,
            raw.domainRebuildStepWork(),
            raw.outputLength(),
          ).toString("latin1");
          state.midBody = result === 0 && work.endsWith(" 1");
          state.midBodySteps += state.midBody ? 1 : 0;
        }

        if (name.startsWith("replayEntryStep")) {
          state.verifyParts += name === "replayEntryStep" ? 1 : 0;
          state.verifying = result === 0;
        }

        return result;
      };
    }

    return { exports };
  });
  return state;
}

/** A domain with live ABCs, one evicted child, and enough dropped to be worth compacting. */
function setUp(c: Codegen) {
  const abc = linkAbcs();
  c.reset();
  assert.equal(c.add(builtinLibrary, true), 0);
  // Compiled, so that a rebuild verifies and resolves for it again, a part at a time.
  c.compileModule([], 0);
  const kept = c.childDomain(0);
  assert.equal(c.add(abc.builtin, false, kept), 0);
  assert.equal(c.add(abc.user, false, kept), 0);
  c.compileModule([], 1);
  c.compileModule([], 2);
  const evicted = c.childDomain(0);
  assert.equal(c.add(script([0x24, 7, 0x48]), false, evicted), 0);
  c.compileModule([], 3);
  c.evictDomain(evicted);
  for (let i = 0; i < 6; i++) {
    const transient = c.childDomain(0);
    assert.equal(c.add(builtinLibrary, true, transient), 0);
    c.dropDomain(transient);
  }

  return { kept, evicted, added: 10 };
}

type Domain = ReturnType<typeof setUp>;

/**
 * The calls a host makes, the `i`th of them: loads into new children and
 * compiles, findings, evictions, revivals of the child evicted before
 * the move and of later ones, and drops.
 */
function call(c: Codegen, d: Domain & { made: number[] }, i: number): void {
  switch (i % 7) {
    case 0: {
      const child = c.childDomain(i % 14 === 0 ? 0 : d.kept);
      d.made.push(child);
      assert.equal(c.add(script([0x24, i & 0x7f, 0x48]), false, child), 0);
      c.compileModule([], d.added++);
      break;
    }
    case 1:
      c.found({ domain: d.kept, nsKind: 0, uri: "", name: "A", abc: 1, asType: true });
      break;
    case 2:
      if (c.isLive(d.evicted)) {
        c.evictDomain(d.evicted);
      } else {
        c.reviveDomain(d.evicted, new Map([[3, script([0x24, 7, 0x48])]]));
      }
      break;
    case 3: {
      const child = c.childDomain(d.kept);
      assert.equal(c.add(linkAbcs().user, false, child), 0);
      c.compileModule([], d.added++);
      d.made.push(child);
      break;
    }
    case 4:
      if (d.made.length > 1) {
        c.evictDomain(d.made[d.made.length - 2]);
      }
      break;
    case 5:
      if (d.made.length > 2) {
        c.dropDomain(d.made.splice(0, 1)[0]);
      }
      break;
    case 6:
      c.compileModule([], 2);
      break;
  }
}

/** What every ABC compiles to, and its context, or why it does not. */
function outcome(c: Codegen, added: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < added; i++) {
    try {
      out.push(`${c.compileModule([], i)}\n${JSON.stringify(c.context(i))}`);
    } catch (error) {
      out.push(`threw ${(error as Error).message}`);
    }
  }

  return out;
}

/** The same calls on a compiler that never compacts, after heavy's first if `heavied`. */
async function twin(calls: number, heavied = false) {
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  if (heavied) {
    heavy(c, d);
  }

  for (let i = 0; i < calls; i++) {
    call(c, d, i);
  }

  return outcome(c, d.added);
}

/** What usage().moves.aborted is with no move given up. */
const NO_ABORTS = { spare: 0, refused: 0, unjournaled: 0, superseded: 0 };

/**
 * compactStep with no time until the move under way is done or given up:
 * what it ended with. Synchronous, so it never lets a spare be made: a
 * test whose move is superseded, or that waits for a spare, awaits
 * startMove first, and one that does not fails here rather than spin.
 */
function finish(c: Codegen): string {
  let progress = "moving";
  for (let parts = 0; progress === "moving"; parts++) {
    assert.ok(parts < 100_000, "finish spun: the move waits for a spare, which startMove awaits");
    progress = c.compactStep(NO_TIME);
  }

  return progress;
}

/** A spare made: instantiating is asynchronous. */
const spareMade = () => new Promise((resolve) => setImmediate(resolve));

/** compactStep with no time, a part a call, until a move has started: what that call gave. */
async function startMove(c: Codegen): Promise<string> {
  const started = c.usage().moves.started;
  for (let tries = 0; tries < 10; tries++) {
    const progress = c.compactStep(NO_TIME);
    if (c.usage().moves.started > started) {
      return progress;
    }

    await spareMade();
  }

  assert.fail("no move started");
}

for (const every of [1, 5, 10]) {
  test(`calls made every ${every} parts of a move are replayed into the spare`, async (t) => {
    const state = instrument(t);
    const c = await createCodegen(module);
    const d = { ...setUp(c), made: [] as number[] };
    await startMove(c);
    let calls = 0;
    let parts = 0;
    let progress = "moving";
    while (progress === "moving") {
      progress = c.compactStep(NO_TIME);
      if (++parts % every === 0 && calls < 60) {
        call(c, d, calls++);
      }
    }

    assert.equal(progress, "done");
    const usage = c.usage();
    assert.equal(usage.moves.completed, 1);
    assert.equal(usage.failedMoves, 0);
    assert.ok(calls > 0, "calls were made during the move");
    state.want = "no";
    // The new instance goes on, and recovers from its checkpoint, the
    // snapshot, and the calls since, revivals that rebuild included.
    for (; calls < 70; calls++) {
      call(c, d, calls);
    }

    assert.equal(c.add(PANIC), 1107);
    assert.deepEqual(outcome(c, d.added), await twin(calls));
  });
}

test("many moves in turn, each swap compiling as a compiler that never compacted", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  const e = { ...setUp(twinned), made: [] as number[] };
  let calls = 0;
  for (let moved = 1; moved <= 6; moved++) {
    let progress = await startMove(c);
    const replayed = state.spareReplays;
    let slices = 0;
    let caughtUp = 0;
    while (progress === "moving") {
      progress = c.compactStep(ticking());
      // Calls every few slices, in every phase, catch-up's included, and some between moves.
      if (++slices % (moved + 1) === 0) {
        caughtUp += state.spareReplays > replayed ? 1 : 0;
        call(c, d, calls);
        call(twinned, e, calls++);
      }
    }

    assert.equal(progress, "done", `move ${moved}`);
    assert.ok(caughtUp > 0, `move ${moved}: no calls once the spare replayed`);
    assert.equal(c.usage().moves.completed, moved);
    assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added), `after move ${moved}`);
    for (let k = 0; k < 3; k++) {
      call(c, d, calls);
      call(twinned, e, calls++);
    }
  }

  // The last move's checkpoint and journal recover the domain.
  assert.equal(c.add(PANIC), 1107);
  assert.equal(twinned.add(PANIC), 1107);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

/**
 * A deadline whose time runs out a millisecond each time it is asked, as
 * the parts of a slice take time: compactStep asks once at its start and
 * once after each part.
 */
function ticking() {
  let elapsed = 0;
  return { timeRemaining: () => -elapsed++ };
}

/**
 * A deadline as ticking's, but `given` milliseconds long and stopping at 0, as an IdleDeadline
 * does: it never tells how far past its end a slice went.
 */
function clamped(given: number) {
  let elapsed = 0;
  return { timeRemaining: () => Math.max(0, given - elapsed++) };
}

/** How many parts a slice that catches up long may make at most: CATCH_UP_Overrun's milliseconds, one a part. */
const OVERRUN_PARTS = 25;
/** As OVERRUN_PARTS, for a catch-up outrun past twice CATCH_UP_Slices: CATCH_UP_OverrunLate's. */
const OVERRUN_LATE_PARTS = 50;

/** compactStep with `deadline`: its progress, and the calls of the spare it made. */
function sliced(c: Codegen, state: ReturnType<typeof instrument>, deadline: CompactDeadline) {
  const before = state.spareCalls;
  const progress = c.compactStep(deadline);
  return { progress, parts: state.spareCalls - before };
}

test("a move whose catch-up keeps being outrun catches up in slices of its overrun at most", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  let calls = 0;
  let most = 0;
  let progress = "moving";
  while (progress === "moving") {
    const slice = sliced(c, state, ticking());
    progress = slice.progress;
    most = Math.max(most, slice.parts);
    // A call each slice: never caught up in a slice of the host's own, but in slices of
    // CATCH_UP_Overrun, which replay more than a call makes (two a slice outrun them).
    if (calls < 400) {
      call(c, d, calls++);
    }
  }

  assert.equal(progress, "done");
  assert.ok(most <= OVERRUN_PARTS + 1, `${most} parts in a slice`);
  assert.ok(calls < 400, `caught up after ${calls} calls`);
  assert.deepEqual(outcome(c, d.added), await twin(calls));
});

test("a move outrun twice as fast catches up once its slices' overrun grows", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  let calls = 0;
  let most = 0;
  let progress = "moving";
  while (progress === "moving") {
    const slice = sliced(c, state, ticking());
    progress = slice.progress;
    most = Math.max(most, slice.parts);
    // Four calls a slice, more than slices of CATCH_UP_Overrun replay at first: caught up after
    // some 410 calls, once the later slices have replayed more than the calls make.
    for (let k = 0; k < 4 && calls < 800; k++) {
      call(c, d, calls++);
    }
  }

  assert.equal(progress, "done");
  assert.ok(most > OVERRUN_PARTS + 1, `${most} parts in a slice, CATCH_UP_OverrunLate's unused`);
  assert.ok(most <= OVERRUN_LATE_PARTS + 1, `${most} parts in a slice`);
  assert.ok(calls < 800, `caught up after ${calls} calls`);
  assert.deepEqual(outcome(c, d.added), await twin(calls));
});

test("a deadline that stops at 0 ends a catch-up's slices there however long it was outrun", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  let calls = 0;
  let slices = 0;
  let most = 0;
  let progress = "moving";
  while (progress === "moving") {
    const slice = sliced(c, state, clamped(0));
    progress = slice.progress;
    // Past the slices it would overrun in: one part a slice still.
    if (++slices > 3 * 32) {
      most = Math.max(most, slice.parts);
    }

    if (calls < 120) {
      call(c, d, calls++);
    }
  }

  assert.equal(progress, "done");
  assert.ok(slices > 3 * 32, `${slices} slices`);
  assert.ok(most <= 2, `${most} parts in a slice`);
  assert.deepEqual(outcome(c, d.added), await twin(calls));
});

test("a coarse clock, the same across short parts, still catches up a move outrun long", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  let calls = 0;
  let most = 0;
  let progress = "moving";
  while (progress === "moving") {
    // A millisecond each second time it is asked, as a part shorter than a tick reads the same.
    let reads = 0;
    const slice = sliced(c, state, { timeRemaining: () => 0.5 - Math.floor(reads++ / 2) });
    progress = slice.progress;
    most = Math.max(most, slice.parts);
    if (calls < 400) {
      call(c, d, calls++);
    }
  }

  assert.equal(progress, "done");
  assert.ok(most > 2, `${most} parts in a slice`);
  assert.ok(calls < 400, `caught up after ${calls} calls`);
  assert.deepEqual(outcome(c, d.added), await twin(calls));
});

test("a deadline that stays below 0 ends a slice at SLICE_Parts parts", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  heavy(c, d);
  let most = 0;
  let progress = "moving";
  for (let k = 0; k < 400 && progress === "moving"; k++) {
    const slice = sliced(c, state, { timeRemaining: () => -1 });
    progress = slice.progress;
    most = Math.max(most, slice.parts);
  }

  assert.ok(most <= 1000, `${most} parts in a slice`);
});

test("a deadline that falls by less than a part's time a part is not cut at SLICE_Parts parts", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  heavy(c, d);
  let most = 0;
  let progress = "moving";
  for (let k = 0; k < 400 && progress === "moving"; k++) {
    // 20 ms, a microsecond a part, as catch-up replays a compile's log.
    let reads = 0;
    const slice = sliced(c, state, { timeRemaining: () => 20 - reads++ / 1000 });
    progress = slice.progress;
    most = Math.max(most, slice.parts);
  }

  assert.equal(progress, "done");
  assert.ok(most > 1000, `${most} parts in a slice`);
});

// playerglobal's 266 KB, over LARGE_Add, take some 8 ms of a slice's time (ADD_Rate).
for (const [given, own] of [
  [100, false],
  [5, true],
] as const) {
  test(`a large ABC's add, replayed in a slice with ${given} ms, ${own ? "starts" : "shares"} it`, async (t) => {
    const state = instrument(t);
    const c = await createCodegen(module);
    const d = { ...setUp(c), made: [] as number[] };
    await startMove(c);
    // An entry before it, so that the add is not the first part of the catch-up's first slice.
    call(c, d, 1);
    assert.equal(c.add(playerglobalLibrary, true, d.kept), 0);
    d.added++;
    let first: boolean | null = null;
    let progress = "moving";
    for (let k = 0; k < 10_000 && progress === "moving"; k++) {
      const before = state.spareCalls;
      let reads = 0;
      progress = sliced(c, state, { timeRemaining: () => given - reads++ / 100 }).progress;
      if (first === null && state.spareAddAt > before) {
        first = state.spareAddAt === before + 1;
      }
    }

    assert.equal(progress, "done");
    assert.equal(first, own);
    const twinned = await createCodegen(module);
    const e = { ...setUp(twinned), made: [] as number[] };
    call(twinned, e, 1);
    assert.equal(twinned.add(playerglobalLibrary, true, e.kept), 0);
    assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added + 1));
  });
}

test("a move's rebuild goes on until REBUILD_Floor into a slice given time, past its deadline", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  const c = await createCodegen(module);
  setUp(c);
  await startMove(c);
  // A slice of 3.5 ms, a millisecond a part, and one given no time.
  for (const [given, floor] of [
    [3.5, 9],
    [0, 1],
  ]) {
    let most = 0;
    for (let k = 0; k < 20; k++) {
      let elapsed = 0;
      const before = state.rebuildSteps;
      c.compactStep({ timeRemaining: () => given - elapsed++ });
      most = Math.max(most, state.rebuildSteps - before);
    }

    assert.equal(most, floor, `${given} ms given`);
  }

  // One that stops at 0, which tells no time past it: none past it.
  let most = 0;
  for (let k = 0; k < 20; k++) {
    const before = state.rebuildSteps;
    c.compactStep(clamped(3));
    most = Math.max(most, state.rebuildSteps - before);
  }

  assert.equal(most, 3, "3 ms given, stopping at 0");
});

test("a move outrun by large compiles verified a body a part never catches up in one slice", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  const e = { ...setUp(twinned), made: [] as number[] };
  await startMove(c);
  let slices = 0;
  let calls = 0;
  let most = 0;
  let progress = "moving";
  while (progress === "moving") {
    const slice = sliced(c, state, ticking());
    progress = slice.progress;
    most = Math.max(most, slice.parts);
    // Thousands of parts to verify in catch-up, far more than the slices
    // before its overrun get through, and calls all along.
    if (++slices <= 4) {
      heavy(c, d);
      heavy(twinned, e);
    }

    if (calls < 40) {
      call(c, d, calls);
      call(twinned, e, calls++);
    }
  }

  assert.equal(progress, "done");
  assert.ok(state.verifyParts > 1000, `${state.verifyParts} parts`);
  assert.ok(most <= OVERRUN_LATE_PARTS + 1, `${most} parts in a slice`);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

/**
 * A large ABC, builtin, loaded into a new child of the kept domain and
 * compiled: a verification of hundreds of bodies. The child, which call
 * never drops.
 */
function heavy(c: Codegen, d: Domain): number {
  const child = c.childDomain(d.kept);
  assert.equal(c.add(builtinLibrary, true, child), 0);
  c.compileModule([], d.added++);
  return child;
}

/** compactStep with no time, a part a call, until the spare has a verification under way. */
function untilVerifying(c: Codegen, state: ReturnType<typeof instrument>): void {
  for (let parts = 0; !state.verifying; parts++) {
    assert.ok(parts < 100_000, "catch-up verified nothing a part at a time");
    assert.equal(c.compactStep(NO_TIME), "moving");
  }
}

test("a compile's verification, replayed in catch-up a body a part, ends as a compiler that never compacted", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  const e = { ...setUp(twinned), made: [] as number[] };
  let progress = await startMove(c);
  heavy(c, d);
  heavy(twinned, e);
  // Calls while the spare is between two parts of a verification, each
  // compiling more for it to verify in parts after the one under way.
  let calls = 0;
  while (progress === "moving") {
    progress = c.compactStep(NO_TIME);
    if (state.verifying && calls < 20) {
      call(c, d, calls);
      call(twinned, e, calls++);
    }
  }

  assert.equal(progress, "done");
  assert.equal(c.usage().moves.completed, 1);
  assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
  assert.equal(calls, 20);
  assert.ok(state.verifyParts > 300, `${state.verifyParts} parts`);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
  // The move's checkpoint and journal recover the domain.
  assert.equal(c.add(PANIC), 1107);
  assert.equal(twinned.add(PANIC), 1107);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a domain dropped while catch-up verifies its compile a part at a time is dropped after it", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  const e = { ...setUp(twinned), made: [] as number[] };
  await startMove(c);
  const child = heavy(c, d);
  const twinChild = heavy(twinned, e);
  untilVerifying(c, state);
  c.dropDomain(child);
  twinned.dropDomain(twinChild);
  assert.equal(finish(c), "done");
  assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
  assert.equal(c.add(PANIC), 1107);
  assert.equal(twinned.add(PANIC), 1107);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a reset, or a recovery, while catch-up verifies a compile a part at a time supersedes the move", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  heavy(c, d);
  untilVerifying(c, state);
  c.reset();
  assert.equal(c.usage().moves.aborted.superseded, 1);
  const fresh = await createCodegen(module);
  fresh.reset();
  for (const g of [c, fresh]) {
    assert.equal(g.add(builtinLibrary, true), 0);
  }

  assert.equal(c.compileModule([], 0), fresh.compileModule([], 0));

  const r = await createCodegen(module);
  const twinned = await createCodegen(module);
  const f = { ...setUp(r), made: [] as number[] };
  const e = { ...setUp(twinned), made: [] as number[] };
  await startMove(r);
  heavy(r, f);
  heavy(twinned, e);
  untilVerifying(r, state);
  assert.equal(r.add(PANIC), 1107);
  assert.equal(r.usage().moves.aborted.superseded, 1);
  assert.deepEqual(outcome(r, f.added), outcome(twinned, e.added));
});

/** compactStep with no time, a part a call, until the rebuild has a body's verification under way. */
function untilMidBody(c: Codegen, state: ReturnType<typeof instrument>): void {
  for (let parts = 0; !state.midBody; parts++) {
    assert.ok(parts < 100_000, "the rebuild verified no body across parts");
    assert.equal(c.compactStep(NO_TIME), "moving");
  }
}

test("a move whose rebuild and catch-up verify each body across parts ends as a compiler that never compacted", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  state.split = 1;
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  const e = { ...setUp(twinned), made: [] as number[] };
  let progress = await startMove(c);
  heavy(c, d);
  heavy(twinned, e);
  // Calls while a body's verification is under way, in the rebuild and in catch-up.
  let calls = 0;
  while (progress === "moving") {
    progress = c.compactStep(NO_TIME);
    if ((state.midBody || state.verifying) && calls < 30) {
      call(c, d, calls);
      call(twinned, e, calls++);
    }
  }

  assert.equal(progress, "done");
  assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
  assert.equal(calls, 30);
  assert.ok(state.midBodySteps > 1000, `${state.midBodySteps} steps ended mid-body`);
  assert.ok(state.verifyParts > 1000, `${state.verifyParts} parts`);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
  assert.equal(c.add(PANIC), 1107);
  assert.equal(twinned.add(PANIC), 1107);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a reset, a recovery, or a revival in place while the rebuild verifies a body across parts supersedes the move", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  state.split = 1;
  for (const what of ["reset", "recovery", "revival"]) {
    const c = await createCodegen(module);
    const twinned = await createCodegen(module);
    const d = { ...setUp(c), made: [] as number[] };
    const e = { ...setUp(twinned), made: [] as number[] };
    if (what === "revival") {
      // A first move lets go of the evicted child's ABCs, which a revival then links again in place.
      await startMove(c);
      assert.equal(c.compact(), true);
    }

    await startMove(c);
    state.midBody = false;
    untilMidBody(c, state);
    switch (what) {
      case "reset":
        c.reset();
        twinned.reset();
        for (const g of [c, twinned]) {
          assert.equal(g.add(builtinLibrary, true), 0);
        }
        break;
      case "recovery":
        assert.equal(c.add(PANIC), 1107);
        break;
      case "revival":
        call(c, d, 2);
        call(twinned, e, 2);
        break;
    }

    assert.equal(c.usage().moves.aborted.superseded, 1, what);
    assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added), what);
  }
});

for (const kind of ["panic", "oom", "refuse"] as const) {
  test(`a spare's domainRebuildStep that ${kind === "refuse" ? "refuses" : kind === "oom" ? "runs out of memory" : "panics"} with a body's verification under way gives the move up`, async (t) => {
    const state = instrument(t);
    state.budget = 1;
    state.split = 1;
    const c = await createCodegen(module);
    const d = { ...setUp(c), made: [] as number[] };
    state.fault = { instance: 1, name: "domainRebuildStep", kind, skip: 3, midBody: true };
    let progress = await startMove(c);
    let calls = 0;
    while (progress === "moving") {
      progress = c.compactStep(NO_TIME);
      if (state.midBody && calls < 7) {
        call(c, d, calls++);
      }
    }

    assert.equal(progress, "none");
    assert.equal(state.fault, null, "the fault was injected");
    assert.equal(c.usage().moves.aborted[kind === "refuse" ? "refused" : "spare"], 1);
    for (; calls < 60; calls++) {
      call(c, d, calls);
    }

    state.split = null;
    await startMove(c);
    assert.equal(c.compact(), true);
    assert.equal(c.usage().moves.completed, 1);
    assert.deepEqual(outcome(c, d.added), await twin(calls));
  });
}

for (const [name, kind, skip, split] of [
  ["domainLoad", "refuse", 0],
  ["domainLoad", "panic", 0],
  ["domainLoadAbc", "panic", 1],
  ["domainLoadAbc", "oom", 1],
  ["domainRebuildStep", "panic", 20],
  ["domainRebuildStep", "oom", 20],
  ["domainRebuildStep", "refuse", 20],
  ["domainAdd", "panic", 0],
  ["replayEntryStepped", "panic", 0],
  ["replayEntryStepped", "oom", 0],
  ["replayEntryStepped", "refuse", 0],
  ["replayEntryStep", "panic", 0],
  ["replayEntryStep", "oom", 0],
  ["replayEntryStep", "refuse", 0],
  ["domainRestore", "oom", 0],
  ["domainRevive", "panic", 0],
  // Mid-body: each body's verification across parts.
  ["replayEntryStep", "panic", 2, true],
  ["replayEntryStep", "oom", 2, true],
  ["replayEntryStep", "refuse", 2, true],
] as [string, Fault["kind"], number, boolean?][]) {
  const midBody = split === true;
  test(`a spare's ${name} that ${kind === "refuse" ? "refuses" : kind === "oom" ? "runs out of memory" : "panics"}${midBody ? " mid-body" : ""} gives the move up`, async (t) => {
    const state = instrument(t);
    // A large compile, its verification replayed in catch-up a body a part.
    const heavied = name.startsWith("replayEntryStep");
    state.budget = heavied ? 1 : null;
    state.split = midBody ? 1 : null;
    const c = await createCodegen(module);
    const d = { ...setUp(c), made: [] as number[] };
    state.fault = { instance: 1, name, kind, skip };
    let progress = await startMove(c);
    if (heavied) {
      heavy(c, d);
    }

    let calls = 0;
    while (progress === "moving") {
      progress = c.compactStep(NO_TIME);
      // Catch-up's calls: an add, and a revival that restores first.
      if (calls < 7) {
        call(c, d, calls++);
      }
    }

    assert.equal(progress, "none");
    const usage = c.usage();
    assert.equal(usage.moves.completed, 0);
    assert.equal(usage.moves.aborted[kind === "refuse" ? "refused" : "spare"], 1);
    assert.equal(usage.failedMoves, 1);
    assert.equal(state.fault, null, "the fault was injected");
    // Backed off: no move starts again on the next drop or eviction.
    assert.equal(c.compactStep(NO_TIME), "none");
    // The old instance goes on as it was, and a later move completes.
    for (; calls < 60; calls++) {
      call(c, d, calls);
    }

    state.split = null;
    await startMove(c);
    assert.equal(c.compact(), true);
    assert.equal(c.usage().moves.completed, 1);
    assert.deepEqual(outcome(c, d.added), await twin(calls, heavied));
  });
}

// The review's sequences: evictions and revivals during a move, before and
// after its snapshot, of domains dropped before or after its swap.
test("a domain live at the snapshot, evicted and revived around another's revival, moves", async (t) => {
  instrument(t);
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const runs = [c, twinned].map((g) => {
    const d = setUp(g);
    const live = g.childDomain(0);
    assert.equal(g.add(script([0x24, 9, 0x48]), false, live), 0);
    g.compileModule([], d.added);
    return { ...d, live, index: d.added++ };
  });
  await startMove(c);
  c.compactStep(NO_TIME);
  for (const [g, d] of [c, twinned].map((g, i) => [g, runs[i]] as const)) {
    g.evictDomain(d.live);
    g.reviveDomain(d.evicted, new Map([[3, script([0x24, 7, 0x48])]]));
    g.reviveDomain(d.live, new Map([[d.index, script([0x24, 9, 0x48])]]));
  }

  assert.equal(finish(c), "done");
  assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
  assert.deepEqual(outcome(c, runs[0].added), outcome(twinned, runs[1].added));
});

test("a domain made, evicted and revived during the move, around another's revival, moves", async (t) => {
  instrument(t);
  const c = await createCodegen(module);
  const d = setUp(c);
  await startMove(c);
  c.compactStep(NO_TIME);
  const made = c.childDomain(0);
  assert.equal(c.add(script([0x24, 9, 0x48]), false, made), 0);
  const index = d.added++;
  c.compileModule([], index);
  c.evictDomain(made);
  c.reviveDomain(d.evicted, new Map([[3, script([0x24, 7, 0x48])]]));
  c.reviveDomain(made, new Map([[index, script([0x24, 9, 0x48])]]));
  assert.equal(finish(c), "done");
  assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
});

for (const when of ["before catch-up", "after the swap"]) {
  test(`a domain revived during the move and dropped ${when} moves and recovers`, async (t) => {
    instrument(t);
    const c = await createCodegen(module);
    const twinned = await createCodegen(module);
    const d = setUp(c);
    const e = setUp(twinned);
    await startMove(c);
    c.compactStep(NO_TIME);
    for (const [g, x] of [
      [c, d],
      [twinned, e],
    ] as const) {
      g.reviveDomain(x.evicted, new Map([[3, script([0x24, 7, 0x48])]]));
      if (when === "before catch-up") {
        g.dropDomain(x.evicted);
      }
    }

    assert.equal(finish(c), "done");
    if (when === "after the swap") {
      c.dropDomain(d.evicted);
      twinned.dropDomain(e.evicted);
    }

    // Recovery from the move's checkpoint and the calls since.
    assert.equal(c.add(PANIC), 1107);
    assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
    assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
  });
}

test("a revival the host gets wrong during a move leaves the move to complete", async (t) => {
  instrument(t);
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const d = setUp(c);
  const e = setUp(twinned);
  await startMove(c);
  c.compactStep(NO_TIME);
  for (const [g, x] of [
    [c, d],
    [twinned, e],
  ] as const) {
    // Not evicted: refused, and nothing journaled.
    assert.throws(() => g.reviveDomain(x.kept, new Map()));
    // Evicted, its ABC not given though the move's spare let go of it: given later.
    g.reviveDomain(x.evicted, new Map([[3, script([0x24, 7, 0x48])]]));
  }

  assert.equal(finish(c), "done");
  assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a large domain wanted in place moves, and is rebuilt in place once a move is refused", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  setUp(c);
  for (let i = 0; i < 2; i++) {
    assert.equal(c.add(playerglobalLibrary, true, c.childDomain(0)), 0);
  }

  assert.ok(c.usage().live > 4 << 20, `live ${c.usage().live}`);
  state.want = "in place";
  state.fault = { instance: 1, name: "domainLoad", kind: "refuse", skip: 0 };
  assert.equal(await startMove(c), "none");
  assert.equal(state.inPlace, 0);
  assert.equal(c.usage().moves.aborted.refused, 1);
  assert.notEqual(c.compactStep(NO_TIME), "moving");
  assert.equal(state.inPlace, 1);
  assert.equal(c.usage().moves.started, 1);
});

test("a call that cannot be journaled gives the move up", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  setUp(c);
  await startMove(c);
  c.compactStep(NO_TIME);
  // A compile whose log could not be read: the spare could not replay it.
  state.fault = { instance: 0, name: "journalBytes", kind: "refuse", skip: 0 };
  c.compileModule([], 2);
  assert.equal(c.compactStep(NO_TIME), "none");
  assert.equal(c.usage().moves.aborted.unjournaled, 1);
  assert.equal(c.usage().failedMoves, 0);
  // Backed off: no move starts again on the next drop or eviction.
  assert.equal(c.compactStep(NO_TIME), "none");
  // A finding outside the finder's chain, which is not journaled.
  const other = await createCodegen(module);
  const e = setUp(other);
  await startMove(other);
  other.found({ domain: e.kept, nsKind: 0, uri: "", name: "x", abc: 3, asType: false });
  assert.equal(other.usage().moves.aborted.unjournaled, 1);
});

test("a reset meanwhile supersedes the move", async (t) => {
  instrument(t);
  const c = await createCodegen(module);
  setUp(c);
  await startMove(c);
  c.reset();
  assert.equal(c.usage().moves.aborted.superseded, 1);
});

test("a recovery from a panic of the old instance meanwhile supersedes the move", async (t) => {
  instrument(t);
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  c.compactStep(NO_TIME);
  call(c, d, 0);
  assert.equal(c.add(PANIC), 1107);
  assert.equal(c.usage().moves.aborted.superseded, 1);
  assert.deepEqual(outcome(c, d.added), await twin(1));
});

test("a revival that rebuilds the old instance in place meanwhile supersedes the move", async (t) => {
  instrument(t);
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  // A first move lets go of the evicted child's ABCs, which a revival then
  // gives back, and links again by a rebuild in place.
  await startMove(c);
  assert.equal(c.compact(), true);
  await startMove(c);
  c.compactStep(NO_TIME);
  call(c, d, 2);
  assert.equal(c.usage().moves.aborted.superseded, 1);
  assert.equal(c.usage().moves.completed, 1);
  const twinned = await createCodegen(module);
  const e = { ...setUp(twinned), made: [] as number[] };
  call(twinned, e, 2);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("compact finishes a move compactStep has under way", async (t) => {
  instrument(t);
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  for (let i = 0; i < 5; i++) {
    c.compactStep(NO_TIME);
    call(c, d, i);
  }

  const memory = c.memoryBytes();
  assert.equal(c.compact(), true);
  assert.equal(c.usage().moves.completed, 1);
  assert.ok(c.memoryBytes() < memory, "the domain moved to a smaller instance");
  assert.deepEqual(outcome(c, d.added), await twin(5));
});

// Codegen.reviveDomain stepped: a revival that needs a rebuild of a large
// domain is made by a move, as compactStep compacts, rather than block.

/** setUp's domain with playerglobal kept live three times, so that its live weight is over IN_PLACE_Live. */
function setUpLarge(c: Codegen) {
  const d = setUp(c);
  for (let i = 0; i < 3; i++) {
    assert.equal(c.add(playerglobalLibrary, true, d.kept), 0);
    d.added++;
  }

  return { ...d, made: [] as number[] };
}

/** The evicted child's ABC, as the host gives it back. */
const evictedAbcs = () => new Map([[3, script([0x24, 7, 0x48])]]);

/** call's calls but those that evict or revive setUp's evicted child. */
function elsewhere(c: Codegen, d: Domain & { made: number[] }, i: number): void {
  if (i % 7 !== 2) {
    call(c, d, i);
  }
}

/**
 * A compaction, moved in one call by compact, that lets go of the evicted
 * domains' ABCs, so that reviving them needs a rebuild; then a spare made
 * for the next move, with no compaction wanted.
 */
async function letGo(state: ReturnType<typeof instrument>, c: Codegen): Promise<void> {
  state.want = "move";
  c.compact();
  await spareMade();
  assert.equal(c.compact(), true);
  state.want = "no";
  assert.equal(c.compactStep(NO_TIME), "none");
  await spareMade();
}

/**
 * A large domain whose evicted child a compaction let go of; and a
 * compiler that never compacted, given the same calls.
 */
async function staleChild(t: Parameters<typeof instrument>[0]) {
  const state = instrument(t);
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const d = setUpLarge(c);
  const e = setUpLarge(twinned);
  assert.ok(c.usage().live > 4 << 20, `live ${c.usage().live}`);
  await letGo(state, c);
  return { state, c, twinned, d, e };
}

test("a stepped revival that needs a rebuild moves, the domain evicted until the swap", async (t) => {
  const { c, twinned, d, e } = await staleChild(t);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  assert.equal(c.isLive(d.evicted), false);
  // Asked again while it moves: still under way.
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  assert.equal(twinned.reviveDomain(e.evicted, evictedAbcs()), true);
  let calls = 0;
  let parts = 0;
  let progress = "moving";
  while (progress === "moving") {
    progress = c.compactStep(NO_TIME);
    if (++parts % 3 === 0 && calls < 40) {
      elsewhere(c, d, calls);
      elsewhere(twinned, e, calls++);
    }
  }

  assert.equal(progress, "done");
  assert.ok(parts > 10, `${parts} parts`);
  assert.equal(c.isLive(d.evicted), true);
  const usage = c.usage();
  assert.equal(usage.moves.completed, 1);
  assert.equal(usage.moves.revived, 1);
  assert.deepEqual(usage.moves.aborted, NO_ABORTS);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
  // Recovery from the move's checkpoint, which revives as its load did.
  assert.equal(c.add(PANIC), 1107);
  assert.equal(twinned.add(PANIC), 1107);
  assert.equal(c.isLive(d.evicted), true);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a stepped revival of a small domain, or of one with no rebuild since, is done at once", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const d = setUp(c);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), true);
  c.evictDomain(d.evicted);
  await letGo(state, c);
  assert.ok(c.usage().live < 4 << 20, `live ${c.usage().live}`);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), true);
  assert.equal(c.usage().moves.started, 0);
});

test("a stepped revival without its ABCs, or of a domain not evicted, throws as reviveDomain does", async (t) => {
  const { c, d } = await staleChild(t);
  assert.throws(() => c.reviveDomain(d.evicted, new Map(), true), /not given/);
  assert.throws(() => c.reviveDomain(d.kept, new Map(), true), /not evicted/);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
});

test("a stepped revival joins a compaction move whose spare has not begun to rebuild", async (t) => {
  const { state, c, twinned, d, e } = await staleChild(t);
  state.want = "move";
  await startMove(c);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  twinned.reviveDomain(e.evicted, evictedAbcs());
  assert.equal(finish(c), "done");
  const usage = c.usage();
  assert.equal(usage.moves.started, 1);
  assert.equal(usage.moves.revived, 1);
  assert.deepEqual(usage.moves.aborted, NO_ABORTS);
  assert.equal(c.isLive(d.evicted), true);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a stepped revival takes the place of a compaction move already rebuilding", async (t) => {
  const { state, c, twinned, d, e } = await staleChild(t);
  state.want = "move";
  await startMove(c);
  // Until the spare's rebuild has made a few steps, however many parts that takes.
  const steps = state.rebuildSteps;
  for (let parts = 0; state.rebuildSteps < steps + 3; parts++) {
    assert.ok(parts < 1000, "the spare never began to rebuild");
    c.compactStep(NO_TIME);
  }

  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  twinned.reviveDomain(e.evicted, evictedAbcs());
  let progress = c.compactStep(NO_TIME);
  assert.equal(c.usage().moves.aborted.superseded, 1);
  for (let tries = 0; progress === "moving" && c.usage().moves.started < 2; tries++) {
    assert.ok(tries < 10, "no revival move started");
    await spareMade();
    progress = c.compactStep(NO_TIME);
  }

  assert.equal(finish(c), "done");
  assert.equal(c.usage().moves.revived, 1);
  assert.equal(c.isLive(d.evicted), true);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("compact finishes a move whose catch-up verifies a compile a part at a time", async (t) => {
  const state = instrument(t);
  state.budget = 1;
  const c = await createCodegen(module);
  const d = { ...setUp(c), made: [] as number[] };
  await startMove(c);
  heavy(c, d);
  untilVerifying(c, state);
  assert.equal(c.compact(), true);
  assert.equal(state.verifying, false);
  assert.equal(c.usage().moves.completed, 1);
  assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
  assert.deepEqual(outcome(c, d.added), await twin(0, true));
});

test("a revival without stepped finishes its move whose catch-up verifies a compile a part at a time", async (t) => {
  const { state, c, twinned, d, e } = await staleChild(t);
  state.budget = 1;
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  twinned.reviveDomain(e.evicted, evictedAbcs());
  await startMove(c);
  heavy(c, d);
  heavy(twinned, e);
  untilVerifying(c, state);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs()), true);
  assert.equal(state.verifying, false);
  const usage = c.usage();
  assert.equal(usage.moves.completed, 1);
  assert.equal(usage.moves.revived, 1);
  assert.deepEqual(usage.moves.aborted, NO_ABORTS);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a stepped revival takes the place of a move whose catch-up verifies a compile a part at a time", async (t) => {
  const { state, c, twinned, d, e } = await staleChild(t);
  state.want = "move";
  state.budget = 1;
  await startMove(c);
  heavy(c, d);
  heavy(twinned, e);
  untilVerifying(c, state);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  twinned.reviveDomain(e.evicted, evictedAbcs());
  let progress = c.compactStep(NO_TIME);
  assert.equal(c.usage().moves.aborted.superseded, 1);
  for (let tries = 0; progress === "moving" && c.usage().moves.started < 2; tries++) {
    assert.ok(tries < 10, "no revival move started");
    await spareMade();
    progress = c.compactStep(NO_TIME);
  }

  assert.equal(finish(c), "done");
  assert.equal(c.usage().moves.revived, 1);
  assert.equal(c.isLive(d.evicted), true);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a stepped revival of a domain's ancestor is under way with the domain's", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const runs = [c, twinned].map((g) => {
    const d = setUpLarge(g);
    // A child of the evicted domain, evicted with it.
    assert.equal(g.reviveDomain(d.evicted, evictedAbcs()), true);
    const child = g.childDomain(d.evicted);
    assert.equal(g.add(script([0x24, 5, 0x48]), false, child), 0);
    g.compileModule([], d.added);
    g.evictDomain(d.evicted);
    return { ...d, child, index: d.added++ };
  });
  const [d, e] = runs;
  await letGo(state, c);
  const both = new Map([...evictedAbcs(), [d.index, script([0x24, 5, 0x48])]]);
  assert.equal(c.reviveDomain(d.child, both, true), false);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  assert.equal(twinned.reviveDomain(e.child, both), true);
  assert.equal(finish(c), "done");
  assert.equal(c.isLive(d.child) && c.isLive(d.evicted), true);
  assert.equal(c.usage().moves.revived, 1);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a stepped revival whose move fails is done in place when asked again", async (t) => {
  const { state, c, twinned, d, e } = await staleChild(t);
  // The spare after the one compact's move made the compiling instance (0 and 1 the compilers).
  state.fault = { instance: 3, name: "domainRebuildStep", kind: "panic", skip: 5 };
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  twinned.reviveDomain(e.evicted, evictedAbcs());
  assert.equal(finish(c), "none");
  assert.equal(state.fault, null, "the fault was injected");
  assert.equal(c.usage().moves.aborted.spare, 1);
  assert.equal(c.isLive(d.evicted), false);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), true);
  assert.equal(c.isLive(d.evicted), true);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a revival without stepped finishes the move a stepped one started", async (t) => {
  const { c, twinned, d, e } = await staleChild(t);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  await startMove(c);
  c.compactStep(NO_TIME);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs()), true);
  assert.equal(c.usage().moves.completed, 1);
  assert.equal(c.usage().moves.revived, 1);
  twinned.reviveDomain(e.evicted, evictedAbcs());
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a reset forgets the revivals under way", async (t) => {
  const { c, d } = await staleChild(t);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  c.reset();
  assert.equal(c.compactStep(NO_TIME), "none");
});

test("a recovery from a panic during a revival's move keeps the revival, which moves again", async (t) => {
  const { c, twinned, d, e } = await staleChild(t);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  await startMove(c);
  for (let i = 0; i < 5; i++) {
    c.compactStep(NO_TIME);
  }

  assert.equal(c.add(PANIC), 1107);
  assert.equal(twinned.add(PANIC), 1107);
  assert.equal(c.usage().moves.aborted.superseded, 1);
  assert.equal(c.isLive(d.evicted), false);
  await startMove(c);
  assert.equal(finish(c), "done");
  assert.equal(c.isLive(d.evicted), true);
  assert.equal(c.usage().moves.revived, 1);
  twinned.reviveDomain(e.evicted, evictedAbcs());
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a revival meeting a revival's move past its load moves next", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const runs = [c, twinned].map((g) => {
    const d = setUpLarge(g);
    const other = g.childDomain(0);
    assert.equal(g.add(script([0x24, 6, 0x48]), false, other), 0);
    g.compileModule([], d.added);
    g.evictDomain(other);
    return { ...d, other, index: d.added++ };
  });
  const [d, e] = runs;
  await letGo(state, c);
  const otherAbcs = () => new Map([[d.index, script([0x24, 6, 0x48])]]);
  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  await startMove(c);
  for (let i = 0; i < 20; i++) {
    c.compactStep(NO_TIME);
  }

  assert.equal(c.reviveDomain(d.other, otherAbcs(), true), false);
  assert.equal(finish(c), "done");
  assert.equal(c.isLive(d.evicted), true);
  assert.equal(c.isLive(d.other), false);
  await startMove(c);
  assert.equal(finish(c), "done");
  assert.equal(c.isLive(d.other), true);
  assert.equal(c.usage().moves.revived, 2);
  assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
  twinned.reviveDomain(e.evicted, evictedAbcs());
  twinned.reviveDomain(e.other, otherAbcs());
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

/**
 * setUpLarge's domain with a child of the root and a child of that, each
 * with an ABC of its own: the bytes a host gives back for the parent
 * alone, and for both.
 */
function nested(g: Codegen) {
  const d = setUpLarge(g);
  const parent = g.childDomain(0);
  assert.equal(g.add(script([0x24, 5, 0x48]), false, parent), 0);
  g.compileModule([], d.added);
  const parentIndex = d.added++;
  const child = g.childDomain(parent);
  assert.equal(g.add(script([0x24, 6, 0x48]), false, child), 0);
  g.compileModule([], d.added);
  const childIndex = d.added++;
  const parentAbcs = () => new Map([[parentIndex, script([0x24, 5, 0x48])]]);
  const bothAbcs = () => new Map([...parentAbcs(), [childIndex, script([0x24, 6, 0x48])]]);
  return { ...d, parent, child, parentAbcs, bothAbcs };
}

for (const again of ["stepped", "in place"]) {
  test(`a child's revival asked during its parent's move, asked again ${again} once the parent is live, leaves out the parent's ABCs`, async (t) => {
    const state = instrument(t);
    const c = await createCodegen(module);
    const twinned = await createCodegen(module);
    const [d, e] = [c, twinned].map((g) => {
      const n = nested(g);
      g.evictDomain(n.parent);
      return n;
    });
    await letGo(state, c);
    assert.equal(c.reviveDomain(d.parent, d.parentAbcs(), true), false);
    await startMove(c);
    for (let i = 0; i < 20; i++) {
      c.compactStep(NO_TIME);
    }

    // The host gathered the bytes of both, the parent evicted then.
    assert.equal(c.reviveDomain(d.child, d.bothAbcs(), true), false);
    assert.equal(finish(c), "done");
    assert.equal(c.isLive(d.parent), true);
    assert.equal(c.isLive(d.child), false);
    if (again === "stepped") {
      assert.equal(c.reviveDomain(d.child, d.bothAbcs(), true), false);
      await startMove(c);
      assert.equal(finish(c), "done");
      assert.equal(c.usage().moves.revived, 2);
    } else {
      assert.equal(c.reviveDomain(d.child, d.bothAbcs()), true);
      assert.equal(c.usage().moves.revived, 1);
    }

    assert.equal(c.isLive(d.child), true);
    assert.deepEqual(c.usage().moves.aborted, NO_ABORTS);
    assert.equal(twinned.reviveDomain(e.child, e.bothAbcs()), true);
    assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
    // Recovery from the last checkpoint, a move's that revived the parent alone or the child.
    assert.equal(c.add(PANIC), 1107);
    assert.equal(twinned.add(PANIC), 1107);
    assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
  });
}

test("a revival whose chain an eviction lengthened after a compaction move's snapshot supersedes the move", async (t) => {
  const state = instrument(t);
  const c = await createCodegen(module);
  const twinned = await createCodegen(module);
  const [d, e] = [c, twinned].map((g) => {
    const n = nested(g);
    g.evictDomain(n.child);
    return n;
  });
  await letGo(state, c);
  state.want = "move";
  await startMove(c);
  state.want = "no";
  // Live in the snapshot, which the move's load would revive the child under.
  c.evictDomain(d.parent);
  twinned.evictDomain(e.parent);
  assert.equal(c.reviveDomain(d.child, d.bothAbcs(), true), false);
  c.compactStep(NO_TIME);
  assert.equal(c.usage().moves.aborted.superseded, 1);
  await startMove(c);
  assert.equal(finish(c), "done");
  assert.equal(c.isLive(d.child) && c.isLive(d.parent), true);
  const usage = c.usage();
  assert.equal(usage.moves.revived, 1);
  assert.deepEqual(usage.moves.aborted, { ...NO_ABORTS, superseded: 1 });
  assert.equal(twinned.reviveDomain(e.child, e.bothAbcs()), true);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});

test("a stepped revival joins a compaction move giving its spare its ABCs, and its checkpoint revives it", async (t) => {
  const { state, c, twinned, d, e } = await staleChild(t);
  state.want = "move";
  await startMove(c);
  state.want = "no";
  for (let tries = 0; state.loadedAbcs === 0; tries++) {
    assert.ok(tries < 10, "no ABC given to the spare");
    c.compactStep(NO_TIME);
  }

  assert.equal(c.reviveDomain(d.evicted, evictedAbcs(), true), false);
  assert.equal(twinned.reviveDomain(e.evicted, evictedAbcs()), true);
  assert.equal(finish(c), "done");
  const usage = c.usage();
  assert.equal(usage.moves.started, 1);
  assert.equal(usage.moves.revived, 1);
  assert.deepEqual(usage.moves.aborted, NO_ABORTS);
  assert.equal(c.isLive(d.evicted), true);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
  for (let i = 0; i < 20; i++) {
    elsewhere(c, d, i);
    elsewhere(twinned, e, i);
  }

  assert.equal(c.add(PANIC), 1107);
  assert.equal(twinned.add(PANIC), 1107);
  assert.equal(c.isLive(d.evicted), true);
  assert.deepEqual(outcome(c, d.added), outcome(twinned, e.added));
});
