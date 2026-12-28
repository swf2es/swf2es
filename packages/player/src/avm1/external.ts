// What an AVM1 movie's calls out to the page are let through by: the page's
// ExternalInterface, where every SWF calling it is allowed, and the URLs of
// the SWFs whose code calls it or fscommand, known by their compiled blocks
// (docs/avm1.md, "ExternalInterface"); and what the page's own scripting of
// the movie goes through (docs/avm1.md, "The page's scripting").
import { avm1 } from "@swf2es/runtime";
import type { MovieClip } from "../display/display.js";
import type { ExternalInterfaceHost } from "../hosts.js";
import type { Avm1 } from "./avm1.js";
import { type Avm1Type, Reflection } from "./describe.js";
import type { ExternalHost } from "./globals/ExternalInterface.js";
import { type PageHook, PageHooks } from "./hooks.js";
import { type PageListener, PageListeners } from "./listeners.js";
import { type Slot, type StoredPath, storedPath } from "./stored.js";
import type { Avm1Swf } from "./swf.js";

type Value = avm1.Value;

/** JavaScript's primitives that ActionScript has none of. */
const NOT_AVM1 = new Set(["symbol", "bigint"]);

/**
 * `error`, its stack made text now: V8 keeps the frames an unread stack is
 * made of, and through them the movie an Error the page keeps came out of.
 */
function settled<T extends Error>(error: T): T {
  void error.stack;
  return error;
}

/** Whether `error` is an Error, one of another realm too: a test runner's, or an iframe's. */
function isError(error: unknown): error is Error {
  try {
    return error instanceof Error || Object.prototype.toString.call(error) === "[object Error]";
  } catch {
    return false;
  }
}

/** What the page's code threw into ActionScript. */
interface Fault {
  readonly error: unknown;
  /** Whether it is an error of the page's code, not one of the SWF's that a hook let through. */
  readonly own: boolean;
}

/** The message of whatever the page threw, whose members may throw or be anything. */
function messageOf(error: unknown): string {
  try {
    return String(isError(error) ? settled(error).message : error);
  } catch {
    return "the page threw an exception";
  }
}

/** The page's ExternalInterface, and the SWFs that call out to the page. */
export class ExternalCalls implements ExternalHost {
  /** Page subscriptions run after the movie's own frame actions and timers. */
  afterFrame: (() => void) | null = null;
  /** A call from the page may change the stage between frames. */
  hostCalls = 0;

  /** Each SWF's blocks, by which a function's or block's code is known as that SWF's. */
  private readonly codeSwfs = new WeakMap<avm1.Region[], Avm1Swf>();
  /** The URLs of every SWF that has had code to run, unloaded ones too. */
  private readonly codeUrls = new Set<string>();
  /** The page's listeners for the movie's events, once it has one. */
  private listeners: PageListeners | null = null;
  /** The page's hooks on the movie's functions, once it has one. */
  private hooks: PageHooks | null = null;
  /**
   * The ActionScript value each Error the page was given stands for, which
   * thrown again is it again, and what of the page's it was first, if anything.
   */
  private readonly thrown = new WeakMap<object, { value: Value; fault: Fault | undefined }>();
  /** What the page threw, by the throw it became, and by the Error made of it. */
  private readonly faults = new WeakMap<object, Fault>();
  /** What a test has called before a frame's actions and timers, the first frame's too, with their time. */
  beforeFrame: ((time: number) => void) | null = null;
  /** Told of what the page threw first, or else of the Error, as its own call throws, one no ActionScript made. */
  delivered: ((error: unknown) => void) | null = null;
  /** What tells the page of a Fault that nothing caught; the player's onUncaught without one. */
  report: ((error: unknown, own: boolean) => void) | null = null;

  constructor(
    private readonly movie: Avm1,
    private readonly host: ExternalInterfaceHost | null,
  ) {}

  get realm(): avm1.Realm {
    return this.movie.realm;
  }

  /** The sets of builtins the page's names are looked up in: the main SWF's, then the other. */
  get realms(): avm1.Realm[] {
    const main = this.realm;
    return [main, ...this.movie.sets.map((set) => set.realm).filter((realm) => realm !== main)];
  }

  /**
   * The page's ExternalInterface, where it lets the code calling use it:
   * the SWF whose block or function is running, known by its code; where
   * a native is called with no code of a SWF's running, as a timer, a
   * network callback or the page's call calls one straight, every SWF that
   * has run code so far must be allowed, as AS3's natives ask when they
   * cannot tell their caller (hosts.ts's allows). The clip a function was
   * made in is not enough: a load can put another SWF in it.
   */
  externalBridge(): ExternalInterfaceHost | null {
    const host = this.host;
    const allows = host?.allows;
    if (host === null || allows === undefined) {
      return host;
    }

    return this.callerUrls().every((url) => allows.call(host, url)) ? host : null;
  }

