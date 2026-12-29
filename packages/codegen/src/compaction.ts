/**
 * When the domain is rebuilt without the ABCs let go of, which way, and for
 * how long at a time (Codegen.compact, Codegen.compactStep): what the
 * compiler says is due (domainWantsCompact), and how a slice of a move ends.
 */
import type { CompactDeadline, CompactProgress } from "./api.js";
import type { Instances } from "./instances.js";
import type { Journal } from "./journal.js";
import { LARGE_Add, type Move } from "./move.js";
import type { Rebuilds } from "./rebuilds.js";
import type { Revivals } from "./revivals.js";

/** What domainWantsCompact is asked: lifetime.zig's Want, by number (a unit test holds them alike). */
const WANT_InPlace = 0;
const WANT_InPlaceBesideSpare = 1;
const WANT_Move = 2;
const WANT_Spare = 3;
/** The slices compactStep catches a move up in before it goes on past their deadlines (see compactStep). */
const CATCH_UP_Slices = 32;
/**
 * How long after its start a slice starts catch-up's parts until, past CATCH_UP_Slices, in
 * milliseconds: a few parts, each some 5 ms at most since long methods are verified across parts.
 */
const CATCH_UP_Overrun = 25;
/**
 * As CATCH_UP_Overrun, past twice CATCH_UP_Slices: catch-up outrun that long still catches up
 * while the host spends up to about half its time compiling, where CATCH_UP_Overrun's would only
 * up to a quarter.
 */
const CATCH_UP_OverrunLate = 50;
/**
 * How long after its start a slice starts a move's rebuild parts until, past its deadline, in
 * milliseconds: the slice so takes this and one part more, of some 5 ms at most. With parts
 * that short, a busy page's slices of a few milliseconds would each take one, the move then
 * going on for many more loads, the dead ABCs it is to let go of meanwhile kept.
 */
const REBUILD_Floor = 9;
/**
 * The parts a slice makes at most while its deadline reads the same: more than a coarse clock's
 * tick holds of the shortest parts, a few microseconds each, so that only a deadline that stops
 * telling time meets it.
 */
const SLICE_Parts = 1000;
/**
 * The bytes of a large add's ABC a slice reckons a millisecond of its time to replay: half
 * LARGE_Add's rate, so that one made within a slice still ends before its deadline.
 */
const ADD_Rate = LARGE_Add / 4 / 2;

/** Codegen.compact and Codegen.compactStep. */
export class Compaction {
  private readonly instances: Instances;
  private readonly journal: Journal;
  private readonly rebuilds: Rebuilds;
  private readonly revivals: Revivals;

  constructor(instances: Instances, journal: Journal, rebuilds: Rebuilds, revivals: Revivals) {
    this.instances = instances;
    this.journal = journal;
    this.rebuilds = rebuilds;
    this.revivals = revivals;
  }

  /** Codegen.compact. */
  compact(): boolean {
    const { instances, rebuilds } = this;
    // A move compactStep has under way, finished here.
    const m = rebuilds.move;
    if (m !== null && rebuilds.finish(m) === "done") {
      return true;
    }

    // Done in the spare instance, once there is one and that would take
    // less memory, or in place would not fit; else in place, where the
    // new tables are made while the old are live, only where they fit
    // and, beside a spare made or being made, a move would not do better.
    this.prepareSpare();
    const { wasm } = instances;
    if (instances.hasSpare && wasm.domainWantsCompact(WANT_Move) && rebuilds.inSpare()) {
      return true;
    }

    return this.wantsInPlace() && this.inPlace();
  }

  /** Codegen.compactStep. */
  step(deadline: CompactDeadline): CompactProgress {
    const { rebuilds, revivals } = this;
    const waiting = revivals.waiting();
    revivals.schedule(waiting);
    if (rebuilds.move === null) {
      const begun = waiting.length ? revivals.begin(waiting) : this.begin();
      if (begun !== "moving" || rebuilds.move === null) {
        return begun;
      }
    }

    return this.slice(rebuilds.move, deadline);
  }

