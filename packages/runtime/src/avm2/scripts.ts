// A script's global object, made from its descriptor as newClass makes a
// class object from a class's (classes.ts). The Runtime finds the script and
// runs its initializer (Runtime.initScript).

import { withId } from "./classes.js";
import type { AsObject } from "./descriptors.js";
import type { Script } from "./domain.js";
import { installMethod } from "./method-factories.js";
import { publicNs } from "./names.js";
import { invalidate } from "./property-cache.js";
import type { Runtime } from "./runtime.js";
import { Traits } from "./traits.js";

/** The global object of `script`, which has none yet (Runtime.globalOf). */
export function newGlobal(rt: Runtime, script: Script): AsObject {
  if (script.desc.traits.error) {
    throw rt.error("VerifyError", script.desc.traits.error);
  }

  const traits = new Traits("global", rt.objectTraits);
  traits.dynamic = true;
  traits.isGlobal = true;
  traits.abc = script.abc;
  traits.describe(script.desc.traits);
  const g = traits.instance();
  // As the script's initializer, its methods run in an empty scope chain,
  // as avmplus' script traits' declaring scope is, and as the compiler
  // indexes the scopes their closures capture: the global object is
  // only what they push. Their default XML namespace is the public one,
  // whatever is set where the script is first needed, as avmplus makes a
  // script's scope chain (ScriptEnv::createScriptScope).
  for (const [d, factory, id, , params] of script.desc.traits.methods) {
    const method = withId(factory(rt.empty, rt.scriptSuper, publicNs), id);
    rt.keepStatic(factory, method);
    installMethod(rt, traits, d, method, factory, params);
  }

  // Caches keep the methods.
  invalidate();

  return g;
}