  /**
   * The URL of the SWF whose code is running, known by its blocks; where
   * no SWF's code is running, as a timer, a network callback or the page
   * calls a native straight, every URL of a SWF that has had code.
   */
  callerUrls(): string[] {
    const caller = this.owner(this.movie.rt.shared.current?.code);
    return caller !== undefined ? [caller.url] : [...this.codeUrls];
  }

  /** A unit's code belongs to its SWF, even after another movie fills the same clip. */
  owner(code: avm1.Region[] | undefined): Avm1Swf | undefined {
    return code && this.codeSwfs.get(this.movie.rt.shared.units.get(code)?.blocks[0] ?? code);
  }

  /** `swf`'s code compiled: `blocks` known as its own, and its URL among those that ran code. */
  ownCode(swf: Avm1Swf, blocks = swf.blocks): void {
    for (const block of blocks) {
      this.codeSwfs.set(block, swf);
    }

    if (blocks.length > 0) {
      this.codeUrls.add(swf.url);
    }
  }

  /**
   * `body`, the page's call into a callback, run between frames or inside
   * a call out, in the root's activation as a timer's callback runs, and
   * what it queued run after it: what it returned, undefined where it did
   * not run or threw. Before the first frame runs, the queue keeps what is
   * in it.
   */
  callIn(body: (cx: avm1.Activation) => Value): Value {
    const movie = this.movie;
    const root = movie.root as MovieClip | null;
    const cx = root === null || movie.halted ? null : movie.activationOf(root);
    if (cx === null) {
      return undefined;
    }

    let result: Value;
    movie.timers.begin();
    try {
      movie.rt.call(cx, () => {
        result = body(cx);
      });
      movie.queue.run();
    } finally {
      movie.timers.end();
    }

    return result;
  }

  /**
   * `callIn` for the page's scripting, which hears what ActionScript threw
   * and did not catch as an Error: ExternalInterface's callbacks give
   * undefined, as Flash's do, and stay with callIn.
   */
  private callOut(body: (cx: avm1.Activation) => Value): Value {
    let failure: Error | null = null;
    const outermost = this.movie.rt.shared.current === null;
    const result = this.callIn((cx) => {
      try {
        return body(cx);
      } catch (error) {
        if (error instanceof avm1.Avm1Throw) {
          failure = this.caught(error, this.faultOf(error));
          return undefined;
        }

        throw error;
      }
    });
    if (failure !== null) {
      if (outermost) {
        this.delivered?.(this.origin(failure));
      }

      throw failure;
    }

    return result;
  }

  /** Use GetMember and SetMember so a removed clip follows its path,
   * and lookups and conversions use the main SWF's version. */
  getMember(o: object, key: string, wrap: (value: Value, depth: number) => Value): Value {
    const version = this.movie.version;
    let depth = 1;
    const value = this.callOut((cx) => {
      const member = this.movie.rt.version(version).getMember(cx, key, o);
      // Capture super's starting point before a queued action or another
      // property read can change it, as CallMethod does for this version.
      if (member instanceof avm1.ScriptFunction) {
        depth = avm1.methodDepth(version);
      }

      return member;
    });

    return wrap(value, depth);
  }

  setMember(o: object, key: string, value: Value): void {
    this.hostCalls++;
    this.callOut((cx) => {
      this.movie.rt.version(this.movie.version).setMember(cx, value, key, o);
      return undefined;
    });
  }

  invoke(fn: object, receiver: object | undefined, args: Value[], depth: number): Value {
    this.hostCalls++;
    return this.callOut(() => {
      const self =
        receiver instanceof avm1.Avm1Object && receiver.display
          ? receiver.display.live()
          : receiver;
      if (self === null) {
        return undefined;
      }

      return avm1.invoke(fn, self, args, this.movie.version, receiver ? depth : 0);
    });
  }

  callable(value: object): boolean {
    return value instanceof avm1.Avm1Function;
  }

