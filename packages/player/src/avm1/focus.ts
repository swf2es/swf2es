// An AVM1 movie's focus, as Ruffle's FocusTracker keeps it: what has it,
// whether its highlight shows, and the events a move of it sends. Its
// tab order, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/focus_tracker.rs and display_object/container.rs fill it: MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
// The display list is walked as it is drawn, each object before what is in
// it; a hidden object is left out with what is in it, and so is what is in
// a clip whose tabChildren is false. Once any object has a tabIndex, the
// order is by tabIndex, objects of equal ones as walked, and those without
// one are left out; otherwise it is by place, 6 × y + x of each object's
// top left corner on the stage in twips, of which only the first walked at
// a place is kept, as Ruffle keeps it.
import { ClipEvent } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import {
  ButtonObject,
  CONTENT,
  Container,
  type DisplayObject,
  MovieClip,
  TextObject,
} from "../display/display.js";
import { focusBounds } from "../input/focus-highlight.js";
import type { Avm1 } from "./avm1.js";
import { give, nativeOf } from "./globals/MovieClip.js";
import { stateOf } from "./globals/TextField.js";

/** What the tab order reads of the movie's objects, their AS2 properties as code reads them. */
export interface TabHost {
  /** A tabEnabled set, or undefined where none is. */
  tabEnabled(d: DisplayObject): boolean | undefined;
  /** tabChildren, true where it is not set. */
  tabChildren(d: DisplayObject): boolean;
  /** A tabIndex set, as an int, or undefined where none is. */
  tabIndex(d: DisplayObject): number | undefined;
  buttonMode(clip: MovieClip): boolean;
}

/**
 * The one focus of an AS3 host and the AVM1 movies its Loaders hold
 * (input/avm1.ts), which a hosted movie's focus moves.
 */
export interface FocusHost {
  /** What has the focus, in any movie or the host. */
  readonly current: DisplayObject | null;
  /** The focus to `d` in `movie`, or none where `movie` has it, every movie told. */
  move(movie: Avm1, d: DisplayObject | null, byPointer: boolean): void;
  /** No focus anywhere, as a movie's Selection.setFocus(null) leaves it. */
  clear(): void;
  /** Selection's path of `d`, in any movie or the host; null for none. */
  pathOf(d: DisplayObject): string | null;
}

/** An object Tab may focus, and its tabIndex, if it has one. */
export interface Tabbed {
  d: DisplayObject;
  index: number | undefined;
}

/** The objects Tab may focus in `root`, as the display list is walked. */
function tabbables(root: MovieClip, host: TabHost): Tabbed[] {
  const found: Tabbed[] = [];
  const walk = (d: DisplayObject) => {
    if (!d.visible) {
      return;
    }

    if (d !== root && tabbable(d, host)) {
      found.push({ d, index: host.tabIndex(d) });
    }

    // A button's states are no part of the order.
    if (d instanceof Container && !(d instanceof ButtonObject) && host.tabChildren(d)) {
      for (const child of d.children) {
        walk(child);
      }
    }
  };
  walk(root);
  return found;
}

/** The objects Tab moves the focus through, in order, from `root`, on `stage`. */
function tabOrder(root: MovieClip, stage: Container, host: TabHost): DisplayObject[] {
  const found = tabbables(root, host);
  if (found.some((t) => t.index !== undefined)) {
    // Array.prototype.sort is stable: equal indices keep the walk's order.
    return found
      .filter((t) => t.index !== undefined)
      .sort((a, b) => (a.index as number) - (b.index as number))
      .map((t) => t.d);
  }

  const placed = found.map((t) => ({ d: t.d, key: placeKey(t.d, stage) }));
  placed.sort((a, b) => a.key - b.key);
  return placed.filter((p, i) => i === 0 || p.key !== placed[i - 1].key).map((p) => p.d);
}

/**
 * Whether Tab reaches `d`: a button, or an input field, unless its
 * tabEnabled is false; a clip whose tabEnabled is true, or, where it is not
 * set, one in button mode or with a tabIndex.
 */
function tabbable(d: DisplayObject, host: TabHost): boolean {
  if (d instanceof TextObject) {
    return d.type === "input" && (host.tabEnabled(d) ?? true);
  }

  if (d instanceof ButtonObject) {
    return host.tabEnabled(d) ?? true;
  }

  if (d instanceof MovieClip) {
    return host.tabEnabled(d) ?? (host.buttonMode(d) || host.tabIndex(d) !== undefined);
  }

  return false;
}

