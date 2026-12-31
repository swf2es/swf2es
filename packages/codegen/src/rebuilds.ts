/**
 * The three ways the domain is rebuilt without the ABCs let go of, and what
 * has come of them: in place, in the spare in one call, and by a move into
 * the spare a part at a time (move.ts). Which one, and when, is
 * compaction.ts's to say, and revivals.ts's for a revival that needs one.
 */
import type { CompactProgress, MoveAbort, MoveCounts } from "./api.js";
import {
  type Checkpoint,
  checkpointBytes,
  finishRebuild,
  loadCheckpoint,
  saveCheckpoint,
} from "./checkpoint.js";
import type { Bound, Instances } from "./instances.js";
import type { Entry, Journal } from "./journal.js";
import { Move, type Revival, withRevivals } from "./move.js";
import { CodegenOutOfMemory, CodegenPanic, EVICTED } from "./zig.js";

/**
 * The live weight (domainUsage's first number) below which compactStep
 * rebuilds in place, in one call, rather than move a part at a time.
 */
const IN_PLACE_Live = 4 << 20;
/**
 * The garbage a part of a move's rebuild, and of a verification its catch-up replays, makes at
 * most (domainRebuildBudget): some 5 ms of verifying. Halving it from 256 KiB cost no time in all.
 */
const MOVE_PartBudget = 128 << 10;
/** The drops and evictions after a move given up as failed before compactStep starts another. */
const RETRY_Lettings = 16;

/** The move under way, if any, the revivals left to moves, and the counts Codegen.usage gives. */
export class Rebuilds {
  private readonly instances: Instances;
  private readonly journal: Journal;
  private underWay: Move | null = null;
  private readonly left: Revival[] = [];
  private readonly moves: MoveCounts = {
    started: 0,
    completed: 0,
    aborted: { spare: 0, refused: 0, unjournaled: 0, superseded: 0 },
    revived: 0,
    lastCaughtUp: 0,
    lastSavedBytes: 0,
  };
  private failedMoves = 0;
  private refused = false;
  // The drops and evictions so far, and how many there must be before
  // compactStep starts a move again after one was given up as failed: the
  // same domain would likely fail the same way.
  private lettings = 0;
  private retryAt = 0;

  constructor(instances: Instances, journal: Journal) {
    this.instances = instances;
    this.journal = journal;
  }

  /** The move compactStep has under way, a part at a time (see Move). */
  get move(): Move | null {
    return this.underWay;
  }

  /**
   * The revivals reviveDomain left to a move, in the order asked for, until
   * a move made them, or the domain is no longer evicted here; one whose
   * move was given up as failed is done in place when asked for again.
   */
  get asked(): readonly Revival[] {
    return this.left;
  }

  /** Whether the spare refused a move as too large, until the next rebuild: a large domain then rebuilds in place. */
  get moveRefused(): boolean {
    return this.refused;
  }

  /** Whether too few domains were let go of since a move failed to start another. */
  get backedOff(): boolean {
    return this.lettings < this.retryAt;
  }

  /** What came of the moves: how many by compact or compactStep failed, and compactStep's own. */
  usage(): { failedMoves: number; moves: MoveCounts } {
    const { failedMoves, moves } = this;
    return { failedMoves, moves: { ...moves, aborted: { ...moves.aborted } } };
  }

  /** Leave to a move the revival of `appDomain`, `abcs` its chain's ABCs. */
  leave(appDomain: number, abcs: Map<number, Uint8Array>): void {
    this.left.push({ appDomain, abcs, failed: false });
  }

  /** `r` is no longer left to a move, if it was. */
  takeBack(r: Revival): void {
    const at = this.left.indexOf(r);
    if (at >= 0) {
      this.left.splice(at, 1);
    }
  }

  /** No move could make `revivals`. */
  markFailed(revivals: readonly Revival[]): void {
    for (const r of revivals) {
      r.failed = true;
    }
  }

  /** An application domain was dropped or evicted. */
  countLetting(): void {
    this.lettings++;
  }

  /** The domain is to be reset: nothing of it is rebuilt or revived any more. */
  reset(): void {
    this.abort("superseded");
    this.left.length = 0;
    this.refused = false;
    this.retryAt = 0;
  }

  /** Whether the domain, with `more` weight linked again, is small enough to rebuild in place rather than a part at a time. */
  isSmall(more = 0): boolean {
    return Number(this.instances.wasm.domainUsage().split(" ")[0]) + more < IN_PLACE_Live;
  }

  /**
   * The rebuild domainCompact or domainRevive started in the instance in
   * use, finished: whether it was done; false too, where `optional`, if
   * memory ran out.
   */
  inPlace(optional = false): boolean {
    const { wasm } = this.instances;
    let saved: Checkpoint;
    let done: boolean;
    try {
      saved = saveCheckpoint(wasm, this.journal.added);
      done = finishRebuild(wasm);
    } catch (error) {
      if (!(error instanceof CodegenPanic)) {
        wasm.abandonRebuild();
        if (optional && error instanceof CodegenOutOfMemory) {
          return false;
        }
      }

      throw error;
    }

    if (done) {
      // The journal a move under way catches up from starts again.
      this.abort("superseded");
      this.rebuilt(saved);
    }

    return done;
  }