  /**
   * `new` of a function, or of the class a dotted name names from
   * `_global`, looked up as the main SWF's code looks names up, in the other
   * set of builtins where the main SWF's has none of the name. A name or
   * an object that is no function throws a TypeError, and what the lookup
   * or the constructor throws and does not catch an Error with its text.
   */
  construct(constr: object | string, args: Value[]): Value {
    const version = this.movie.version;
    let outcome: "stopped" | "refused" | "made" = "stopped";
    this.hostCalls++;
    const made = this.callOut((cx) => {
      let fn: Value = constr;
      if (typeof constr === "string") {
        for (const { global } of this.realms) {
          fn = global;
          for (const name of constr.split(".")) {
            fn = this.movie.rt.version(version).getMember(cx, name, fn);
          }

          if (fn instanceof avm1.Avm1Function) {
            break;
          }
        }
      }

      if (!(fn instanceof avm1.Avm1Function)) {
        outcome = "refused";
        return undefined;
      }

      const object = this.realm.construct(fn, args, version);
      outcome = "made";
      return object;
    });

    switch (outcome as "stopped" | "refused" | "made") {
      case "stopped":
        throw settled(new Error("swf2es: this movie's scripts no longer run"));
      case "refused": {
        const what =
          typeof constr === "string" ? `called ${JSON.stringify(constr)}` : "to construct";
        throw settled(new TypeError(`swf2es: no ActionScript class ${what}`));
      }
      case "made":
        return made;
    }
  }

  /**
   * What ActionScript threw to the page, as an Error the page's code may
   * throw on for the same value (`exception`): the page's own Error where
   * it was one of its functions that threw it, else one with its text.
   */
  private caught({ value }: avm1.Avm1Throw, fault: Fault | undefined): Error {
    let error: Error;
    if (isError(fault?.error)) {
      error = fault.error;
    } else {
      let text = "ActionScript threw an exception";
      try {
        text = avm1.stringOf(value, this.movie.version) || text;
      } catch (thrown) {
        if (!(thrown instanceof avm1.Avm1Throw)) {
          throw thrown;
        }
      }

      error = settled(new Error(text));
    }

    this.thrown.set(error, { value, fault });
    return error;
  }

  /**
   * A function of the movie's that runs `run` with its `this` and
   * arguments, with a `prototype` of its own as the SWF's functions have.
   * What `run` throws should come of `exception`.
   */
  newFunction(run: (self: Value, args: Value[]) => Value): avm1.Avm1Function {
    const realm = this.realm;
    const fn = realm.rawMethod(run);
    const prototype = new avm1.Avm1Object(realm.objectProto);
    prototype.define("constructor", fn, avm1.DONT_ENUM);
    fn.define("prototype", prototype, avm1.DONT_ENUM | avm1.DONT_DELETE);
    return fn;
  }

  /**
   * What to throw in ActionScript for `error`, which the page's code threw:
   * `object` where it is a handle's, a primitive as it is, what
   * ActionScript threw to the page again, and else an Error of its message,
   * of the builtins of the code that called the page and may catch it. It
   * throws nothing itself, whatever the page threw. One `passed` came to a
   * hook from the function it is on, and is the page's only if it was before.
   */
  exception(error: unknown, object: object | undefined, passed = false): Error {
    // The SWF stopped for good under the page's call: no ActionScript catches that.
    if (this.stops(error)) {
      return error;
    }

    const known = this.thrown.get(error as object);
    const fault =
      known?.fault?.own || (known?.fault && passed)
        ? known.fault
        : { error: this.origin(error), own: !passed };
    let value: Value;
    if (object !== undefined) {
      value = object;
    } else if (avm1.isPrimitive(error as Value) && !NOT_AVM1.has(typeof error)) {
      value = error as Value;
    } else if (known !== undefined) {
      value = known.value;
    } else {
      const message = messageOf(error);
      try {
        const { running } = this.realm;
        value = running.construct(running.Error.constr, [message], this.movie.version);
        // ActionScript that catches it may throw it on.
        this.faults.set(value as object, fault);
      } catch (failure) {
        // A setter the SWF put on Error's prototype threw, or the stack has run out.
        if (!(failure instanceof avm1.Avm1Throw)) {
          return failure as Error;
        }

        value = message;
      }
    }

    const thrown = new avm1.Avm1Throw(value);
    this.faults.set(thrown, fault);
    return thrown;
  }

  /** Whether `error` ends the SWF's code for good, and is no error of the page's nor of the player's. */
  stops(error: unknown): error is Error {
    return error instanceof avm1.Halt;
  }

  /** What the page's code threw that came back to it through ActionScript as `error`, else `error`. */
  origin(error: unknown): unknown {
    const fault = this.thrown.get(error as object)?.fault;
    return fault === undefined ? error : fault.error;
  }

  /** What the page threw that became `thrown`, or the Error made of it that ActionScript threw on. */
  private faultOf(thrown: avm1.Avm1Throw): Fault | undefined {
    return this.faults.get(thrown) ?? this.faults.get(thrown.value as object);
  }