/** 6 × y + x of `d`'s top left corner on the stage, in twips: a button's hit area's. */
function placeKey(d: DisplayObject, stage: Container): number {
  const r = focusBounds(d, stage, stage);
  return 6 * Math.round(r.yMin * 20) + Math.round(r.xMin * 20);
}

/** The movie's focus: the object that has it, its highlight, and Tab's and Enter's moves of it. */
export class FocusTracker implements TabHost {
  /** `_global.Selection`, whose listeners hear the focus move. */
  selectionFace: avm1.Avm1Object | null = null;
  /** The button or clip with the focus. */
  focusedObject: DisplayObject | null = null;
  /**
   * Whether keyboard navigation shows the focus (Ruffle's highlight): a
   * focused object's onKeyDown and onKeyUp fire while it is not inactive,
   * and Enter and Space press it while it is visible.
   */
  highlight: "inactive" | "visible" | "hidden" = "inactive";
  /** Where the focus goes while what has it hears onKillFocus; undefined at any other time. */
  private going: DisplayObject | null | undefined = undefined;
  /** Whether the last a script did with the focus was to take it away, setFocus(null). */
  private cleared = false;
  /** What a script last asked the focus for, null once it took it away. */
  private asked: DisplayObject | null = null;

  constructor(private readonly movie: Avm1) {}

  get focused(): DisplayObject | null {
    return this.focusedObject;
  }

  /**
   * Focus `d`, or none: where it changes, the one that had it hears
   * onKillFocus(new), `d` onSetFocus(old), then Selection's listeners
   * onSetFocus(old, new), at once, not queued (Ruffle's FocusTracker). The
   * highlight shows where `d` may show it. A press's focus selects all
   * without scrolling, as the press then puts the caret where it was. In a
   * movie an AS3 host loaded, the host's one focus moves (input/avm1.ts).
   *
   * What had the focus has it still as it hears onKillFocus, a field without
   * its selection (Flash Player 32). A move its handler makes is made whole,
   * onKillFocus again too, and then this one goes on, from what had the focus
   * to `d`: but to nothing where the handler took the focus away last, or
   * removed `d`.
   */
  focus(d: DisplayObject | null, byPointer = false): void {
    const host = this.movie.focusHost;
    if (host !== null) {
      host.move(this.movie, d, byPointer);
      return;
    }

    const old = this.focusedObject;
    this.cleared = false;
    if (d === old) {
      this.assign(d);
      this.selectFocused(byPointer);
      return;
    }

    let next = d;
    if (old !== null) {
      const outer = this.going;
      this.going = d;
      this.deselect(old);
      try {
        this.killed(old, d && give(d));
      } finally {
        this.going = outer;
      }

      if (this.cleared || (d !== null && this.movie.removed(d))) {
        next = null;
      }
    }

    this.assign(next);
    // Null once a handler has removed it.
    const oldFace = () => (old === null || this.movie.removed(old) ? null : give(old));
    if (next !== null) {
      this.given(next, oldFace());
    }

    this.moved(oldFace(), next && give(next));
    this.selectFocused(byPointer);
  }

  /**
   * Selection.setFocus(d), or Tab's move to it. Once a field has the focus
   * and all have heard of it, the focus goes on to what a handler asked for
   * last meanwhile, telling all again: so a field that takes it back in its
   * onKillFocus keeps it, and of two that both do, the one that had it. Not
   * where the focus went to a clip or a button, nor after a press, which
   * keeps it where it was made (Flash Player 32). What the pointer is over
   * goes with it, though it is there already.
   */
  ask(d: DisplayObject, byTab = false): void {
    this.asked = d;
    this.over(d instanceof TextObject ? null : d, byTab);
    this.focus(d);
    const { asked } = this;
    if (
      this.movie.focusHost === null &&
      d instanceof TextObject &&
      asked !== null &&
      asked !== d &&
      !this.movie.removed(asked)
    ) {
      this.focus(asked);
    }
  }

