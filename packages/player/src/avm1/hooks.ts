// The page's hooks on an AVM1 movie's functions: what the page runs in the
// place of a method of one clip, one object or a class (docs/avm1.md,
// "The page's scripting"). A hook is on the function itself, whose calls all go
// through its `call`: the function stays the same object to the SWF, and
// one that is not hooked is called as ever. It follows its name too, onto
// the function a frame script makes anew. Made as the page first hooks.
import { avm1 } from "@swf2es/runtime";
import { Container } from "../display/display.js";
import type { Avm1 } from "./avm1.js";
import { stopper } from "./listeners.js";
import { namesOf } from "./paths.js";
import { DEPTH, look, reached, type Slot, type StoredPath, startsOf } from "./stored.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What the page runs in a function's place: the call's `this` and arguments, and the call going on. */
export type PageHook = (self: Value, args: Value[], original: (args: Value[]) => Value) => Value;

/** What a hook is on: the object it goes with, and the names that lead from there to the target. */
export interface HookTarget {
  /**
   * The object the page gave; null for a class it named and for a path,
   * whose start is asked for at each look: `_global`, the main SWF's and
   * then that of the other set of builtins, or a level's clip.
   */
  readonly root: Obj | null;
  /** A named class's names, and `prototype`; none for an object. */
  readonly path: readonly string[];
  /**
   * Where a test's path to a clip or an object starts (stored.ts), which
   * finds a clip's children too, and leaves what it led to before.
   */
  readonly from?: StoredPath | null;
}

/** The names looked up on each object and among each clip's children, folded. */
type Names = ReadonlyMap<Obj | Container, ReadonlySet<string>>;

/** One hook, its call null once the page removed it. Its root holds it, or the movie, and all else weakly. */
interface Hook extends HookTarget {
  /** What all else holds it by. */
  readonly ref: WeakRef<Hook>;
  /** The object whose function it is on now, null where the path leads to none. */
  target: Obj | null;
  /** The targets before, once there is another: a class made anew leaves the instances of the last. */
  former: WeakSet<Obj> | null;
  readonly name: string;
  readonly slot: Slot;
  /** When it was added among the movie's: the order hooks run in. */
  readonly order: number;
  call: PageHook | null;
  /** The function under the name now. */
  current: avm1.ScriptFunction | null;
  /** Whether that is the target's own, not one it inherits. */
  own: boolean;
  /** What its look found the function, or none, by: it looks again as one of them changes. */
  through: Names;
  /** The `this` of each of its calls running. */
  readonly running: Value[];
  /** Called once the page removed it. */
  stopped(): void;
  /** Called as the name first gives a function, for a hook that waits for one. */
  attached: (() => void) | undefined;
}

/** What a hook's names lead to now. */
interface Found extends Pick<Hook, "target" | "own" | "through"> {
  readonly fn: Value;
}

/** The hooks that look a name up on an object or among a clip's children, by that name. */
interface Followed {
  readonly names: Map<string, Set<WeakRef<Hook>>>;
  /** How many there are, a hook once for each name of its, and how many before those gone are left out. */
  size: number;
  limit: number;
}

/** A hook that follows nothing, new or removed. */
const NOTHING: Names = new Map();

/** One call of a hooked function. */
interface Call {
  readonly fn: avm1.ScriptFunction;
  readonly hooks: readonly Hook[];
  readonly self: Value;
  readonly version: number;
  readonly depth: number;
  readonly on: avm1.Avm1Object | null | undefined;
}

const script = avm1.ScriptFunction.prototype;

/** `name` was looked up on `o`, or among its children. */
function looked(through: Map<Obj | Container, Set<string>>, o: Obj | Container, name: string) {
  const names = through.get(o);
  if (names === undefined) {
    through.set(o, new Set([name]));
  } else {
    names.add(name);
  }
}

/** Run the function itself. */
const run = ({ fn, self, version, depth, on }: Call, args: Value[]): Value =>
  script.call.call(fn, self, args, version, depth, on);

