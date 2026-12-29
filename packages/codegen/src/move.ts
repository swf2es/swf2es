/**
 * A move of the domain into the spare instance, a part at a time, while the
 * host goes on with the instance in use: the snapshot loaded, its ABCs
 * given, the domain rebuilt, and the calls made meanwhile replayed, until
 * the spare has caught up and can take the other's place (rebuilds.ts,
 * which starts, ends and gives up moves). docs/architecture/compiler.md
 * tells why.
 */
import type { Checkpoint } from "./checkpoint.js";
import { abcState, evictedChain } from "./evicted.js";
import type { Bound } from "./instances.js";
import type { Entry, Journal } from "./journal.js";
import { EVICTED, LIVE } from "./zig.js";

/** The length of an ABC whose add, replayed, starts a slice of its own unless the slice has time left for it: some 4 ms of parsing and linking. */
export const LARGE_Add = 256 << 10;

/** An evicted domain a move makes live again (see Codegen.reviveDomain), and the bytes of its chain's ABCs. */
export interface Revival {
  appDomain: number;
  abcs: Map<number, Uint8Array>;
  /** Its move was given up as failed: it is done in place when asked for again. */
  failed: boolean;
}

/** A move's phases, in order: load the snapshot, give its ABCs, rebuild, and replay the entries. */
type Phase = "load" | "abcs" | "rebuild" | "catch up";

/** What a part of a move came to: `refused` by the spare, or `too large` a domain for it. */
type PartResult = "moving" | "caught up" | "refused" | "too large";

/**
 * One move, begun from a snapshot of the instance in use, as a move by
 * compact is. The host goes on with that instance meanwhile, each call it
 * makes journaled and replayed into the spare once the spare has rebuilt;
 * nothing of it is read again but which domains it has evicted.
 */
export class Move {
  /** The spare it rebuilds in. */
  readonly into: Bound;
  /** The calls journaled since the snapshot (see Journal.follow). */
  readonly entries: Entry[] = [];
  /** The revivals it makes, which its snapshot carries. */
  readonly revivals: Revival[];
  private readonly journal: Journal;
  private stage: Phase = "load";
  /** The snapshot it rebuilds. */
  private snapshot: Checkpoint;
  /** The domains evicted at the snapshot, which a revival folded in must find its chain among (see chainChanged). */
  private readonly evicted: Set<number>;
  /** The ABCs to give the spare, saved and revived, and how many it has been given. */
  private abcs: [number, Uint8Array][] = [];
  private given = 0;
  /** How many of the entries the spare has replayed. */
  private replayed = 0;
  /** Where in the log entry being replayed, a compile's, the spare is. */
  private word = 0;
  /** Whether the spare is verifying the ABC of the entry at `word` a part at a time (replayEntryStep). */
  private verifying = false;
  /** The bytes of the ABCs revivals since restored in it, copied once. */
  private readonly restored = new Map<number, Uint8Array>();
  /** The slices it has spent catching up. */
  private slices = 0;

  constructor(
    into: Bound,
    saved: Checkpoint,
    revivals: Revival[],
    evicted: Set<number>,
    journal: Journal,
  ) {
    this.into = into;
    this.snapshot = saved;
    this.revivals = revivals;
    this.evicted = evicted;
    this.journal = journal;
  }

  /** What its next part does; a revival replayed that rebuilds the spare takes it back to "rebuild". */
  get phase(): Phase {
    return this.stage;
  }

  /** The snapshot it rebuilds, which is the checkpoint once it is done. */
  get saved(): Checkpoint {
    return this.snapshot;
  }

  /** One part of the move: a call into the spare, whose throws are the caller's to take. */
  part(): PartResult {
    const { into, journal, snapshot } = this;
    switch (this.stage) {
      case "load":
        if (!into.domainLoad(snapshot.state)) {
          return "too large";
        }

        // domainLoad's MOVE_Limit counts the snapshot alone: the chains
        // revived after it add their ABCs at their weight, three times
        // their bytes, small beside the limit's gigabyte.
        for (const domain of snapshot.revive?.domains ?? []) {
          if (into.domainLoadRevive(domain) !== 0) {
            return "refused";
          }
        }

        this.abcs = [...snapshot.abcs, ...(snapshot.revive?.abcs ?? [])];
        this.stage = "abcs";
        return "moving";
      case "abcs": {
        if (this.given < this.abcs.length) {
          const [index, bytes] = this.abcs[this.given++];
          return into.domainLoadAbc(index, bytes) !== 0 ? "refused" : "moving";
        }

        this.abcs = [];
        if (!into.domainLoadRebuild()) {
          return "refused";
        }

        this.stage = "rebuild";
        return "moving";
      }
      case "rebuild": {
        const step = into.domainRebuildStep();
        if (step < 0) {
          return "refused";
        }

        if (step > 0) {
          this.stage = "catch up";
        }

        return "moving";
      }
      case "catch up": {
        // Entries of domains dropped since are out of the journal (see
        // Journal.recordDrop), but one half replayed is finished.
        while (
          this.word === 0 &&
          !this.verifying &&
          this.replayed < this.entries.length &&
          !journal.has(this.entries[this.replayed])
        ) {
          this.replayed++;
        }

        if (this.replayed === this.entries.length) {
          return "caught up";
        }

        // A compile's log a log entry a part, a run of them taking long,
        // and a verification, as long as the compile's, a part of about a
        // rebuild's part at a time, the entries after it waiting.
        const entry = this.entries[this.replayed];
        if (entry.kind === "log") {
          const w = entry.words;
          const i = this.word;
          const step = this.verifying
            ? into.replayEntryStep()
            : into.replayEntryStepped(w[i], w[i + 1], w[i + 2], w[i + 3]);
          if (step < 0) {
            return "refused";
          }

          this.verifying = step === 0;
          if (this.verifying) {
            return "moving";
          }

          this.word = i + 4 < w.length ? i + 4 : 0;
          if (this.word === 0) {
            this.replayed++;
          }

          return "moving";
        }

        this.replayed++;
        // A revival that rebuilds the spare: catch-up starts over after it.
        if (journal.replay(into, entry, true)) {
          this.stage = "rebuild";
          this.slices = 0;
        }

        return "moving";
      }
    }
  }