  /**
   * The domain rebuilt in the spare instance, which then takes the place of
   * the one in use, whose memory goes with it: whether it was. One that
   * failed, or trapped as its memory could not grow, is let go of, the
   * domain left as it was, and another made.
   */
  inSpare(): boolean {
    const { instances, journal } = this;
    const into = instances.takeSpare();
    if (into === null) {
      return false;
    }

    try {
      const saved = saveCheckpoint(instances.wasm, journal.added);
      if (loadCheckpoint(into, saved, false) && finishRebuild(into)) {
        this.rebuilt(saved);
        instances.replace(into);
        return true;
      }
    } catch {
      // Failed, as where the spare refuses it.
    }

    this.failedMoves++;
    return false;
  }

  /**
   * Begin a move into `into`, the spare, a part at a time, that revives
   * `carried` as it compacts: false, the spare given back, where there is
   * no memory for the snapshot.
   */
  start(into: Bound, carried: Revival[] = []): boolean {
    const { instances, journal } = this;
    const { wasm } = instances;
    let saved: Checkpoint;
    try {
      saved = withRevivals(wasm, journal, saveCheckpoint(wasm, journal.added), carried);
    } catch (error) {
      if (error instanceof CodegenOutOfMemory) {
        instances.giveBackSpare(into);
        return false;
      }

      throw error;
    }

    // Parts that block the host for little, the rebuild's and catch-up's verifications alike, a
    // long method's verification across parts too: a part's time is about its budget's, but for
    // linking one large ABC, which a part does whole.
    into.domainRebuildBudget(MOVE_PartBudget);
    const evicted = new Set(journal.appDomains().filter((d) => wasm.domainState(d) === EVICTED));
    this.underWay = new Move(into, saved, carried, evicted, journal);
    journal.follow(this.underWay.entries);
    this.moves.started++;
    return true;
  }

  /**
   * Have the move `m`, the one under way, take in `fresh`, revivals its
   * spare has yet to rebuild for: where the spare cannot, it is given up,
   * and they have failed with it.
   */
  takeIn(m: Move, fresh: Revival[]): void {
    const saved = withRevivals(this.instances.wasm, this.journal, m.saved, fresh);
    let refused: MoveAbort | null;
    try {
      refused = m.takeIn(fresh, saved) ? null : "refused";
    } catch (error) {
      refused = spareFault(error);
    }

    if (refused !== null) {
      this.markFailed(fresh);
      this.abort(refused);
    }
  }

  /**
   * One part of the move `m`, the one under way: a call into the spare, or
   * the swap. Whatever the spare throws, a panic or running out of memory
   * included, gives the move up, never the instance in use, which goes on
   * as it was.
   */
  part(m: Move): CompactProgress {
    const { instances, journal } = this;
    if (!journal.replayable) {
      this.abort("unjournaled");
      return "none";
    }

    try {
      switch (m.part()) {
        case "moving":
          return "moving";
        case "too large":
          this.refused = true;
          this.abort("refused");
          return "none";
        case "refused":
          this.abort("refused");
          return "none";
        case "caught up": {
          const unwanted = m.unwantedRevived(instances.wasm);
          for (const domain of unwanted) {
            m.into.domainEvict(domain);
          }

          this.swap(m);
          // Owned by the root, as evictDomain's: a revival journaled later
          // needs it though the domain is dropped after.
          for (const domain of unwanted) {
            journal.record({ kind: "evict", appDomain: domain });
          }

          return "done";
        }
      }
    } catch (error) {
      this.abort(spareFault(error));
      return "none";
    }
  }

  /** The rest of the move `m`, the one under way, in one call. */
  finish(m: Move): CompactProgress {
    let progress = this.part(m);
    while (progress === "moving") {
      progress = this.part(m);
    }

    return progress;
  }

  /** Give the move under way up, if there is one, the domain left as it was. */
  abort(why: MoveAbort): void {
    if (this.underWay !== null) {
      if (why === "spare" || why === "refused") {
        this.markFailed(this.underWay.revivals);
      }

      this.underWay = null;
      this.journal.follow(null);
      this.moves.aborted[why]++;
      if (why !== "superseded") {
        this.retryAt = this.lettings + RETRY_Lettings;
      }

      if (why === "spare" || why === "refused") {
        this.failedMoves++;
      }
    }
  }

  /**
   * The spare, rebuilt and caught up, takes the place of the instance in
   * use, as a recovery's does, and the snapshot it rebuilt is the checkpoint, the
   * calls since it the journal.
   */
  private swap(m: Move): void {
    const { journal, moves } = this;
    this.underWay = null;
    journal.follow(null);
    moves.completed++;
    moves.revived += m.revivals.length;
    for (const r of m.revivals) {
      this.takeBack(r);
    }

    const kept = m.entries.filter((entry) => journal.has(entry));
    moves.lastCaughtUp = kept.length;
    moves.lastSavedBytes = checkpointBytes(m.saved);
    this.rebuilt(m.saved, kept);
    this.instances.replace(m.into);
  }

  /** The domain was rebuilt from `saved`, the checkpoint now, and `kept` are the calls since. */
  private rebuilt(saved: Checkpoint, kept: Entry[] = []): void {
    this.refused = false;
    this.journal.startFrom(saved, kept);
  }
}

/** Why a move is given up for `error`, thrown by its spare. */
function spareFault(error: unknown): MoveAbort {
  return error instanceof CodegenPanic || error instanceof CodegenOutOfMemory ? "spare" : "refused";
}
