// The factories of methods whose bodies are not generated, as a module binds
// them through Runtime.native, noBody, unverified and verifyError; and the
// methods any factory makes, installed on a class's or a script's prototype:
// once, when a module loads or a class is made, never on a call.

import type {
  AsObject,
  Factory,
  Method,
  Scope,
  TraitsDesc,
  TypeRef,
  Value,
} from "./descriptors.js";
import type { Namespace } from "./names.js";
import type { Runtime } from "./runtime.js";
import { boundKey, methodKey, type Traits, untypedSetKey } from "./traits.js";

/**
 * A native with argument counts to check, when it has any, its declared
 * parameter count (see nativeFactory), and, when it declares a typed
 * parameter, the types to coerce a call's arguments to where the compiler
 * did not (see installMethod).
 */
export type CountedMethod = Method & {
  $min?: number;
  $max?: number;
  $length?: number;
  $coerce?: TypeRef[];
  /** On a hook's wrapper, the method it stands for (method-hooks.ts). */
  $original?: Method;
};

/** Factories nativeFactory made, whose methods' arguments installMethod has coerced. */
const natives = new WeakSet<Factory>();

/** A native a class declares, by its key: the class, "#" for an instance's or "." for a static one. */
const MEMBER =
  /^((?:[\w.]+::)?\w+)([#.])(?:([\w.]+(?::\w+)?)::)?(?:(set|get):)?(?:([\w.]+(?::\w+)?)::)?(\w+)$/;

/**
 * The frame Flash's stack traces have for the native of key `name`, its
 * part before the name and whether it is an accessor: "pkg::Class/m" for an
 * instance's, "pkg::Class$/m" for a static one and "global/pkg::f" for a
 * package's function. The declaring class's private namespace is absent
 * from it. Null for a member of any other namespace.
 */
function nativeFrame(
  name: string,
): { owner: string; accessor: string | undefined; name: string } | null {
  const match = MEMBER.exec(name);
  if (match) {
    const [, owner, side, before, accessor, after] = match;
    const space = before ?? after;
    if (space === undefined || space === owner.replace("::", ":")) {
      return { owner: side === "." ? `${owner}$` : owner, accessor, name: match[6] };
    }
  }

  return /^(?:[\w.]+::)?\w+$/.test(name) ? { owner: "global", accessor: undefined, name } : null;
}

// Flash includes natives in Error.getStackTrace(). Give each the same
// encoding as a compiled method, prefixed with $N (errors.ts). A native function
// can serve more than one binding, so the name belongs to the entry here.
function debugNative(name: string, method: Method): Method {
  const frame = nativeFrame(name);
  if (frame === null) {
    return method;
  }

  const spelled = (part: string) =>
    part.replaceAll("$", "$$$$").replaceAll(".", "$$d").replaceAll(":", "$$c");
  const kind = frame.accessor ? `${frame.accessor}$w` : "";
  const id = `$N${spelled(frame.owner)}$s${kind}${spelled(frame.name)}`;

  // Check for undefined after calls that return a value. Otherwise the
  // browser build folds the return into a tail call and WebKit loses the frame.
  let wrapper: CountedMethod & { displayName?: string };
  switch (frame.accessor) {
    case "set":
      wrapper = {
        [id](this: Value, value: Value) {
          method.call(this, value);
        },
      }[id];
      break;
    case "get":
      wrapper = {
        [id](this: Value) {
          const result = method.call(this);

          return result === undefined ? undefined : result;
        },
      }[id];
      break;
    default:
      wrapper = {
        [id](this: Value, ...args: Value[]) {
          const result = Reflect.apply(method, this, args);

          return result === undefined ? undefined : result;
        },
      }[id];

      // Variadic methods have no fixed parameter count to install below.
      wrapper.$length = (method as CountedMethod).$length ?? method.length;
  }

  // JavaScriptCore omits a computed method name from Error.stack without this.
  wrapper.displayName = id;

  return wrapper;
}

/** A native method, bound by its name; one the runtime lacks throws when called. */
export function nativeFactory(rt: Runtime, name: string, required: number, max: number): Factory {
  const make = rt.natives[name];
  if (!make) {
    return () => () => {
      throw rt.unsupported(`native ${name}`);
    };
  }

  let f: Method | null = null;
  const factory: Factory = () => {
    if (!f) {
      f = make(rt);
      if (rt.debugger) {
        f = debugNative(name, f);
      }

      // Checked where a call was not bound (callBound, methodClosure): the
      // verifier binds only a call its argument count fits.
      if (required > 0 || max >= 0) {
        (f as CountedMethod).$min = required;
        (f as CountedMethod).$max = max;
      }

      // Its Function.length is the ABC's parameter count, as avmplus'
      // (FunctionClass.cpp), not what the JavaScript declares: a native
      // with optional parameters gives them defaults, which length skips.
      if (max >= 0) {
        (f as CountedMethod).$length = max;
      }
    }

    return f;
  };
  natives.add(factory);
  return factory;
}

/** Whether `factory` makes a native, not compiled code. */
export function isNativeFactory(factory: Factory): boolean {
  return natives.has(factory);
}

/**
 * Makes the methods a class or a script declares for `traits`, in scope
 * chain `scope` and with base `sup`, and installs them (installMethod); the
 * default XML namespace they see is `dxns`, or without it the current one.
 */
export function installMethods(
  rt: Runtime,
  traits: Traits,
  methods: TraitsDesc["methods"],
  scope: Scope,
  sup: AsObject | null,
  dxns?: Namespace,
): void {
  for (const [d, factory, id, , params] of methods) {
    const method: Method & { $id?: number } = factory(scope, sup, dxns);
    // A closure of the method keeps its id.
    method.$id = id;
    rt.keepStatic(factory, method);
    installMethod(rt, traits, d, method, factory, params);
  }
}

/**
 * `f`, a method `factory` made, installed in `traits`' prototype at dispatch id `d`,
 * with what a call the compiler did not bind needs to coerce its arguments
 * by its declared `params`, if it is a native that declares a typed one.
 * avmplus coerces a native's arguments on entry, however it was called, so
 * that one of another class is TypeError 1034; a compiled call bound to it
 * has coerced them already, and calls it as it is, so only the runtime's
 * untyped paths pay: callBound, by the types kept on `f`; and an untyped
 * set, through a wrapper this runtime's `proto` keeps at untypedSetKey(d),
 * which a method that needs none hides from its base's.
 */
export function installMethod(
  rt: Runtime,
  traits: Traits,
  d: number,
  f: Method,
  factory: Factory,
  params: TypeRef[],
): void {
  const proto = traits.methodHome(3);
  const bound = (f as Method & { $bound?: Method }).$bound ?? f;
  const typed = natives.has(factory) && params.some((t) => t !== null);
  if (typed) {
    f = coercedNative(f, params);
  }

  proto[methodKey(d)] = f;
  proto[boundKey(d)] = bound;
  rt.installed(f, bound, traits, d, !natives.has(factory));
  const key = untypedSetKey(d);
  if (!typed) {
    if (key in proto) {
      proto[key] = undefined;
    }

    return;
  }

  const type = params[0];
  if (type === null) {
    proto[key] = undefined;
  } else {
    proto[key] =
      typeof type === "string"
        ? function (this: Value, v: Value): Value {
            return bound.call(this, rt.coerce(v, type));
          }
        : function (this: Value, v: Value): Value {
            return bound.call(this, rt.coerceTo(v, type));
          };
  }
}

/**
 * Native `f` with `params`' types for callBound to coerce its arguments by.
 * A function that serves another binding too, or another runtime, whose
 * classes are not this one's, keeps the types it has unless they say the
 * same, and this binding gets a function of its own that calls it.
 */
function coercedNative(f: CountedMethod, params: TypeRef[]): Method {
  const types = f.$coerce;
  if (
    types !== undefined &&
    (types.length !== params.length || types.some((t, i) => t !== params[i]))
  ) {
    const own: CountedMethod & { $id?: number } = function (this: Value, ...args: Value[]): Value {
      return Reflect.apply(f, this, args);
    };
    own.$length = f.$length ?? f.length;
    own.$id = (f as Method & { $id?: number }).$id;
    own.$min = f.$min;
    own.$max = f.$max;
    f = own;
  }

  f.$coerce = params;
  // callBound coerces only a method with counts.
  f.$min ??= 0;
  f.$max ??= -1;
  return f;
}

/** A method with no body, as an interface's: VerifyError 1001, naming it, when called. */
export function noBodyFactory(rt: Runtime, name: string): Factory {
  return () => () => {
    throw rt.error("VerifyError", 1001, name);
  };
}

/** A method the compiler did not verify. */
export function unverifiedFactory(rt: Runtime): Factory {
  return () => () => {
    throw rt.unsupported("a method the compiler did not verify");
  };
}

/** A method the verifier rejected with VerifyError `id` and its message's `args`, thrown when it is called. */
export function verifyErrorFactory(rt: Runtime, id: number, args: Value[]): Factory {
  return () => () => {
    throw rt.error("VerifyError", id, ...args);
  };
}