  /** A throw nothing caught: one of the page's own code told to the page. */
  uncaught(value: Value, thrown: avm1.Avm1Throw | undefined): void {
    const fault = this.faults.get(thrown as object) ?? this.faults.get(value as object);
    if (fault === undefined) {
      return;
    }

    if (this.report !== null) {
      this.report(fault.error, fault.own);
    } else {
      this.movie.onUncaught(fault.error);
    }
  }

  /**
   * `call` called after `object`'s handler `name` each time the player
   * calls it, until what this gives is called; a removed clip's reference
   * listens to the clip at its path, and throws where there is none.
   */
  listen(object: object, name: string, call: PageListener): () => void {
    const live = this.live(object);
    this.listeners ??= new PageListeners(this.movie);
    return this.listeners.add(live, name, call);
  }

  /**
   * `call` run in the place of a function of the SWF's, until what this
   * gives is called: the one `member` names on `target`, or on the
   * instances of the class a dotted name names from `_global`, on the
   * class itself after "static ". "get " or "set " before a property's name
   * is its getter or setter. A name is looked up in the main SWF's builtins,
   * then in the other set, for the first that has the function. A named
   * class's hook goes with the name, to a class or a prototype the SWF puts
   * there later; an object's stays on it. With `attached`, a test's, it
   * waits for a function there is not yet, told of it as it comes, and a
   * text may be a path to a clip or an object too, a class among them, whose
   * hook goes with the path (stored.ts).
   */
  hook(target: object | string, member: string, call: PageHook, attached?: () => void): () => void {
    let name = member;
    let path: readonly string[] = [];
    let from: StoredPath | null = null;
    if (typeof target === "string") {
      from = attached === undefined ? null : storedPath(target);
      path = from?.names ?? target.split(".");
      if (name.startsWith("static ")) {
        name = name.slice(7);
      } else if (from === null) {
        path = [...path, "prototype"];
      }
    }

    const slot: Slot = name.startsWith("get ") ? "get" : name.startsWith("set ") ? "set" : "value";
    const root = typeof target === "string" ? null : this.live(target);
    this.hooks ??= new PageHooks(this.movie);
    try {
      return this.hooks.add(
        { root, path, from },
        slot === "value" ? name : name.slice(4),
        slot,
        (self, args, original) => this.hooked(call, self, args, original),
        attached,
      );
    } catch (error) {
      throw settled(error as Error);
    }
  }

  /** The movie's sets of builtins are others, or another is the main SWF's: the names hooked lead elsewhere. */
  realmsChanged(): void {
    this.hooks?.again();
  }

  /** One call of a page's hook, which gets what the function throws as an Error, as its own calls' throws. */
  private hooked(
    call: PageHook,
    self: Value,
    args: Value[],
    original: (args: Value[]) => Value,
  ): Value {
    // What ends the scripts, past a limit or for good, ends them whatever the page makes of it.
    let end: { error: unknown } | null = null;
    const proceed = (given: Value[]): Value => {
      // After an `await` no ActionScript is running for it to be called from.
      if (this.movie.rt.shared.current === null) {
        this.hostCalls++;
        return this.callOut(() => original(given));
      }

      try {
        try {
          return original(given);
        } catch (error) {
          throw error instanceof avm1.Avm1Throw ? this.caught(error, this.faultOf(error)) : error;
        }
      } catch (error) {
        if (!this.thrown.has(error as object)) {
          end = { error };
        }

        throw error;
      }
    };

    try {
      return call(self, args, proceed);
    } finally {
      if (end !== null) {
        // biome-ignore lint/correctness/noUnsafeFinally: it replaces what the page returned or threw.
        throw (end as { error: unknown }).error;
      }
    }
  }

  /** `object`'s members, its class and its prototypes' as they are now, no getter called. */
  describe(object: object): Avm1Type {
    return new Reflection(this.realms, this.movie.version).describe(this.live(object));
  }

  /** The classes the SWF put on `_global`, and the packages they are in. */
  definitions(): string[] {
    return new Reflection(this.realms, this.movie.version).definitions();
  }

  /** The object a reference reaches now, a clip's the one at its path: none for one removed, which throws. */
  private live(object: object): avm1.Avm1Object {
    const live =
      object instanceof avm1.Avm1Object && object.display !== null ? object.display.live() : object;
    if (!(live instanceof avm1.Avm1Object)) {
      throw settled(new TypeError("swf2es: this clip was removed"));
    }

    return live;
  }

  /** Whether the page listens to `object` for one of the handlers `names`. */
  hears(object: avm1.Avm1Object, names: readonly string[]): boolean {
    return this.listeners?.hears(object, names) ?? false;
  }
}