  /** The pointer's hover moved with the focus, in a movie of its own; an AS3 host's pointer is the host's. */
  private over(d: DisplayObject | null, now = false): void {
    if (this.movie.focusHost === null) {
      this.movie.pointer?.focusMoved(d, now);
    }
  }

  /** Selection.setFocus(null). */
  clear(): void {
    this.asked = null;
    this.over(null);
    this.focus(null);
    this.cleared = true;
  }

  /** `d` hidden: the focus goes where it has it, or where it is on its way to it, but to a field (Flash Player 32). */
  hidden(d: DisplayObject): void {
    const { going } = this;
    if (
      going === undefined ? this.focusedObject === d : going === d && !(d instanceof TextObject)
    ) {
      this.focus(null);
    }
  }

  /** A field losing the focus, its selection gone. */
  private deselect(old: DisplayObject): void {
    if (old instanceof TextObject) {
      old.focused = false;
      stateOf(old).selected = false;
      old.invalidate(CONTENT);
    }
  }

  /**
   * The focus put on `d`, or none, with no event: its highlight, and the
   * fields' focus, a field that loses it losing its selection. What had it.
   */
  assign(d: DisplayObject | null): DisplayObject | null {
    const old = this.focusedObject;
    this.focusedObject = d;
    this.highlight =
      d === null
        ? "inactive"
        : !(d instanceof TextObject) && this.highlightable(d)
          ? "visible"
          : "hidden";
    if (d === old) {
      return old;
    }

    if (old !== null) {
      this.deselect(old);
    }

    if (d instanceof TextObject) {
      d.focused = true;
      d.invalidate(CONTENT);
    }

    return old;
  }

  /** `old`'s onKillFocus(new), `next` the AS2 face of what took the focus, this movie's or another's. */
  killed(old: DisplayObject, next: avm1.Avm1Object | null): void {
    this.tell(old, (cx, face, version) => {
      this.movie.rt.callMethod(cx, face, "onKillFocus", [next], version, undefined, false);
    });
  }

  /** `d`'s onSetFocus(old), `old` the AS2 face of what had the focus, this movie's or another's. */
  given(d: DisplayObject, old: avm1.Avm1Object | null): void {
    this.tell(d, (cx, face, version) => {
      this.movie.rt.callMethod(cx, face, "onSetFocus", [old], version, undefined, false);
    });
  }

  /** Selection's listeners' onSetFocus(old, new), in the root's activation. */
  moved(old: avm1.Avm1Object | null, next: avm1.Avm1Object | null): void {
    const selection = this.selectionFace;
    const root = this.movie.root;
    if (selection !== null && root !== null) {
      this.tell(root, (cx, _, version) => {
        this.movie.rt.call(cx, () => {
          const v = avm1.broadcastVersion(version);
          avm1.broadcastMessage(this.movie.realm, selection, "onSetFocus", [old, next], v);
        });
      });
    }
  }

  /** `run` in an activation of `d`'s own, as its other event methods run. */
  private tell(
    d: DisplayObject,
    run: (cx: avm1.Activation, face: avm1.Avm1Object, version: number) => void,
  ): void {
    const face = d.avm1;
    const cx = this.movie.activationOf(d);
    if (face === null || cx === null) {
      return;
    }

    this.movie.timers.begin();
    try {
      this.movie.unqueued(() => run(cx, face, this.movie.version));
    } finally {
      this.movie.timers.end();
    }
  }

  /**
   * A field given the focus, again too, has all its text selected, after
   * the focus's events, which see none (Ruffle's update_edittext_selection;
   * the corpus's `selection` and `edittext_programmatic_focus`).
   */
  selectFocused(byPointer: boolean): void {
    const d = this.focusedObject;
    if (d instanceof TextObject) {
      stateOf(d).selected = true;
      // A click puts the caret where it was, scrolling nowhere (Flash Player).
      if (byPointer) {
        d.select(0, d.model.text.length, null);
        return;
      }

      d.select(0, d.model.text.length);
      // Scrolled to the caret even where all was selected already, as Flash Player's.
      d.scrollTo(d.caret);
    }
  }

  /** Whether a script may focus `d`: a button, or a clip below the root in button mode or with focusEnabled true. */
  focusable(d: DisplayObject): boolean {
    // A field, selectable or not, as a script may focus any (Ruffle).
    if (d instanceof ButtonObject || d instanceof TextObject) {
      return true;
    }

    return (
      d instanceof MovieClip &&
      d !== this.movie.root &&
      (this.movie.input.buttonMode(d) ||
        avm1.toBoolean(this.movie.input.read(d, "focusEnabled"), this.movie.version))
    );
  }

