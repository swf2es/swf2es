/** What of the domain is evicted (Codegen.evictDomain): an application domain's chain, an ABC. */
import type { Bound } from "./instances.js";
import type { Journal } from "./journal.js";

/** Domain `appDomain` and its evicted ancestors, the last a child of a live one. */
export function evictedChain(wasm: Bound, appDomain: number): Set<number> {
  const chain = new Set<number>();
  for (let d = appDomain; d > 0 && wasm.domainState(d) === 1; d = wasm.domainParent(d)) {
    chain.add(d);
  }

  return chain;
}

/** Whether `index` is an ABC's, of an evicted domain. */
export function evictedAbc(wasm: Bound, journal: Journal, index: number): boolean {
  return (
    Number.isInteger(index) &&
    index >= 0 &&
    index < journal.added &&
    wasm.domainState(journal.domainOf(index) ?? -1) === 1
  );
}