export class PageHooks {
  /** By root, weakly: a hook goes with a clip nothing else holds. */
  private readonly hooks = new WeakMap<Obj, Set<Hook>>();
  /** Those of no root, which stay as long as the movie. */
  private readonly named = new Set<Hook>();
  /** What is on each function, replaced as it changes: a call goes on through what it found. */
  private readonly attached = new WeakMap<avm1.ScriptFunction, readonly WeakRef<Hook>[]>();
  /** The hooks that look a name up on or through each object, or among a clip's children. */
  private readonly followed = new WeakMap<Obj | Container, Followed>();
  private order = 0;

  constructor(private readonly movie: Avm1) {}

  /**
   * `call` run in the place of the function that the object `path` leads to
   * from `root` has or inherits under `name`, until what this gives is
   * called, which holds neither the object nor the movie. A path to no
   * object and a name with no function throw, but with `attached`, which is
   * called once there is one. A function that is not the SWF's throws.
   */
  add(
    { root, path, from = null }: HookTarget,
    name: string,
    slot: Slot,
    call: PageHook,
    attached?: () => void,
  ): () => void {
    const { target, fn } = this.find({ root, path, from }, name, slot);
    const shown = JSON.stringify(slot === "value" ? name : `${slot} ${name}`);
    const waits = attached !== undefined;
    if (target === null && !waits) {
      const called = JSON.stringify(path.filter((step) => step !== "prototype").join("."));
      throw new TypeError(`swf2es: no ActionScript class called ${called}`);
    }

    if (!(fn instanceof avm1.Avm1Function) && !waits) {
      throw new TypeError(`swf2es: no ActionScript function called ${shown}`);
    }

    if (fn instanceof avm1.Avm1Function && !(fn instanceof avm1.ScriptFunction)) {
      throw new TypeError(
        `swf2es: ${shown} is not one of the SWF's own functions, and cannot be hooked`,
      );
    }

    const order = this.order++;
    const hook: Hook = {
      get ref() {
        return ref;
      },
      root,
      path,
      from,
      target,
      former: null,
      name,
      slot,
      order,
      call,
      current: null,
      own: false,
      through: NOTHING,
      running: [],
      stopped: () => this.removed(hook),
      attached,
    };
    const ref = new WeakRef(hook);
    const held = root === null ? this.named : (this.hooks.get(root) ?? new Set());
    held.add(hook);
    if (root !== null) {
      this.hooks.set(root, held);
    }

    this.settle(hook);
    return stopper(hook);
  }

  /** Those of no root look again, as their names may start elsewhere now. */
  again(): void {
    for (const hook of this.named) {
      this.settle(hook);
    }
  }

  /** Leave what a hook the page removed was on as it was, where it was the last on it. */
  private removed(hook: Hook): void {
    (hook.root === null ? this.named : this.hooks.get(hook.root))?.delete(hook);
    this.follow(hook, NOTHING);
    if (hook.current !== null) {
      this.prune(hook.current, this.attached.get(hook.current) ?? []);
    }
  }

  /**
   * The object a path leads to, its function under a name and whether that
   * is its own, and what was looked at on the way: from the first of the
   * places it may start at that leads to a function of the SWF's, else the
   * first that leads to an object.
   */
  private find({ root, path, from }: HookTarget, name: string, slot: Slot): Found {
    const { movie } = this;
    const through = new Map<Obj | Container, Set<string>>();
    if (typeof from?.level === "number") {
      // A level comes and goes as a child of the stage does, and has no name.
      looked(through, movie.root.parent as Container, "");
    }

    let nearest: Found = { target: null, fn: undefined, own: false, through };
    for (const start of root ? [root] : startsOf(movie, from?.level ?? null)) {
      const found = this.findFrom(start, { path, from }, name, slot, through);
      if (found.fn instanceof avm1.ScriptFunction) {
        return found;
      }

      nearest = nearest.target === null ? found : nearest;
    }

    return nearest;
  }