  /**
   * Whether the focus shows on `d`: not the root, something drawn, and its
   * `_focusrect`, from SWF 6 its own where it has one, else the stage's.
   */
  private highlightable(d: DisplayObject): boolean {
    if (d === this.movie.root || d.parent === null) {
      return false;
    }

    const own = this.movie.version >= 6 ? (nativeOf(d)?.focusRect ?? null) : null;
    if (!(own ?? this.movie.focusRect)) {
      return false;
    }

    // A button's by its hit area, which it is tested by whatever it shows.
    const r = focusBounds(d, d.parent, null);
    return r.xMax > r.xMin || r.yMax > r.yMin;
  }

  tabEnabled(d: DisplayObject): boolean | undefined {
    const value = this.movie.input.read(d, "tabEnabled");
    return value === undefined ? undefined : avm1.toBoolean(value, this.movie.version);
  }

  tabChildren(d: DisplayObject): boolean {
    const value = this.movie.input.read(d, "tabChildren");
    return value === undefined || avm1.toBoolean(value, this.movie.version);
  }

  buttonMode(clip: MovieClip): boolean {
    return this.movie.input.buttonMode(clip);
  }

  /** A tabIndex as an int: a number's or a boolean's, any other value's the least; -1 is none (Ruffle). */
  tabIndex(d: DisplayObject): number | undefined {
    const value = this.movie.input.read(d, "tabIndex");
    if (value === undefined || value === null) {
      return undefined;
    }

    const index =
      typeof value === "number" || typeof value === "boolean"
        ? avm1.toNumber(value, this.movie.version) | 0
        : -2147483648;
    return index === -1 ? undefined : index;
  }

  /** The objects Tab may focus in the movie, for an AS3 host's tab order, which takes them in. */
  tabbables(): Tabbed[] {
    const root = this.movie.root;
    return root instanceof MovieClip && !this.movie.halted ? tabbables(root, this) : [];
  }

  /** Tab, or Shift+Tab: the focus to the next object in the tab order, or the one before, round. */
  tab(reverse: boolean): boolean {
    const root = this.movie.root;
    const stage = root?.parent;
    if (!(root instanceof MovieClip) || !stage) {
      return false;
    }

    const order = tabOrder(root, stage, this);
    if (order.length === 0) {
      return false;
    }

    const at = this.focusedObject === null ? -1 : order.indexOf(this.focusedObject);
    const step = reverse ? order.length - 1 : 1;
    const next = at < 0 ? (reverse ? order.length - 1 : 0) : (at + step) % order.length;
    this.ask(order[next], true);
    return true;
  }

  /**
   * Enter or Space on what has the focus, where the highlight shows: a press
   * and a release of it. Whether it was pressed, the key then the SWF's.
   * The key's own handlers run first, and the press's before the release:
   * each may give the object the handler the next event calls, disable it or
   * move the focus.
   */
  activate(): boolean {
    this.movie.queue.run();
    const d = this.focusedObject;
    if (d === null || !this.pressable(d)) {
      return false;
    }

    this.movie.input.buttonDispatch(d, ClipEvent.press);
    this.movie.queue.run();
    if (this.pressable(d)) {
      this.movie.input.buttonDispatch(d, ClipEvent.release);
    }

    return true;
  }

  /** Whether Enter and Space press `d`: it has the focus and the highlight, and is enabled. */
  private pressable(d: DisplayObject): boolean {
    return (
      this.focusedObject === d &&
      this.highlight === "visible" &&
      !this.movie.removed(d) &&
      this.movie.input.flag(d, "enabled")
    );
  }

  /**
   * The pointer's input, which hides the focus's highlight until Tab moves
   * the focus again: a left press always, and, below SWF 9, any press,
   * release or move.
   */
  pointerInput(type: "move" | "down" | "up", button: number): void {
    const left = button === 0;
    if (
      (type === "down" && left) ||
      (this.movie.version < 9 && (left || button === 2 || type === "move"))
    ) {
      this.highlight = "inactive";
    }
  }
}
