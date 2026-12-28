// AsBroadcaster, which Flash writes in ActionScript and Ruffle in Rust
// (https://github.com/ruffle-rs/ruffle, core/src/avm1/globals/
// as_broadcaster.rs: MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC
// and Ruffle contributors), here in TypeScript as adl runs it (docs/avm1.md,
// "AsBroadcaster"): addListener removes the listener, then pushes it, so
// it comes last; removeListener splices out the first one equal to it;
// initialize copies AsBroadcaster's addListener and removeListener onto
// the object and gives it a new broadcastMessage, each hidden from SWF 5.

import {
  Avm1Function,
  Avm1Object,
  callMember,
  DONT_DELETE,
  DONT_ENUM,
  get,
  invoke,
  lengthOf,
  methodDepth,
  type Native,
  set,
  VERSION_6,
} from "../objects.js";
import { looselyEquals } from "../operators.js";
import type { Realm } from "../realm.js";
import { stringOf, toNumber, type Value } from "../values.js";

/** The attributes ASSetPropFlags(o, names, 131) gives a broadcaster's members. */
const HIDDEN = DONT_ENUM | DONT_DELETE | VERSION_6;

/** `o.name(...args)`, as code calls a method. */
function callMethod(o: Value, name: string, args: Value[], realm: Realm, version: number): Value {
  if (o instanceof Avm1Object) {
    return callMember(o, name, args, version);
  }

  if (o === undefined || o === null) {
    return undefined;
  }

  return invoke(realm.primitiveMember(o as string, name, version), o, args, version, 1);
}

/** broadcastMessage(name, ...args), ASnative(101, 12): each listener's method of that name called, the listeners as they were. */
export function broadcast(realm: Realm): Native {
  return (self, args, version) => {
    if (args.length === 0) {
      return undefined;
    }

    return broadcastMessage(realm, self, stringOf(args[0], version), args.slice(1), version);
  };
}

/**
 * `self`'s broadcastMessage of `name` with `rest`, as the player sends Key's
 * and Mouse's: undefined where it has no listeners, null ones and
 * undefined ones aside, else true. A listener
 * `removed` says is a clip taken off the display list hears nothing: a
 * clip is found by its path, at which there is none (the corpus's
 * `string_paths_keyevents`). The player is told of the broadcast after its
 * listeners, whatever they threw (Realm.called).
 */
export function broadcastMessage(
  realm: Realm,
  self: Avm1Object,
  name: string,
  rest: Value[],
  version: number,
  removed?: (listener: Avm1Object) => boolean,
): Value {
  try {
    return tellListeners(realm, self, name, rest, version, removed);
  } finally {
    realm.shared.called(self, name, rest);
  }
}

function tellListeners(
  realm: Realm,
  self: Avm1Object,
  name: string,
  rest: Value[],
  version: number,
  removed: ((listener: Avm1Object) => boolean) | undefined,
): Value {
  const listeners = get(self, "_listeners", version);
  if (!(listeners instanceof Avm1Object)) {
    return undefined;
  }

  const n = lengthOf(listeners, version);
  if (n <= 0) {
    return undefined;
  }

  // From SWF 7 the listeners as the call found them; up to 6 the array as it is
  // by then, so that one a listener removes is not called (adl).
  const snapshot: Value[] | null = version >= 7 ? [] : null;
  if (snapshot !== null) {
    for (let i = 0; i < n; i++) {
      snapshot.push(get(listeners, String(i), version));
    }
  }

  let result: Value;
  for (let i = 0; i < n; i++) {
    const heard = snapshot === null ? get(listeners, String(i), version) : snapshot[i];
    if (heard === undefined || heard === null) {
      continue;
    }

    result = true;
    // A string or a number hears as its class's object (Flash Player 32).
    const listener = heard instanceof Avm1Object ? heard : realm.box(heard, version);
    if (removed?.(listener)) {
      continue;
    }

    if (name === "") {
      invoke(listener, listener, rest, version);
      continue;
    }

    const method = get(listener, name, version, listener, false);
    try {
      invoke(method, listener, rest, version, methodDepth(version));
    } finally {
      // A text field, its own first listener, is told of once, after the rest.
      if (listener !== self) {
        realm.shared.called(listener, name, rest);
      }
    }
  }

  return result;
}

