/**
 * How the compiler goes on after a panic, or any other trap, which leaves
 * its instance dead (CodegenPanic, zig.ts): the domain is made again in
 * another instance from the journal, and the call that panicked fails alone.
 * docs/zig-codegen.md, section 7, tells why nothing is read of the dead one.
 */
import type { Codegen } from "./api.js";
import type { Bound, Instances } from "./instances.js";
import type { Journal } from "./journal.js";
import type { Rebuilds } from "./rebuilds.js";
import { CodegenPanic } from "./zig.js";

/** What a lost domain does not stop (see recovering): a reset, AVM1, and what reads no domain. */
const DOMAINLESS = new Set([
  "reset",
  "abcVersion",
  "compileActions",
  "compileActionsModule",
  "compileActionBlocks",
  "compileActionUnit",
  "releaseActions",
  "heldActions",
  "memoryBytes",
  "usage",
]);

/**
 * What the other calls answer of a lost domain, where they do not throw.
 * The player drops a domain from a FinalizationRegistry's callback, and
 * compacts from a timer, where a throw would go nowhere: a lost domain has
 * nothing to drop, nor to compact; and it has no context until the next
 * reset.
 */
const LOST_ANSWERS = new Map<string, unknown>([
  ["dropDomain", undefined],
  ["compact", false],
  ["compactStep", "none"],
  ["context", null],
]);

/** The VerifyError an ABC whose load panicked Zig's compiler is rejected with: kCorruptABCError. */
const PANICKED_ABC = 1107;

/**
 * `api`, each method of which recovers from a panic of the compiler: an
 * ABC whose load panicked is rejected as a corrupt one is, and any other
 * call that panicked throws a plain Error, the compiler going on. Where
 * recovery cannot be, the domain is lost, but not the compiler: it goes
 * on in a fresh instance, for a reset and what needs no domain (AVM1),
 * and the domain's calls throw until the next reset.
 */
export function recovering(
  api: Codegen,
  instances: Instances,
  journal: Journal,
  rebuilds: Rebuilds,
): Codegen {
  // Whether the domain was lost to a panic recovery could not undo (see fresh).
  let lost = false;
  const recover = (): boolean => {
    // A move's spare was to catch up from the journal this replaces.
    rebuilds.abort("superseded");
    if (!journal.replayable) {
      return false;
    }

    let into: Bound;
    try {
      into = instances.takeAnother();
      journal.replayInto(into);
    } catch {
      journal.lose();
      return false;
    }

    instances.replace(into);
    return true;
  };
  const fresh = () => {
    rebuilds.abort("superseded");
    instances.replace(instances.takeAnother());
  };
  const descriptors = Object.getOwnPropertyDescriptors(api);
  for (const [name, descriptor] of Object.entries(descriptors)) {
    const method = descriptor.value;
    if (typeof method !== "function") {
      continue;
    }

    const domainless = DOMAINLESS.has(name);
    descriptor.value = (...args: unknown[]) => {
      // An instance left dead outside a call of this wrapper (a finalizer's
      // release) is recovered from first, or given way to.
      if (instances.wasm.panicked() !== null && !recover()) {
        fresh();
        lost = true;
      }

      if (lost && LOST_ANSWERS.has(name)) {
        return LOST_ANSWERS.get(name);
      }

      if (lost && !domainless) {
        throw new Error(
          `${name}: the compiler's domain was lost to a panic it could not recover from; reset it`,
        );
      }

      try {
        const result = method.apply(api, args);
        if (name === "reset") {
          lost = false;
        }

        return result;
      } catch (error) {
        if (!(error instanceof CodegenPanic)) {
          throw error;
        }

        if (!recover()) {
          // A reset that panicked too: what the wrapper keeps of the domain
          // (its ABCs, journal, checkpoint and API version) is the dead one's.
          fresh();
          lost = true;
          throw new Error(
            `${name}: ${error.message}; the compiler went on in a new instance, its domain lost`,
          );
        }

        if (name === "add") {
          return PANICKED_ABC;
        }

        throw new Error(`${name}: ${error.message}; the compiler went on in a new instance`);
      }
    };
  }

  return Object.defineProperties({}, descriptors) as Codegen;
}
