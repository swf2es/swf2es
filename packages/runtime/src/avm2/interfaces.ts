// An interface's methods by the names it declares them by: for a host, which
// knows only those, and for the calls compiled code cannot make by the alias
// each class that implements the interface has of a method (ClassDesc.aliases),
// which go by the key the receiver's class keeps its own method under.

import type { AsObject, ClassDesc, Value } from "./descriptors.js";
import { type Multiname, qname } from "./names.js";
import type { Runtime } from "./runtime.js";
import { BIND_Method, boundKey, type Traits } from "./traits.js";

/** Hosts know the declared method name. Its interface namespace can
 * bind to a different implementation from the public method. */
export function interfaceMethod(rt: Runtime, iface: AsObject, member: string): Multiname {
  const desc = iface.$desc as ClassDesc;
  for (const [ns, , name, b] of desc.instance.bindings) {
    if (name === member && (b & 7) === BIND_Method) {
      return qname(ns, name);
    }
  }

  throw rt.error("TypeError", 1006, "method");
}

/** The name the layout of interface `iface` gives its method of dispatch id `disp`. */
export function methodAt(rt: Runtime, iface: AsObject, disp: number): Multiname {
  const desc = iface.$desc as ClassDesc;
  for (const [ns, , name, b] of desc.instance.bindings) {
    if (b >> 3 === disp && (b & 7) === BIND_Method) {
      return qname(ns, name);
    }
  }

  throw rt.error("TypeError", 1006, "method");
}

/**
 * Runtime.interfaceKey where `o`'s traits have none for the interface yet,
 * or were last called through another: found by the method's name, and kept.
 */
export function findInterfaceKey(rt: Runtime, cls: AsObject, disp: number, o: Value): string {
  const it: Traits = cls.$it;
  const traits = rt.traitsOf(o);
  traits.interfaceKeys ??= new Map();
  let keys = traits.interfaceKeys.get(it);
  if (!keys) {
    keys = [];
    traits.interfaceKeys.set(it, keys);
  }

  traits.lastInterface = it;
  traits.lastInterfaceKeys = keys;
  let key = keys[disp];
  if (key === undefined) {
    // A class that implements the interface binds its name to a
    // method (checkInterfaces); anything else is not a function.
    const mn = methodAt(rt, cls, disp);
    const own = traits.find(mn);
    if ((own & 7) !== BIND_Method) {
      throw rt.error("TypeError", 1006, mn.name);
    }

    key = boundKey(own >> 3);
    keys[disp] = key;
  }

  return key;
}
