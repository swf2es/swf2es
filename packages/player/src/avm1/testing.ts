// A test's access to an ActionScript 1 or 2 movie: a page's (page.ts), from
// before its first frame's scripts on, with hooks that wait for their
// functions, a call before and after each frame's scripts, and snapshots
// (docs/avm1.md, "A test's scripting").
import { avm1 } from "@swf2es/runtime";
import type { Container } from "../display/display.js";
import { frameListeners } from "../script-handles.js";
import type { Avm1 } from "./avm1.js";
import { type Avm1Call, type Avm1Clip, type Avm1Movie, pageControls } from "./page.js";
import { type Avm1Snapshot, Snapshots } from "./snapshot.js";
import { reached, stored, storedPath } from "./stored.js";

export type { Avm1Matrix, Avm1Snapshot } from "./snapshot.js";

/** One frame of the movie's, with the scripts and timers that run in it. */
export interface Avm1Tick {
  /** 0 for the first frame, which plays as the movie starts, and one more for each after it. */
  readonly number: number;
  /** What getTimer() gives as the frame's scripts start, in ms. */
  readonly time: number;
}

/** A hook that has had no function to run in the place of: what it was asked for. */
export interface Avm1UnattachedHook {
  readonly target: string | object;
  readonly member: string;
}

export interface Avm1TestMovie extends Avm1Movie {
  /**
   * Avm1Movie's hook, which here may name a function there is not yet: it
   * is on it as soon as the SWF sets one. A text that starts with `_root`,
   * `_levelN` or `_global` is the path of a clip or an object, "_root.hero",
   * whose hook goes with the path: to whatever ActionScript finds there
   * later, a clip made anew or what a movie loaded into it defines. Any
   * other text is a class's name, for its instances' functions, or with
   * "static " before `member` for its own.
   */
  hook<This = Avm1Clip>(
    target: string,
    member: string,
    hook: (call: Avm1Call<This>) => unknown,
  ): () => void;
  hook<Target extends object>(
    target: Target,
    member: string,
    hook: (call: Avm1Call<Target>) => unknown,
  ): () => void;
  /** The hooks not removed that have had no function so far, in the order added. */
  unattachedHooks(): Avm1UnattachedHook[];
  /**
   * What a clip or an object is now, by its path, "_root.hero", or its
   * reference, such as a hook's `call.self`; null where there is none. It
   * calls no getter and runs nothing that waits to run, not even in a hook.
   */
  snapshot(target: string | object | null): Avm1Snapshot | null;
  /** Before a frame's scripts and timers, the first frame's too. Returns a function that stops it. */
  beforeFrame(listener: (tick: Avm1Tick) => void): () => void;
  /** After a frame's scripts and timers, the first frame's too, and before any drawing. */
  onFrame(listener: (tick: Avm1Tick) => void): () => void;
}

/** What tells a test of its own errors, each once. */
export interface Avm1TestHost {
  /**
   * A hook, a checkpoint's or an event's listener threw, or a function of
   * `fn`'s threw what no ActionScript caught.
   */
  failed(error: unknown): void;
  /** An error `failed` may have been told of was thrown to the test itself, by the call it made. */
  delivered(error: unknown): void;
}

/** A test's access to the movie `vm` will play on `stage`, made before its first frame runs. */
export function avm1TestControls(vm: Avm1, stage: Container, host: Avm1TestHost): Avm1TestMovie {
  // One that goes on through ActionScript, and out of it uncaught, comes here again in the same
  // turn. In a later one it is another failure, though the test may throw the same object.
  const told = new Set<unknown>();
  let test: Avm1TestHost | null = host;
  const failed = (error: unknown): void => {
    if (told.has(error)) {
      return;
    }

    if (told.size === 0) {
      queueMicrotask(() => told.clear());
    }

    told.add(error);
    test?.failed(error);
  };
  // What is given here reaches the movie through `page` alone, so that a test that keeps it
  // keeps no movie that has ended.
  const page = pageControls(vm, stage, failed);
  const snapshots = new Snapshots();
  const unattached = new Set<Avm1UnattachedHook>();
  let ended = false;
  let tick: Avm1Tick = { number: -1, time: 0 };
  let opening: (() => void) | null = null;
  let closing: (() => void) | null = null;
  const before = frameListeners((notify) => {
    opening = notify;
    return !ended;
  }, failed);
  const after = frameListeners((notify) => {
    closing = notify;
    return !ended;
  }, failed);
  vm.fileLifetime.signal.addEventListener(
    "abort",
    () => {
      ended = true;
      // The code that ended it may still throw, but none runs after.
      queueMicrotask(() => {
        test = null;
      });
      before.clear();
      after.clear();
    },
    { once: true },
  );

  const { external } = vm;
  external.beforeFrame = (time) => {
    tick = Object.freeze({ number: tick.number + 1, time });
    opening?.();
  };
  external.afterFrame = () => closing?.();
  external.delivered = (error) => {
    told.delete(error);
    test?.delivered(error);
  };

  const listening =
    (frames: typeof before) =>
    (listener: (tick: Avm1Tick) => void): (() => void) => {
      if (typeof listener !== "function") {
        throw new TypeError("swf2es: expected a frame listener");
      }

      return frames.onFrame(() => listener(tick));
    };

  function hook(on: string | object, member: string, call: (call: Avm1Call<never>) => unknown) {
    const target = page.raw(on);
    if (typeof member !== "string" || typeof call !== "function") {
      throw new TypeError("swf2es: expected a function's name and a hook");
    }

    const entry = Object.freeze({ target: on, member });
    unattached.add(entry);
    const attached = () => {
      unattached.delete(entry);
    };
    try {
      const remove = page
        .vm()
        .external.hook(
          target,
          member,
          page.hooked(call as (call: Avm1Call<object>) => unknown),
          attached,
        );
      return () => {
        attached();
        remove();
      };
    } catch (error) {
      attached();
      throw error;
    }
  }

  function snapshot(of: string | object | null): Avm1Snapshot | null {
    if (of === null) {
      return null;
    }

    const target = page.raw(of);
    let object: avm1.Avm1Object | null;
    if (typeof target === "string") {
      const path = storedPath(target);
      if (path === null) {
        throw new TypeError(
          `swf2es: a path starts with _root, _levelN or _global, not ${JSON.stringify(target)}`,
        );
      }

      object = stored(page.vm(), path);
    } else {
      object = target instanceof avm1.Avm1Object ? reached(target) : null;
    }

    return object && snapshots.take(page.vm(), object);
  }

  return Object.freeze(
    Object.create(null, {
      ...Object.getOwnPropertyDescriptors(page.movie),
      ...Object.getOwnPropertyDescriptors({
        hook,
        unattachedHooks: () => [...unattached],
        snapshot,
        beforeFrame: listening(before),
        onFrame: listening(after),
      }),
    }),
  ) as Avm1TestMovie;
}