  /**
   * What compactStep starts, as compact decides, but that a large domain
   * moves rather than rebuild in place, which would take one call.
   */
  private begin(): CompactProgress {
    const { instances, rebuilds } = this;
    this.prepareSpare();
    const wantsMove = instances.wasm.domainWantsCompact(WANT_Move);
    const inPlace = !wantsMove && this.wantsInPlace();
    if (!wantsMove && !inPlace) {
      return "none";
    }

    if (inPlace && (rebuilds.moveRefused || rebuilds.isSmall())) {
      return this.inPlace() ? "done" : "none";
    }

    // A spare could not catch up from the journal: compacted in one call, as compact does.
    if (!this.journal.replayable) {
      return this.compact() ? "done" : "none";
    }

    // Backed off after a move that failed.
    if (rebuilds.backedOff) {
      return "none";
    }

    const into = instances.takeSpare();
    if (into === null) {
      // Called again once the spare is made, as instantiating is asynchronous.
      instances.prepareSpare();
      return "moving";
    }

    return rebuilds.start(into) ? "moving" : "none";
  }

  /** Have a spare made, as that is asynchronous, once a move will be due before long. */
  private prepareSpare(): void {
    const { instances } = this;
    if (!instances.expectsSpare && instances.wasm.domainWantsCompact(WANT_Spare)) {
      instances.prepareSpare();
    }
  }

  /** Whether a rebuild in place is due: beside a spare, made or being made, only where a move would not do better. */
  private wantsInPlace(): boolean {
    const { expectsSpare, wasm } = this.instances;
    return wasm.domainWantsCompact(expectsSpare ? WANT_InPlaceBesideSpare : WANT_InPlace);
  }

  private inPlace(): boolean {
    return this.instances.wasm.domainCompact(true) && this.rebuilds.inPlace(true);
  }

  /** Go on with `m`, the move under way, until `deadline`, and past it where that lets it. */
  private slice(m: Move, deadline: CompactDeadline): CompactProgress {
    // Catch-up chases what the host goes on doing. Past CATCH_UP_Slices
    // slices, a slice whose deadline is sooner goes on starting parts
    // until CATCH_UP_Overrun from its start, and past twice as many
    // until CATCH_UP_OverrunLate, so a busy page's short slices catch up
    // as an idle page's do, a long part still starting a slice of its
    // own. Never longer: replaying a compile costs no more than the
    // compile did, so catch-up falls behind only while the host spends
    // more of its time compiling than that, and catches up once its
    // loads pause, rather than block for all it is behind by.
    const slices = m.countSlice();
    const start = deadline.timeRemaining();
    let read = start;
    let unchanged = 0;
    for (;;) {
      const progress = this.rebuilds.part(m);
      if (progress !== "moving") {
        return progress;
      }

      // SLICE_Parts bounds a deadline that has stopped telling time, one
      // that reads the same however many parts it is asked after.
      // Counting every part instead would cut slices of parts of a few
      // microseconds, as catch-up replays a compile's log, at a few
      // milliseconds.
      const left = deadline.timeRemaining();
      unchanged = left === read ? unchanged + 1 : 0;
      read = left;
      if (unchanged >= SLICE_Parts) {
        return "moving";
      }

      // A part that takes long in one call starts a slice of its own, so
      // that it adds to no other part's time, unless this one has the
      // time left for it: ending a slice tens of milliseconds early at
      // each large add left catch-up behind the host's loads.
      const adding = m.longNext();
      if (adding > 0 && !(left > adding / ADD_Rate)) {
        return "moving";
      }

      // A rebuild's parts start until REBUILD_Floor into a slice given
      // any time, so that a busy page's short slices still move it along.
      // That and catch-up's overrun go past the deadline only where it
      // tells the time past it, below 0: an IdleDeadline stops at 0. Not
      // by its falling, as a coarse clock reads the same across short
      // parts.
      const telling = left < 0;
      const overrun =
        m.phase === "catch up" &&
        slices > CATCH_UP_Slices &&
        left > start - (slices > 2 * CATCH_UP_Slices ? CATCH_UP_OverrunLate : CATCH_UP_Overrun);
      const floor = m.phase === "rebuild" && start > 0 && left > start - REBUILD_Floor;
      if (left <= 0 && !(telling && (overrun || floor))) {
        return "moving";
      }
    }
  }
}