/**
 * The version the player broadcasts at for a movie of `version`, and
 * makes its broadcasters at: their functions and `_listeners` are hidden
 * from SWF 5 by their flags, but there for the SWF 6 movies a SWF 5 movie
 * loads, whose listeners hear what the player sends (adl).
 */
export function broadcastVersion(version: number): number {
  return Math.max(version, 6);
}

/**
 * `o` made a broadcaster, as AsBroadcaster.initialize makes it: its
 * broadcastMessage, addListener, removeListener and an empty `_listeners`,
 * hidden from SWF 5 as ASSetPropFlags(o, names, 131) hides them. Hidden,
 * not missing: for a SWF 5, as for the player's Key and Mouse that a
 * SWF 5 movie made, they are AsBroadcaster's functions all the same,
 * which a SWF 6 movie it loads calls, and clearing the flags shows (adl).
 * addListener and removeListener are those of `from`: a script's
 * initialize reads them of what `_global.AsBroadcaster` is by then.
 */
export function initializeBroadcaster(
  o: Avm1Object,
  realm: Realm,
  swfVersion: number,
  from: Value = realm.AsBroadcaster.constr,
): void {
  const version = broadcastVersion(swfVersion);
  const method = (name: string) =>
    from instanceof Avm1Object ? get(from, name, version) : undefined;
  const install = (name: string, value: Value) => {
    set(o, name, value, version);
    const p = o.own(name, version);
    if (p !== undefined) {
      p.flags |= HIDDEN;
    }
  };
  install("broadcastMessage", realm.method(broadcast(realm)));
  install("addListener", method("addListener"));
  install("removeListener", method("removeListener"));
  install("_listeners", realm.newArray([], version));
}

/**
 * `o`'s own `_listeners`, itself the first where it `hears` what it tells,
 * as TextField's constructor makes them, its prototype the broadcaster
 * (Flash Player 32).
 */
export function ownListeners(o: Avm1Object, realm: Realm, version: number, hears = true): void {
  o.define("_listeners", realm.newArray(hears ? [o] : [], version), HIDDEN);
}

export function broadcasterClass(realm: Realm): { constr: Avm1Function; proto: Avm1Object } {
  const proto = new Avm1Object();
  const constr = new Avm1Function(
    undefined,
    realm,
    () => undefined,
    (self) => self,
  );
  // `prototype` last, as adl lists it.
  constr.define("constructor", realm.Function, DONT_ENUM | DONT_DELETE);
  constr.define("__proto__", realm.functionProto, DONT_ENUM | DONT_DELETE | VERSION_6);
  constr.define("prototype", proto, DONT_ENUM | DONT_DELETE | VERSION_6);
  proto.define("constructor", constr, DONT_ENUM | DONT_DELETE);
  proto.define("__proto__", realm.objectProto, DONT_ENUM | DONT_DELETE);

  const flags = HIDDEN;
  constr.define("broadcastMessage", realm.method(broadcast(realm)), flags);
  constr.define(
    "addListener",
    realm.method((self, args, version) => {
      const listener = args.length > 0 ? args[0] : undefined;
      callMethod(self, "removeListener", [listener], realm, version);
      callMethod(get(self, "_listeners", version), "push", [listener], realm, version);
      return true;
    }),
    flags,
  );
  constr.define(
    "removeListener",
    realm.method((self, args, version) => {
      const listener = args.length > 0 ? args[0] : undefined;
      const listeners = get(self, "_listeners", version);
      if (!(listeners instanceof Avm1Object)) {
        return false;
      }

      const more = (i: number) => i < (toNumber(get(listeners, "length", version), version) | 0);
      for (let i = 0; more(i); i++) {
        if (looselyEquals(get(listeners, String(i), version), listener, version)) {
          callMethod(listeners, "splice", [i, 1], realm, version);
          return true;
        }
      }

      return false;
    }),
    flags,
  );
  constr.define(
    "initialize",
    realm.method((_, args, version) => {
      const o = args.length > 0 ? args[0] : undefined;
      if (o instanceof Avm1Object) {
        const from = get(realm.global, "AsBroadcaster", broadcastVersion(version));
        initializeBroadcaster(o, realm, version, from);
      }

      return undefined;
    }),
    flags,
  );

  return { constr, proto };
}
