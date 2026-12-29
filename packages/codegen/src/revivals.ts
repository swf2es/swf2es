/**
 * How an evicted application domain is made live again (Codegen.reviveDomain):
 * at once where no rebuild has let go of its ABCs, by a rebuild in place
 * where the domain is small, and else left to a move into the spare, which
 * Codegen.compactStep carries on; and how the revivals left to moves are
 * given to one.
 */
import type { CompactProgress, MoveAbort } from "./api.js";
import { evictedAbc, evictedChain } from "./evicted.js";
import type { Instances } from "./instances.js";
import type { Journal } from "./journal.js";
import { type Revival, withRevivals } from "./move.js";
import type { Rebuilds } from "./rebuilds.js";
import { CodegenOutOfMemory, CodegenPanic } from "./zig.js";

// The weight of an ABC's byte a revival links again, before its compiles:
// the compiler's own ABC_Weight (zig/src/avm2/link/domain.zig).
const REVIVED_Weight = 3;

/** Revives evicted domains; those left to a move are in Rebuilds.asked. */
export class Revivals {
  private readonly instances: Instances;
  private readonly journal: Journal;
  private readonly rebuilds: Rebuilds;

  constructor(instances: Instances, journal: Journal, rebuilds: Rebuilds) {
    this.instances = instances;
    this.journal = journal;
    this.rebuilds = rebuilds;
  }

  /** Codegen.reviveDomain. */
  revive(appDomain: number, abcs: Map<number, Uint8Array>, stepped: boolean): boolean {
    const { instances, journal, rebuilds } = this;
    const { asked } = rebuilds;
    // A revival left to a move already, of this domain or a descendant,
    // which revives it too.
    const queued = asked.find((r) => journal.inChain(appDomain, r.appDomain));
    if (stepped && queued !== undefined && !queued.failed && journal.replayable) {
      return false;
    }

    // One the move under way makes, finished here, as compact finishes it;
    // a revival given up is done in place below.
    const m = rebuilds.move;
    if (queued !== undefined && m?.revivals.includes(queued)) {
      rebuilds.finish(m);
      if (instances.wasm.domainState(appDomain) === 0) {
        return true;
      }
    }

    if (queued !== undefined && asked.includes(queued)) {
      asked.splice(asked.indexOf(queued), 1);
    }

    const { wasm } = instances;
    if (stepped && queued === undefined && wasm.domainReviveNeeds(appDomain) === 1) {
      const owned = this.chainAbcs(appDomain, abcs);
      if (this.steps(owned)) {
        asked.push({ appDomain, abcs: owned, failed: false });
        return false;
      }
    }

    // A move's spare lets go of the ABCs of the domains evicted before its
    // snapshot, and before any rebuild a replayed revival makes in it,
    // which this instance may still hold: restores journaled before the
    // revival give each evicted ABC back to it (see Journal.replay).
    const evictedGiven =
      rebuilds.move === null
        ? []
        : [...abcs.keys()].filter((index) => evictedAbc(wasm, journal, index));
    // Its ABCs' bytes are copied into the compiler only if a rebuild let go of them.
    let revived = wasm.domainRevive(appDomain, true);
    if (revived < 0) {
      for (const [index, bytes] of abcs) {
        // One of a domain live here, which a move revived after the host
        // gathered the chain's bytes, is held already.
        if (
          Number.isInteger(index) &&
          index >= 0 &&
          index < journal.added &&
          wasm.domainState(journal.domainOf(index) ?? -1) === 0
        ) {
          continue;
        }

        const owned = new Uint8Array(bytes);
        const error = wasm.domainRestore(index, owned);
        if (error !== 0) {
          throw new Error(`ABC ${index}: not of an evicted domain, or rejected (${error})`);
        }
        journal.recordRestore(index, owned);
      }

      revived = wasm.domainRevive(appDomain, true);
    }

    // Revived by a rebuild in place, mid-load: a compaction moves it later.
    const done = revived === 0 || (revived > 0 && rebuilds.inPlace());
    if (revived === 0) {
      // Owned by the root, not by the domain: a revival the journal keeps
      // needs them though the domain is dropped later (a drop forgets the
      // domain's own entries, see Journal.recordDrop), until the next checkpoint.
      const { move } = rebuilds;
      if (move !== null) {
        for (const index of evictedGiven) {
          const given = abcs.get(index);
          if (given !== undefined) {
            journal.record({ kind: "restore", index, bytes: move.restoredBytes(index, given) });
          }
        }
      }

      journal.record({ kind: "revive", appDomain });
    }

    if (!done) {
      throw notRevived(appDomain);
    }

    return true;
  }

