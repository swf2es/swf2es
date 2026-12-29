// The references by which types are named (ClassRef and VectorRef, in
// traits.ts), and the classes they stand for: the class of one, found the
// first time it is asked for; the one that stands for a class at hand; and
// the one a name after `is` or `as` tests against.

import type { Abc, AsObject, TypeRef, Value } from "./descriptors.js";
import { findDefinition } from "./domain.js";
import {
  type Multiname,
  NS_Public,
  namespace,
  publicNs,
  qname,
  type TestType,
  TypeName,
} from "./names.js";
import type { Runtime } from "./runtime.js";
import { ClassRef, VectorRef } from "./traits.js";

/** The class `ref` names, which has none yet (Runtime.resolve), kept on it once it can be. */
export function resolveRef(rt: Runtime, ref: ClassRef | VectorRef): AsObject {
  if (ref instanceof VectorRef) {
    const vector = rt.resolve(rt.cls(namespace(NS_Public, "__AS3__.vec"), "Vector"));
    ref.cls = rt.applyType(vector, [ref.param === null ? null : rt.classOf(ref.param)]);
    return ref.cls;
  }

  // Its name as a type, as avmplus finds traits (see findScript).
  const mn = qname(ref.ns, ref.name);
  mn.domain = ref.domain === rt.root ? null : ref.domain;
  const script = rt.findScript(mn, true);
  if (!script) {
    throw rt.error("ReferenceError", 1065, mn.errorName);
  }

  let cls: Value = rt.getProperty(rt.initScript(script), mn);
  if (cls === null || cls === undefined || !cls.$it) {
    cls = rt.defining.get(ref.ns.uri ? `${ref.ns.uri}::${ref.name}` : ref.name);
    if (!cls) {
      throw rt.error("ReferenceError", 1065, mn.errorName);
    }

    // Not kept: the class is not yet where its name will find it.
    return cls;
  }

  ref.cls = cls;
  return cls;
}

const BUILTIN_REFS = new Set(["int", "uint", "Number", "float", "String", "Boolean", "Object"]);

/** The reference a coercion to class `cls` takes: a builtin's name, else the class's own. */
export function refOf(rt: Runtime, cls: AsObject): TypeRef {
  const name: string = cls.$it.name;
  // The builtins a coercion converts to go by name, as a module names them.
  if (BUILTIN_REFS.has(name)) {
    return name;
  }

  // The class's own reference: one by its name could find another class,
  // as in a domain that defines the name again.
  if (cls.$ref?.cls !== cls) {
    const i = name.lastIndexOf("::");
    const ns = i < 0 ? publicNs : namespace(NS_Public, name.slice(0, i));
    const abc = cls.$it.abc as Abc | null;
    cls.$ref = new ClassRef(ns, i < 0 ? name : name.slice(i + 2), abc?.domain ?? rt.root);
    cls.$ref.cls = cls;
  }

  return cls.$ref;
}

/**
 * What `is` and `as` test against by name `mn`. The verifier checks these
 * names before the method runs. Bind the type in its domain even for null,
 * but leave the defining script uninitialized until a value needs the
 * class object.
 */
export function bindTestType(rt: Runtime, mn: Multiname | TypeName): TestType {
  if (mn instanceof TypeName) {
    const base = bindTestType(rt, mn.baseName);
    const param = mn.param(0);
    const type = param ? bindTestType(rt, param) : null;

    // Like checkTypeName, only Vector specializes. Other bases give *.
    return base instanceof ClassRef &&
      base.name === "Vector" &&
      base.ns === namespace(NS_Public, "__AS3__.vec")
      ? new VectorRef(type)
      : null;
  }

  if (mn.elementName && mn.name === "void") {
    return "void";
  }

  const domain = mn.domain ?? rt.root;
  // The verifier can also see a class of the ABC's own that no script exports.
  const ns = findDefinition(domain, mn, true)?.ns ?? mn.namespaces[0];
  if (!ns || mn.name === null) {
    throw rt.error("ReferenceError", 1065, mn.errorName);
  }

  return new ClassRef(ns, mn.name, domain);
}