  /** `find` from one start, what it looked at added to `through`. */
  private findFrom(
    start: Obj,
    { path, from }: Pick<HookTarget, "path" | "from">,
    name: string,
    slot: Slot,
    through: Map<Obj | Container, Set<string>>,
  ): Found {
    // What `on` has under a name, and what of it could come to be another.
    const at = (on: Obj, key: string, of: Slot, children: boolean) => {
      const found = look(this.movie, on, key, of, children);
      const folded = avm1.fold(key);
      for (const o of found.looked) {
        looked(through, o, folded);
        if (children && o.display?.target instanceof Container) {
          looked(through, o.display.target, folded);
        }

        // The one that has it, the last, hides what its own prototype has.
        if (found.value === undefined || o !== found.looked[found.looked.length - 1]) {
          looked(through, o, "__proto__");
        }
      }

      return found;
    };

    let target: Obj | null = start;
    for (const step of path) {
      const { value } = at(target, step, "value", !!from);
      target = from ? reached(value) : value instanceof avm1.Avm1Object ? value : null;
      if (target === null) {
        return { target, fn: undefined, own: false, through };
      }
    }

    const { value: fn, looked: on } = at(target, name, slot, false);
    return { target, fn, own: on.length === 1, through };
  }

  /** Put `hook` on the function its name gives now, and follow what could change it. */
  private settle(hook: Hook): void {
    const { target, fn, own, through } = this.find(hook, hook.name, hook.slot);
    if (target !== hook.target) {
      if (hook.target !== null && !hook.from) {
        hook.former ??= new WeakSet();
        hook.former.add(hook.target);
      }

      hook.target = target;
    }

    this.follow(hook, through);
    hook.current = fn instanceof avm1.ScriptFunction ? fn : null;
    hook.own = own;
    if (hook.current !== null) {
      this.attach(hook.current, hook);
      hook.attached?.();
      hook.attached = undefined;
    }
  }

  /** `hook` told of changes to `through`, and no longer to what it followed before and that leaves out. */
  private follow(hook: Hook, through: Names): void {
    const before = hook.through;
    hook.through = through;
    for (const [o, names] of through) {
      const had = before.get(o);
      for (const name of names) {
        if (!had?.has(name)) {
          this.watch(o, name, hook.ref);
        }
      }
    }

    for (const [o, names] of before) {
      const has = through.get(o);
      for (const name of names) {
        if (!has?.has(name)) {
          this.unwatch(o, name, hook.ref);
        }
      }
    }
  }

  private watch(o: Obj | Container, name: string, ref: WeakRef<Hook>): void {
    let followed = this.followed.get(o);
    if (followed === undefined) {
      followed = { names: new Map(), size: 0, limit: 64 };
      this.tell(o, followed);
    } else if (followed.size >= followed.limit) {
      // Those of clips gone since, which nothing unfollows: a class's prototype would keep them all.
      this.sweep(followed);
    }

    const refs = followed.names.get(name);
    if (refs === undefined) {
      followed.names.set(name, new Set([ref]));
    } else {
      refs.add(ref);
    }

    followed.size++;
  }

  private sweep(followed: Followed): void {
    followed.size = 0;
    for (const [name, refs] of followed.names) {
      for (const ref of refs) {
        if (ref.deref() === undefined) {
          refs.delete(ref);
        }
      }

      followed.size += refs.size;
      if (refs.size === 0) {
        followed.names.delete(name);
      }
    }

    followed.limit = 2 * followed.size + 64;
  }

  private unwatch(o: Obj | Container, name: string, ref: WeakRef<Hook>): void {
    const followed = this.followed.get(o);
    const refs = followed?.names.get(name);
    if (followed === undefined || !refs?.delete(ref)) {
      return;
    }

    followed.size--;
    if (refs.size === 0) {
      followed.names.delete(name);
    }

    if (followed.names.size > 0) {
      return;
    }

    // With none, sets go as they did.
    this.followed.delete(o);
    if (o instanceof Container) {
      if (o.names !== null) {
        o.names.changed = null;
      }
    } else if (o.watchers?.length) {
      o.watchers.changed = undefined;
    } else {
      o.watchers = null;
    }
  }

  /** `followed` told of what is set on `o`, or of a clip's children. In a scope of its own, as `intercept`. */
  private tell(o: Obj | Container, followed: Followed): void {
    this.followed.set(o, followed);
    const changed = (name: string | null) => this.changed(followed, name);
    if (o instanceof Container) {
      namesOf(o, this.movie.version > 6).changed = changed;
    } else {
      o.watchers ??= [];
      o.watchers.changed = changed;
    }
  }

