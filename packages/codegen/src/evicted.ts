/** Which application domains are evicted together, and which ABCs are evicted (Codegen.evictDomain). */
import type { Bound } from "./instances.js";
import type { Journal } from "./journal.js";
import { EVICTED } from "./zig.js";

/** Domain `appDomain` and its evicted ancestors, the last a child of a live one. */
export function evictedChain(wasm: Bound, appDomain: number): Set<number> {
  const chain = new Set<number>();
  for (let d = appDomain; d > 0 && wasm.domainState(d) === EVICTED; d = wasm.domainParent(d)) {
    chain.add(d);
  }

  return chain;
}

/** The state of the application domain ABC `index` was added to (see LIVE), -1 where there is no such ABC. */
export function abcState(wasm: Bound, journal: Journal, index: number): number {
  const appDomain = journal.domainOf(index);
  return appDomain === undefined ? -1 : wasm.domainState(appDomain);
}
