// Scope chains: which of a chain's objects has a name, the innermost first,
// as findproperty asks of the scopes a function was made in
// (Runtime.findProperty), and the chain of a function made in chains of
// different lengths.

import type { AsObject, Scope, Value } from "./descriptors.js";
import type { Multiname } from "./names.js";
import { epoch, NO_CACHE, ScopeFinds } from "./property-cache.js";
import type { Runtime } from "./runtime.js";

/**
 * The scopes a contested function's chain has past those all its creators'
 * chains share, in one entry of the chain (Runtime.packScope): `w` has a bit
 * for each that is a with scope, as a Scope's has.
 */
class ScopePack {
  constructor(
    readonly scopes: Value[],
    readonly w: number,
  ) {}
}

/** Whether a chain or a pack, `scopes` with bits `w`, has a with scope, in a pack in it too. */
function hasWith(scopes: Value[], w: number): boolean {
  for (let i = 0; i < scopes.length; i++) {
    const o = scopes[i];
    if (o instanceof ScopePack ? hasWith(o.scopes, o.w) : (w >> i) & 1) {
      return true;
    }
  }

  return false;
}

/**
 * `chain` for a contested function whose creators' chains differ in
 * length (the codegen's Scope.merged): its first `at` entries, which all
 * of them have, then one entry holding the rest, a ScopePack, searched in
 * its place. The function's chain is then as long whichever creator made
 * it, and what it creates finds its own scopes where it was compiled to.
 * Called by compiled code.
 */
export function packScope(chain: Scope, at: number): Scope {
  const packed = chain.slice(0, at) as Scope;
  packed.push(new ScopePack(chain.slice(at), chain.w >>> at) as never);
  packed.w = (chain.w & ((1 << at) - 1)) | (1 << at);
  packed.found = undefined;
  return packed;
}

/**
 * The innermost object of a captured chain that has `mn`, or null: kept
 * on a chain without a with scope (ScopeFinds), as a function whose
 * chain the compiler could not type, such as one made where chains of
 * different lengths meet, looks its names up each time it runs.
 */
export function outerScopeOf(rt: Runtime, outer: Scope, mn: Multiname): AsObject | null {
  let finds = outer.found;
  if (finds === undefined) {
    finds = hasWith(outer, outer.w) ? null : new ScopeFinds();
    outer.found = finds;
  }

  // A name made at run time is a new one each time: keeping it would only grow the map.
  if (finds === null || mn.cache === NO_CACHE) {
    return searchOuter(rt, outer, mn);
  }

  if (finds.epoch !== epoch()) {
    finds.clear();
    finds.epoch = epoch();
  }

  let o = finds.get(mn);
  if (o === undefined) {
    o = searchOuter(rt, outer, mn);
    finds.set(mn, o);
  }

  return o;
}

function searchOuter(rt: Runtime, outer: Scope, mn: Multiname): AsObject | null {
  for (let i = outer.length - 1; i >= 0; i--) {
    const o = outer[i];
    if (o instanceof ScopePack) {
      const found = packHas(rt, o, mn);
      if (found !== undefined) {
        return found;
      }
    } else if (scopeHas(rt, o, mn, (outer.w >> i) & 1)) {
      return o;
    }
  }

  return null;
}

/** The innermost scope of a pack that has `mn`, a pack in it searched in turn; undefined if none has. */
function packHas(rt: Runtime, pack: ScopePack, mn: Multiname): AsObject | undefined {
  for (let i = pack.scopes.length - 1; i >= 0; i--) {
    const o = pack.scopes[i];
    if (o instanceof ScopePack) {
      const found = packHas(rt, o, mn);
      if (found !== undefined) {
        return found;
      }
    } else if (scopeHas(rt, o as AsObject, mn, (pack.w >> i) & 1)) {
      return o as AsObject;
    }
  }

  return undefined;
}

export function scopeHas(rt: Runtime, o: AsObject, mn: Multiname, isWith: number): boolean {
  if (isWith) {
    return rt.withHas(o, mn);
  }

  return rt.traitsOf(o).find(mn) !== 0;
}