  /** The hooks that looked `name` up look again, or every one where it is null: other names cost them nothing. */
  private changed({ names }: Followed, name: string | null): void {
    let refs: Iterable<WeakRef<Hook>> | undefined;
    if (name !== null) {
      refs = names.get(avm1.fold(name));
      if (refs === undefined) {
        return;
      }
    } else {
      refs = new Set([...names.values()].flatMap((all) => [...all]));
    }

    // A copy: a look may take a hook off the list and put it on.
    for (const ref of [...refs]) {
      const hook = ref.deref();
      if (hook?.call) {
        this.settle(hook);
      }
    }
  }

  private attach(fn: avm1.ScriptFunction, hook: Hook): void {
    const on = this.attached.get(fn) ?? [];
    if (on.includes(hook.ref)) {
      return;
    }

    if (on.length === 0) {
      this.intercept(fn);
    }

    // Without those of clips gone since: a function no call prunes would keep them all.
    this.attached.set(fn, [...on.filter((ref) => ref.deref()?.call), hook.ref]);
  }

  /**
   * Every call of `fn` through `enter`, `new` and `super()` among them,
   * which ScriptFunction runs by its `call`. In a scope of its own, as a
   * closure made in `attach` would share its variables, the hook among
   * them, and a class's method would hold a removed clip.
   */
  private intercept(fn: avm1.ScriptFunction): void {
    fn.call = (self, args, version, depth = 0, on = undefined) =>
      this.enter(fn, self, args, version, depth, on);
  }

  /** A call of a function that has hooks, or had. */
  private enter(
    fn: avm1.ScriptFunction,
    self: Value,
    args: Value[],
    version: number,
    depth: number,
    namedOn: avm1.Avm1Object | null | undefined,
  ): Value {
    const on = this.attached.get(fn) ?? [];
    const hooks: Hook[] = [];
    let gone = false;
    for (const ref of on) {
      const hook = ref.deref();
      if (!hook?.call) {
        gone = true;
      } else if (this.applies(hook, fn, self)) {
        hooks.push(hook);
      }
    }

    if (gone) {
      this.prune(fn, on);
    }

    // Following a name can put an older hook on a function after a newer one.
    hooks.sort((a, b) => a.order - b.order);
    return this.next({ fn, hooks, self, version, depth, on: namedOn }, 0, args);
  }

  /**
   * Whether a call of `fn` with `self` as `this` is the hook's target's:
   * `self` is the target or inherits from it, as a class's instances do
   * from its prototype. While the name gives the target's own function, it
   * is the target's whatever its `this`, a plain call's or a button's it
   * was given to as a handler, but for another object that has the
   * function under the same name.
   */
  private applies(hook: Hook, fn: avm1.ScriptFunction, self: Value): boolean {
    // One that was under the name before runs the hook but inside it, where
    // the SWF put a function that calls it in its place.
    if (fn !== hook.current && hook.running.includes(self)) {
      return false;
    }

    let o: Value = self;
    for (let depth = 0; o instanceof avm1.Avm1Object && depth < DEPTH; depth++) {
      if (o === hook.target || hook.former?.has(o)) {
        return true;
      }

      o = o.proto;
    }

    // A function's activation object, `this` of a call of its variable, has no prototype.
    return (
      hook.own &&
      fn === hook.current &&
      !(
        self instanceof avm1.Avm1Object &&
        self.proto !== undefined &&
        look(this.movie, self, hook.name, hook.slot).value === fn
      )
    );
  }

  /** The hooks from `i` on, then the function. */
  private next(call: Call, i: number, args: Value[]): Value {
    const hook = call.hooks[i];
    if (hook === undefined) {
      return run(call, args);
    }

    // Removed by one before it in this call.
    if (hook.call === null) {
      return this.next(call, i + 1, args);
    }

    hook.running.push(call.self);
    try {
      return hook.call(call.self, args, (given) => this.next(call, i + 1, given));
    } finally {
      hook.running.pop();
    }
  }

  /** `fn` without the hooks removed since, called straight again once it has none. */
  private prune(fn: avm1.ScriptFunction, on: readonly WeakRef<Hook>[]): void {
    const live = on.filter((ref) => ref.deref()?.call);
    this.attached.set(fn, live);
    if (live.length === 0) {
      // Set rather than deleted: V8 makes an object a property was deleted from slow to use.
      fn.call = script.call;
    }
  }
}