  /** Count a slice about to go on with it: how many it has spent catching up, this one included, 0 before it does. */
  countSlice(): number {
    return this.stage === "catch up" ? ++this.slices : 0;
  }

  /**
   * The length of the ABC whose add the move's next part replays if that
   * takes long in one call, parsing and linking it, else 0. A compile's
   * verification is replayed a part at a time.
   */
  longNext(): number {
    const entry = this.stage === "catch up" ? this.entries[this.replayed] : undefined;
    return entry?.kind === "add" && entry.abc.length > LARGE_Add ? entry.abc.length : 0;
  }

  /**
   * Whether the chain of `r` is not what it was at the snapshot, an
   * ancestor evicted or revived since, by a revival of its own or of
   * another under it: its load would then revive a chain other than the one
   * here, with ABCs of it not given, or the spare replay a revival or an
   * eviction its load had made moot.
   */
  chainChanged(wasm: Bound, r: Revival): boolean {
    if (
      this.entries.some(
        (e) =>
          (e.kind === "evict" || e.kind === "revive") &&
          this.journal.inChain(e.appDomain, r.appDomain),
      )
    ) {
      return true;
    }

    const now = evictedChain(wasm, r.appDomain);
    let d = r.appDomain;
    for (; d > 0 && this.evicted.has(d); d = wasm.domainParent(d)) {
      if (!now.delete(d)) {
        return true;
      }
    }

    return now.size > 0;
  }

  /**
   * Take in `fresh`, revivals its spare has yet to rebuild for, `saved` its
   * snapshot with them (see withRevivals): false where the spare refused one.
   */
  takeIn(fresh: Revival[], saved: Checkpoint): boolean {
    const loaded = this.stage === "abcs";
    const before = this.snapshot.revive;
    for (const domain of saved.revive?.domains ?? []) {
      if (loaded && !before?.domains.includes(domain) && this.into.domainLoadRevive(domain) !== 0) {
        return false;
      }
    }

    this.revivals.push(...fresh);
    this.snapshot = saved;
    if (loaded) {
      for (const entry of saved.revive?.abcs ?? []) {
        if (!before?.abcs.has(entry[0])) {
          this.abcs.push(entry);
        }
      }
    }

    return true;
  }

  /** The bytes of ABC `index`, `given` by the host for a revival since the snapshot, copied once. */
  restoredBytes(index: number, given: Uint8Array): Uint8Array {
    let bytes = this.restored.get(index);
    if (bytes === undefined) {
      bytes = new Uint8Array(given);
      this.restored.set(index, bytes);
    }

    return bytes;
  }

  /**
   * The domains its load revived, live in its spare, caught up, that
   * `wasm`, the instance in use, evicts and no revival still wants: those
   * between a revival's domain and its chain's top, the domain dropped
   * since. Evicted in the spare too before it takes the instance's place,
   * else the move would leave them live where a compiler that never moved
   * has them evicted; in order, a parent before its children, which it
   * evicts.
   */
  unwantedRevived(wasm: Bound): number[] {
    if (!this.revivals.length) {
      return [];
    }

    const { journal } = this;
    const wanted = new Set<number>();
    for (const r of this.revivals) {
      for (const d of evictedChain(wasm, r.appDomain)) {
        wanted.add(d);
      }
    }

    const unwanted: number[] = [];
    for (const d of journal.appDomains().sort((x, y) => x - y)) {
      if (
        d > 0 &&
        !wanted.has(d) &&
        wasm.domainState(d) === EVICTED &&
        this.into.domainState(d) === LIVE &&
        !unwanted.some((u) => journal.inChain(u, d))
      ) {
        unwanted.push(d);
      }
    }

    return unwanted;
  }
}

/**
 * `saved` with `carried` revived by its load, their ABCs' bytes joined,
 * each once. A revival's ABCs were gathered when it was asked for: those
 * of domains revived since, live in the snapshot, which holds them, are
 * left out, else the load would take one twice and refuse the move. The
 * chain's states in `wasm` are the snapshot's, for a snapshot taken now and
 * for one a revival is folded into (see Revivals.schedule).
 */
export function withRevivals(
  wasm: Bound,
  journal: Journal,
  saved: Checkpoint,
  carried: Revival[],
): Checkpoint {
  if (!carried.length) {
    return saved;
  }

  const domains = [...(saved.revive?.domains ?? [])];
  const abcs = new Map(saved.revive?.abcs ?? []);
  for (const r of carried) {
    // One an earlier revival's chain takes in is revived by that one's load.
    if (!domains.some((d) => journal.inChain(r.appDomain, d))) {
      domains.push(r.appDomain);
    }

    for (const [index, bytes] of r.abcs) {
      if (
        !abcs.has(index) &&
        !saved.abcs.has(index) &&
        abcState(wasm, journal, index) === EVICTED
      ) {
        abcs.set(index, bytes);
      }
    }
  }

  return { state: saved.state, abcs: saved.abcs, revive: { domains, abcs } };
}
