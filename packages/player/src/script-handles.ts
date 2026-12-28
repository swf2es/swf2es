// Page handles and frame subscriptions, for the page's scripting of either
// ActionScript VM (@swf2es/web) and a test's (avm1-testing.ts).
export type Value = string | number | boolean | null | undefined | object;

export interface Handles {
  targets: WeakMap<object, object>;
  handles: WeakMap<object, object>;
}

// All state lives in the weak maps. A frozen empty target keeps the
// page from defining properties that shadow the movie object's members.
const shell: object = Object.freeze(Object.create(null));

export function handle(
  b: Handles,
  raw: object,
  callable: boolean,
  members: ProxyHandler<object>,
): object {
  let handle: object;
  if (callable) {
    // Each callable needs a target of its own for the apply trap.
    const fn = () => {};
    b.targets.set(fn, raw);
    handle = new Proxy(fn, members);
  } else {
    handle = new Proxy(shell, members);
  }

  b.targets.set(handle, raw);
  b.handles.set(raw, handle);
  return handle;
}

export function argument(b: Handles, value: unknown): Value {
  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  const target = b.targets.get(value as object);
  if (!target) {
    throw new TypeError("swf2es: expected a primitive or a handle from this movie");
  }

  return target;
}

/**
 * What a page function the movie called returned, as a value of the movie:
 * nothing for a Promise, so that an async function can be a handler, whose
 * rejection the browser tells of as any other's.
 */
export function returned(b: Handles, value: unknown, fn: { readonly name: string }): Value {
  if (value instanceof Promise) {
    return undefined;
  }

  try {
    return argument(b, value);
  } catch {
    const name = fn.name ? ` ${JSON.stringify(fn.name)}` : "";
    throw new TypeError(
      `swf2es: the page's function${name} returned neither a primitive nor a handle from this movie`,
    );
  }
}

// Reuse the rest parameter array. In particular, never put a page's own
// functions or objects into ActionScript slots or constructor arguments.
export function unwrap(b: Handles, args: unknown[]): asserts args is Value[] {
  for (let i = 0; i < args.length; i++) {
    args[i] = argument(b, args[i]);
  }
}

type Listener = { call: (() => void) | null };

/** What tells the page of an error of its listeners': as an uncaught one of its own by default. */
const reported = (error: unknown): void => reportError(error);

/**
 * Listeners called each frame. `attach` has the movie call what it is given
 * from then on, nothing with null, and is false once the movie is unloaded.
 */
export function frameListeners(
  attach: (notify: (() => void) | null) => boolean,
  report: (error: unknown) => void = reported,
) {
  let listeners: Listener[] = [];

  function notify() {
    // Replace the list on subscription changes only. A listener added
    // mid-frame waits for the next one, a removed one stops immediately.
    const batch = listeners;
    for (let i = 0; i < batch.length; i++) {
      const fn = batch[i].call;
      try {
        fn?.();
      } catch (error) {
        report(error);
      }
    }
  }

  return {
    clear() {
      attach(null);
      for (const listener of listeners) {
        listener.call = null;
      }
      listeners = [];
    },
    onFrame(fn: () => void) {
      if (typeof fn !== "function") {
        throw new TypeError("swf2es: expected a frame listener");
      }

      if (!attach(notify)) {
        throw new Error("swf2es: this movie has been unloaded");
      }

      const listener: Listener = { call: fn };
      listeners = [...listeners, listener];
      return () => {
        if (listener.call) {
          listener.call = null;
          listeners = listeners.filter((entry) => entry !== listener);
          if (!listeners.length) {
            attach(null);
          }
        }
      };
    },
  };
}