  /**
   * The revivals left to a move whose domains are still evicted here, those
   * revived otherwise or dropped since let go of, as are those whose chain
   * has grown by an ancestor evicted since, which the host, asking again,
   * gives the bytes of; and the revivals waiting for a move, failed ones apart.
   */
  waiting(): Revival[] {
    const { wasm } = this.instances;
    const { asked, move } = this.rebuilds;
    for (let i = asked.length - 1; i >= 0; i--) {
      const r = asked[i];
      if (wasm.domainState(r.appDomain) !== 1 || !this.givenAll(r)) {
        asked.splice(i, 1);
      }
    }

    return asked.filter((r) => !r.failed && !move?.revivals.includes(r));
  }

  /**
   * Revivals waiting, given to the move under way while its spare has not
   * begun to rebuild, as its load revives them, unless their chain changed
   * since its snapshot; else, if it only compacts, the move is given up for
   * one that revives as it compacts, as going on would cost its rest and
   * then a rebuild; those a move that revives cannot take wait for the next.
   */
  schedule(waiting: Revival[]): void {
    const { journal, rebuilds } = this;
    const { wasm } = this.instances;
    const m = rebuilds.move;
    if (m === null || !waiting.length) {
      return;
    }

    const fresh =
      m.phase === "load" || m.phase === "abcs"
        ? waiting.filter((r) => !m.chainChanged(wasm, r))
        : [];
    if (fresh.length < waiting.length && !m.revivals.length) {
      rebuilds.abort("superseded");
      return;
    }

    if (!fresh.length) {
      return;
    }

    const saved = withRevivals(wasm, journal, m.saved, fresh);
    const refused = (why: MoveAbort) => {
      for (const r of fresh) {
        r.failed = true;
      }

      rebuilds.abort(why);
    };
    try {
      if (!m.takeIn(fresh, saved)) {
        refused("refused");
      }
    } catch (error) {
      refused(
        error instanceof CodegenPanic || error instanceof CodegenOutOfMemory ? "spare" : "refused",
      );
    }
  }

  /**
   * A move that revives the domains waiting, and compacts as it does, once
   * there is a spare to make it in; where none can be made, or the journal
   * cannot catch one up, they are done in place when asked for again.
   */
  begin(waiting: Revival[]): CompactProgress {
    const { instances, journal, rebuilds } = this;
    const fail = (): CompactProgress => {
      for (const r of waiting) {
        r.failed = true;
      }

      return "none";
    };
    if (!journal.replayable) {
      return fail();
    }

    const into = instances.takeSpare();
    if (into === null) {
      if (instances.tellSpareFailed()) {
        return fail();
      }

      instances.prepareSpare();
      return "moving";
    }

    return rebuilds.start(into, waiting) ? "moving" : fail();
  }

  /** Whether every ABC of `r`'s chain, as it is now, was given. */
  private givenAll(r: Revival): boolean {
    const { journal } = this;
    const chain = evictedChain(this.instances.wasm, r.appDomain);
    for (let index = 0; index < journal.added; index++) {
      if (chain.has(journal.domainOf(index) ?? -1) && !r.abcs.has(index)) {
        return false;
      }
    }

    return true;
  }

  /**
   * The ABCs of evicted domain `appDomain` and its evicted ancestors, the
   * first a child of a live one, among `abcs`, copied: each must be there,
   * else the revival throws, as reviveDomain does when it cannot revive.
   */
  private chainAbcs(appDomain: number, abcs: Map<number, Uint8Array>): Map<number, Uint8Array> {
    const { journal } = this;
    const { wasm } = this.instances;
    const chain = evictedChain(wasm, appDomain);
    const top = [...chain].pop() ?? appDomain;
    let missing = false;
    const owned = new Map<number, Uint8Array>();
    for (let index = 0; index < journal.added; index++) {
      if (chain.has(journal.domainOf(index) ?? -1)) {
        const bytes = abcs.get(index);
        if (bytes === undefined) {
          missing = true;
        } else {
          owned.set(index, new Uint8Array(bytes));
        }
      }
    }

    if (missing || wasm.domainState(wasm.domainParent(top)) !== 0) {
      throw notRevived(appDomain);
    }

    return owned;
  }

  /**
   * Whether the domain, with the chain a revival links again, its ABCs
   * `abcs`, is large enough that the revival's rebuild goes to a move
   * rather than block: a small domain reviving a large chain rebuilds as
   * long as one that was large all along.
   */
  private steps(abcs: Map<number, Uint8Array>): boolean {
    if (!this.journal.replayable || this.rebuilds.moveRefused) {
      return false;
    }

    let weight = 0;
    for (const bytes of abcs.values()) {
      weight += REVIVED_Weight * bytes.length;
    }

    return !this.rebuilds.isSmall(weight);
  }
}

function notRevived(appDomain: number): Error {
  return new Error(
    `application domain ${appDomain}: not evicted, its parent not live, or an ABC of it not given`,
  );
}
