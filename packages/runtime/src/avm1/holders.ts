// What holds an object of a script's. Flash counts the references to one, and
// with the last ends what it does: a NetConnection's streams, a Sound's
// onSoundComplete. JavaScript tells nothing of the kind, so the properties an
// object that is tracked is stored in are noted as it is. Where Flash's count
// cannot be followed the object counts as held: too long is not noticed, too
// short cuts off what plays (docs/avm1.md, "Streams").
import type { Activation } from "./activation.js";
import { Avm1Object, hold, Property, track, tracking } from "./objects.js";
import { localsOf } from "./scope.js";
import type { Shared } from "./shared.js";
import type { Value } from "./values.js";

/** How many properties a tracked object remembers before it forgets those that hold it no more. */
const REMEMBERED = 8;

/**
 * How many may hold it at once: past that it counts as held for good, as a
 * function called every frame that keeps its variables (keepLocals) adds one
 * a call.
 */
const MOST = 64;

/** The properties a tracked object was stored in. */
export class Holders {
  /** Null for one that was deleted, or whose object is gone. */
  private list: (Property | null)[] = [];
  /** Whether something holds it that nothing tells the end of (keepThis), or more than MOST do. */
  kept = false;

  constructor(
    private readonly shared: Shared,
    private readonly tracked: Avm1Object,
  ) {}

  /** It was stored in `p`, of `o`. */
  note(o: Avm1Object | null, p: Property): void {
    if (this.kept || this.list.includes(p)) {
      return;
    }

    // A function's variables go as it returns, unless something keeps them (keepLocals).
    const cx = this.shared.current;
    if (cx !== null && !cx.kept && o !== null && o === localsOf(cx)) {
      return;
    }

    if (this.list.length >= REMEMBERED) {
      // `p` is there from here on, so that none left of the rest is not one never stored.
      this.list = this.list.filter((held) => held?.value === this.tracked);
      if (this.list.length >= MOST) {
        this.kept = true;
        this.list = [];
        return;
      }
    }

    this.list.push(p);
  }

  /** `p` was deleted, or is gone with its object, and keeps its value. */
  forget(p: Property): void {
    const i = this.list.indexOf(p);
    if (i >= 0) {
      this.list[i] = null;
    }
  }

  get dropped(): boolean {
    const { list, tracked } = this;
    return !this.kept && list.length > 0 && !list.some((p) => p?.value === tracked);
  }
}

/** From now on `o`, of the runtime of `shared`, remembers what holds it, for `dropped`. */
export function trackHolders(o: Avm1Object, shared: Shared): void {
  track();
  o.holders ??= new Holders(shared, o);
}

/**
 * Whether tracked `o` was stored and nothing it was stored in has it now:
 * each was set to something else, or deleted. One never stored is not
 * dropped, nor one whose holder is itself out of reach, which nothing tells.
 */
export function dropped(o: Avm1Object): boolean {
  return o.holders?.dropped ?? false;
}

/**
 * `holder` is gone, as a clip taken off is, and with it its hold on the
 * tracked objects in its properties that are `which`: whether it had any.
 */
export function letGo(holder: Avm1Object, which: (o: Avm1Object) => boolean): boolean {
  let any = false;
  for (const p of holder.props.values()) {
    const o = p.value;
    if (o instanceof Avm1Object && o.holders !== null && which(o)) {
      o.holders.forget(p);
      any = true;
    }
  }

  return any;
}

/**
 * A function made in `cx`, or a `with` in it, has its activation object.
 * Flash Player 32 then keeps that, and what its variables hold, for good,
 * though the function is deleted later; one that never left the function
 * may go with it, which is not told here.
 */
export function keepLocals(cx: Activation): void {
  cx.kept = true;
  const locals = tracking ? localsOf(cx) : null;
  if (locals !== null) {
    for (const p of locals.props.values()) {
      hold(locals, p, p.value);
    }
  }
}

/**
 * A function made in `cx` holds the `this` of that, a DefineFunction's own
 * but not a DefineFunction2's (Flash Player 32): for good, as nothing tells
 * when the function goes.
 */
export function keepThis(cx: Activation): void {
  if (tracking && cx.self instanceof Avm1Object && cx.self.holders !== null) {
    cx.self.holders.kept = true;
  }
}

/** What holds each of `values` that is tracked, for as long as a timer has them, say. */
export function heldBy(values: Value[]): Property[] {
  const held: Property[] = [];
  for (const value of values) {
    if (value instanceof Avm1Object && value.holders !== null) {
      const p = new Property("", value, 0);
      value.holders.note(null, p);
      held.push(p);
    }
  }

  return held;
}

/** `held` hold nothing any more. */
export function release(held: Property[]): void {
  for (const p of held) {
    p.value = undefined;
  }
}
