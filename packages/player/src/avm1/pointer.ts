// The pointer of an AVM1 movie, by AVM1's rules rather than AS3's (Ruffle's
// player.rs update_mouse_state, and Avm1Button's and MovieClip's mouse picks
// and event dispatches, at the corpus's commit; MIT OR Apache-2.0,
// Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors). Selectable fields,
// links, buttons and clips in button mode take it. An input first goes to every
// clip as its clip event (mouseMove, mouseDown, mouseUp); then the object
// under it is picked again and gets its button events: rolls as the hover
// moves, drags while the button is down, a press, and a release or a
// release outside.
import { ClipEvent } from "@swf2es/format";
import {
  ButtonObject,
  CONTENT,
  Container,
  type DisplayObject,
  MovieClip,
  parentage,
  TextObject,
} from "../display/display.js";
import { apply, invert, toStage } from "../display/geometry.js";
import { clippedAt } from "../display/mask-hits.js";
import { pictureDrawn } from "../display/picture.js";
import { hitsOwnPoint, pointerHits } from "../display/pointer-hits.js";
import { probeAt } from "../display/probe.js";
import { hitsPoint } from "../display/shape-hits.js";
import { type Drag, dragTo } from "../input/drag.js";
import { linkFormatAt, near } from "../input/hit-test.js";
import type { Cursor, Pointer, PointerState } from "../input/pointer.js";
import { caretAt } from "../input/text-editor.js";
import { maxScrollV } from "../text/layout.js";
import type { CharFormat } from "../text/text.js";
import type { Avm1 } from "./avm1.js";
import { stateOf } from "./globals/TextField.js";
import { followLink, type MenuSpot } from "./menu.js";

type PickMode = "button" | "drop" | "content" | "scroll" | "wheel";
type ButtonEvent = readonly [DisplayObject, number];

/** Where an object the pointer holds was: its parent, its depth and its character. */
interface Spot {
  parent: Container;
  depth: number | null;
  id: number | undefined;
}

/** A link the left button went down on, and where on the stage. */
interface PressedLink {
  field: TextObject;
  url: string;
  x: number;
  y: number;
}

export class Avm1Pointer implements Pointer {
  /**
   * How often it has the stage drawn before the next frame, as Flash
   * Player 32 does once a button's or a clip's events have run, or a button
   * shows another state: with all that scripts had changed by then. A drag,
   * a selection and what Mouse's listeners change show at the next frame.
   */
  redraws = 0;
  /** An AS3 host chooses which loaded movie may pick buttons; global mouse events still reach all. */
  pickable = true;
  /**
   * Set by an AS3 host for a press on a button of any movie it holds,
   * which moves no movie's focus, as Flash Player 32 has it; a movie of its
   * own, a main SWF, has its button take its field's focus.
   */
  keepFocus = false;
  /** Whether the press the host is handing on is on an object of its own, which no menu tracks. */
  hostPressed = false;
  onCursor: ((cursor: Cursor) => void) | null = null;
  private hover: DisplayObject | null = null;
  private pressed: DisplayObject | null = null;
  private hoverAt: Spot | null = null;
  private pressedAt: Spot | null = null;
  /** Whether the left button is down after a press here. */
  private held = false;
  /** Where the pointer last was over the player; null before it came, or once it left. */
  private last: PointerState | null = null;
  private moved: PointerState | null = null;
  private shown: Cursor = "default";
  private drag: Drag | null = null;
  private selection: { field: TextObject; anchor: number } | null = null;
  /** The link the button is down on, until the release clicks it. */
  private link: PressedLink | null = null;
  /**
   * What was under the pointer when a press came, before its handlers ran,
   * and where it was, for one they make again in its place; null but
   * between the two.
   */
  private beforePress: { target: DisplayObject | null; at: Spot | null } | null = null;
  /** Whether the focus moved the hover since the pointer's last input, which alone picks again. */
  private byFocus = false;

  constructor(
    private readonly stage: Container,
    private readonly avm1: Avm1,
    private readonly root: MovieClip | null = null,
  ) {
    avm1.pointer = this;
  }

  /**
   * One drag at a time: a new one takes over from any other. The bounds,
   * left, top, right and bottom, are cut to whole pixels, what is no number
   * to 0, and either way round.
   */
  startDrag(target: DisplayObject, lockCenter: boolean, bounds: number[] | null): void {
    // Kept as 32 bits of twips, which a bound past them wraps round.
    const [left, top, right, bottom] = (bounds ?? []).map((v) => (((v | 0) * 20) | 0) / 20);
    this.drag = {
      target,
      lockCenter,
      bounds: bounds
        ? {
            xMin: Math.min(left, right),
            yMin: Math.min(top, bottom),
            xMax: Math.max(left, right),
            yMax: Math.max(top, bottom),
          }
        : null,
      lastX: this.last?.x ?? 0,
      lastY: this.last?.y ?? 0,
    };
    this.dragged(false);
  }

  stopDrag(): void {
    this.dragged(false);
    this.drag = null;
  }

  /**
   * The dragged clip brought to where the pointer is, and its `_droptarget`
   * the topmost clip or button under the pointer, the dragged clip left
   * out, as Ruffle picks it; a drag of one taken off the stage ends. The
   * drop target is as after the last move's handlers or the last frame's
   * scripts, which a drag that starts or stops leaves (Flash Player 32).
   */
  private dragged(drop = true): void {
    const drag = this.drag;
    if (drag === null) {
      return;
    }

    const d = drag.target;
    if (!this.onStage(d)) {
      this.drag = null;
      return;
    }

    const x = this.last?.x ?? 0;
    const y = this.last?.y ?? 0;
    dragTo(this.stage, drag, x, y);

    if (drop && d instanceof MovieClip) {
      const visible = d.visible;
      d.visible = false;
      try {
        this.avm1.dropTargets.set(d, this.dropTargetAt(x, y));
      } finally {
        d.visible = visible;
      }
    }
  }

  get captured(): boolean {
    return this.held;
  }

  cursor(): Cursor {
    return this.shown;
  }

  post(p: PointerState): void {
    this.moved = p;
  }

  flush(): void {
    const p = this.moved;
    if (p) {
      this.handle("move", p);
    }
  }

  /** AVM1 has no events for the middle or right button, so the browser keeps its menu and scroll. */
  taken(): boolean {
    return false;
  }

  /**
   * Flash scrolls a selectable field before Mouse.onMouseWheel. Several steps
   * in one frame deliver one onScroller at the final position.
   */
  wheel(p: PointerState, delta: number): boolean {
    this.handle("move", p);
    const target = this.pick(p.x, p.y, "scroll");
    const field =
      target instanceof TextObject && target.selectable && target.mouseWheelEnabled ? target : null;
    const max = field ? maxScrollV(field) : 1;
    if (delta === 0) {
      return max > 1;
    }

    if (field && max > 1) {
      const line = Math.max(1, Math.min(field.scrollV - delta, max));
      if (line !== field.scrollV) {
        field.scrollV = line;
        field.invalidate(CONTENT);
        field.scrollTold?.(field);
        this.redraws++;
      }
    }

    const heard = this.avm1.input.mouseHeard;
    if (heard) {
      this.avm1.input.mouseWheel(delta, this.pick(p.x, p.y, "wheel"));
    }

    return heard || max > 1;
  }

  /** The host broadcasts first, before either VM chooses the button an event reaches. */
  broadcast(type: "move" | "down" | "up", p: PointerState): void {
    this.last = p;
    this.position(p);
    if (type === "down" && (p.button ?? 0) === 0) {
      // Pickable as the move that brought the pointer here left it, an AS3
      // host's pick for this press coming after the broadcast.
      const target = this.pick(p.x, p.y);
      this.beforePress = { target, at: target ? spotOf(target) : null };
    }

    if (type !== "move") {
      this.avm1.input.mouseButton(p.button ?? 0, type === "down");
    }

    if (type === "move") {
      this.avm1.clipEvent(ClipEvent.mouseMove);
    } else if ((p.button ?? 0) === 0) {
      this.avm1.printing.gesture(() =>
        this.avm1.clipEvent(type === "down" ? ClipEvent.mouseDown : ClipEvent.mouseUp),
      );
    }
  }

  private position(p: PointerState): void {
    if (!this.root) {
      this.avm1.mouseX = p.x;
      this.avm1.mouseY = p.y;
      return;
    }

    const inverse = this.root.parent && invert(toStage(this.root.parent, this.stage));
    const [x, y] = inverse ? apply(inverse, p.x, p.y) : [p.x, p.y];
    this.avm1.mouseX = x;
    this.avm1.mouseY = y;
  }

  /** Reconcile an AS3 host's pick before it dispatches its own mouse events. */
  sync(p: PointerState, pickable: boolean): void {
    this.last = p;
    this.position(p);
    this.pickable = pickable;
    // A press's pick waits for its handle, which weighs it against the one before its handlers.
    if (this.beforePress === null) {
      this.frameEnded(true);
    }
  }

  /** A press its host broadcast but never handed on, an error between them, forgotten. */
  forgetPress(): void {
    this.beforePress = null;
  }

  handle(type: "move" | "down" | "up" | "leave", p: PointerState, broadcast = true): void {
    // A move posted before this input comes first; a move given now replaces it.
    if (type === "move") {
      this.moved = null;
    } else {
      this.flush();
    }

    this.replaced();

    // Left with the button up: nothing is under it. With the button down, Flash keeps the mouse.
    if (type === "leave") {
      this.beforePress = null;
      if (!this.held) {
        const hover = this.hover;
        this.last = null;
        this.send(this.hoverTo(null, []));
        this.hovered(hover);
      }

      return;
    }

    const at = this.last;
    if (broadcast && type === "move" && at && at.x === p.x && at.y === p.y) {
      return;
    }

    this.last = p;
    // A press elsewhere with no move there first, a finger's, is a move of the pointer too.
    if (at === null || at.x !== p.x || at.y !== p.y) {
      this.leaveFocus([]);
    }

    const left = (p.button ?? 0) === 0;
    // Every clip's clip event first, and what they queue runs, before the
    // pick, which a press weighs against the one before them.
    if (broadcast) {
      this.broadcast(type, p);
    } else {
      this.position(p);
    }

    // What the handlers took off the list and a goto made again in its place
    // is the one made again.
    this.replaced();
    this.dragged();
    // A canceled press lets go without activating a button or a menu item.
    const target = p.canceled && left ? null : this.pick(p.x, p.y);
    const hovered = this.hover;
    const before = this.beforePress;
    this.beforePress = null;
    const events: ButtonEvent[] = [];
    const byFocus = this.leaveFocus(events);
    // A press reaches only what was under the pointer before its handlers ran
    // and still is after them, as Flash Player 32 has it: what they took from
    // under it rolls out, as with the button up, and what they brought under
    // it takes nothing, not even a drag over while the button stays down,
    // until the release rolls it over. One a goto made again in its place, at
    // its depth, of its character, is still the one it was, and pressed. Nor
    // does a press reach a button or a clip once the focus has moved the
    // hover, before it or in its handlers, and the pointer not since.
    const changed =
      left &&
      type === "down" &&
      ((byFocus && !(target instanceof TextObject)) ||
        (before !== null && target !== (before.target && this.again(before.target, before.at))));
    if (changed) {
      this.hoverTo(null, events);
    }

    // What a release's handlers moved the focus off is dragged over again before it is released.
    if (byFocus && type === "up") {
      this.hoverTo(target, events);
    }

    // The button's state first, which the hover's events follow, as Ruffle has it.
    const held = this.held;
    if (left && type !== "move") {
      this.held = type === "down";
    }

    if (changed) {
      this.hover = target;
      this.hoverAt = target ? spotOf(target) : null;
    } else {
      this.hoverTo(target, events);
    }

    if (left && type === "down") {
      const pressed = changed ? null : this.hover;
      this.selection = null;
      const field = pressed instanceof TextObject ? pressed : null;
      const url = field ? linkFormatAt(field, this.stage, p.x, p.y)?.url : undefined;
      this.link = field && url ? { field, url, x: p.x, y: p.y } : null;
      // Where the press is in the text, as the field was scrolled before it.
      const position = field?.selectable ? this.textPosition(field, p.x, p.y) : 0;
      // keepFocus is the host's: a button of any of its movies under the pointer once the press's
      // handlers ran, whether or not the press reaches it (`pressed`), as Flash Player 32 keeps
      // a field's focus when a Mouse listener brings a button under the press.
      if (!this.keepFocus && (field || this.avm1.focused instanceof TextObject)) {
        this.avm1.focus(field, true);
      }

      if (field) {
        stateOf(field).selected = true;
        field.select(position, position);
        this.selection = field.selectable ? { field, anchor: position } : null;
      }

      this.pressed = pressed;
      this.pressedAt = pressed ? this.hoverAt : null;
      if (pressed) {
        events.push([pressed, ClipEvent.press]);
      }
    } else if (type === "down" && p.button === 2) {
      this.menuPressed(target, p);
    } else if (left && type === "up" && held) {
      this.selection = null;
      const pressed = this.pressed;
      const hover = this.hover;
      this.pressed = null;
      this.pressedAt = null;
      if (pressed && hover && same(pressed, hover)) {
        events.push([pressed, ClipEvent.release]);
      } else if (hover && this.tracking(pressed) && this.avm1.input.tracksAsMenu(hover)) {
        // A menu's: the item it is let go over is released.
        events.push([hover, ClipEvent.release]);
      } else {
        // Released elsewhere, or after a press on nothing: what is under it is rolled over. A
        // menu's item pressed is no more than left.
        if (pressed && !this.avm1.input.tracksAsMenu(pressed)) {
          events.push([pressed, ClipEvent.releaseOutside]);
        }

        if (hover && !events.some(([d, e]) => d === hover && e === ClipEvent.rollOver)) {
          events.push([hover, ClipEvent.rollOver]);
        }
      }
    }

    const selection = this.selection;
    if (type === "move" && this.held && selection && this.onStage(selection.field)) {
      selection.field.select(selection.anchor, this.textPosition(selection.field, p.x, p.y));
    }

    // A field that is not selectable has the focus for its link alone: off it, both are gone.
    const link = this.link;
    if (link && !link.field.selectable && !this.onLink(link, p)) {
      this.link = null;
      if (this.avm1.focused === link.field) {
        this.avm1.focus(null, true);
      }
    }

    if (left && type !== "move") {
      this.avm1.printing.gesture(() => this.send(events));
    } else {
      this.send(events);
    }

    this.settle(p, left && type === "down");
    this.hovered(hovered);
    if (left && type === "up") {
      this.released(p);
    }

    // After the input and what it ran, as Ruffle resets the focus's highlight.
    this.avm1.focusTracker.pointerInput(type, p.button ?? 0);
  }

  /** The left button let go: a link pressed and let go of at much the same place is clicked. */
  private released(p: PointerState): void {
    const link = this.link;
    this.link = null;
    if (link && !p.canceled && this.hover === link.field && near(p, link)) {
      const format = this.onLink(link, p);
      if (format) {
        followLink(this.avm1, link.field, format);
      }
    }
  }

  /** The format of `link`'s text, where the pointer is on it. */
  private onLink({ field, url }: PressedLink, p: PointerState): CharFormat | null {
    const format = linkFormatAt(field, this.stage, p.x, p.y);
    return format?.url === url ? format : null;
  }

  /**
   * A right press, which opens the context menu: a selectable field without
   * the focus takes it and the caret, as by a left press, and a field that
   * is not selectable too, where the press is on a link of it; the one that
   * has it keeps its caret and its selection, and a press on anything else
   * moves no focus (Flash Player 32).
   */
  private menuPressed(target: DisplayObject | null, p: PointerState): void {
    const spot = this.pickable ? this.menuSpot(p.x, p.y) : null;
    const field = spot?.link ? spot.target : target;
    if (!(field instanceof TextObject) || field === this.avm1.focused) {
      return;
    }

    const position = this.textPosition(field, p.x, p.y);
    this.avm1.focus(field, true);
    stateOf(field).selected = true;
    field.select(position, position);
  }

  private textPosition(field: TextObject, x: number, y: number): number {
    const inverse = invert(toStage(field, this.stage));
    const [localX, localY] = inverse ? apply(inverse, x, y) : [0, 0];
    return caretAt(field, localX * 20, localY * 20);
  }

  /**
   * After a frame: what is under a pointer that has not moved, picked
   * again where nothing was or the hover was hidden or removed, as
   * Ruffle's update does, so a button that comes under an idle pointer
   * gets its roll over, and one hidden from under it its roll out. Not
   * where the focus moved the hover, which stays till the pointer moves.
   */
  frameEnded(repick = false): void {
    this.replaced();
    this.dragged();
    const p = this.last;
    const hover = this.hover;
    if (p === null || (!repick && (this.byFocus || (hover?.visible && this.onStage(hover))))) {
      return;
    }

    this.send(this.hoverTo(this.pick(p.x, p.y), []));
    this.hovered(hover);
  }

  /** Flash draws the stage as what is under the pointer changes from `was`, once the handlers have run. */
  private hovered(was: DisplayObject | null): void {
    if (this.hover !== was) {
      pictureDrawn();
    }
  }

  /**
   * Whether a press tracks as a menu's, as Flash Player 32's projector
   * traced it: one on nothing (in an AS3 host, on none of its objects
   * either), or on an item that tracks as a menu's, its `trackAsMenu` a
   * script's or else its tag's, while no script drags a clip. Other items that track as a menu's then hear `dragOver` and
   * `dragOut` as the pointer crosses them, and the one it is let go over
   * its `release`; a press on anything else is that object's alone.
   */
  private tracking(pressed = this.pressed): boolean {
    return (
      this.drag === null &&
      (pressed === null ? !this.hostPressed : this.avm1.input.tracksAsMenu(pressed))
    );
  }

  /**
   * The hover moved to `target`: with the button up, a roll out of what it
   * was over and a roll over of what it is over; with it down, a drag out
   * of the one and a drag over of the other, the pressed object's as the
   * pointer leaves it and comes back, any other's only where it tracks as
   * a menu, but while a script drags a clip (Ruffle's order: the pressed
   * object's drag over before the drag out of what the pointer left).
   * Flash Player 32 sent no drag over or out to another button.
   */
  private hoverTo(target: DisplayObject | null, events: ButtonEvent[]): ButtonEvent[] {
    const hover = this.hover;
    if (target === hover) {
      return events;
    }

    if (!this.held) {
      if (hover) {
        events.push([hover, ClipEvent.rollOut]);
      }

      if (target) {
        events.push([target, ClipEvent.rollOver]);
      }
    } else {
      const pressed = this.pressed;
      const menu = (d: DisplayObject) => this.tracking() && this.avm1.input.tracksAsMenu(d);
      if (target && target === pressed) {
        events.push([target, ClipEvent.dragOver]);
      }

      if (hover && (hover === pressed || menu(hover))) {
        events.push([hover, ClipEvent.dragOut]);
      }

      if (target && target !== pressed && menu(target)) {
        events.push([target, ClipEvent.dragOver]);
      }
    }

    this.hover = target;
    this.hoverAt = target ? spotOf(target) : null;
    return events;
  }

  /**
   * The focus moved to `d`, a button or a clip, or to a field or nothing,
   * null: the hover goes with it, though the pointer is elsewhere, until its
   * next input. What it was over rolls out and `d` over, `d` itself where it
   * was over it, and where a script asks for the focus it has. With the
   * button down on an object that one is dragged out of, and let go of
   * outside where the focus goes to another (Flash Player 32). Handlers run
   * once the script that asked has, or `now`, for Tab, whose move they come
   * before.
   */
  focusMoved(d: DisplayObject | null, now: boolean): void {
    this.replaced();
    const { hover, pressed } = this;
    const events: ButtonEvent[] = [];
    if (hover) {
      events.push([hover, hover === pressed ? ClipEvent.dragOut : ClipEvent.rollOut]);
    }

    if (d && d === pressed) {
      events.push([d, ClipEvent.dragOver]);
    } else if (d) {
      if (pressed) {
        events.push([pressed, ClipEvent.releaseOutside]);
        this.pressed = null;
        this.pressedAt = null;
      }

      events.push([d, ClipEvent.rollOver]);
    }

    this.hover = d;
    this.hoverAt = d && spotOf(d);
    this.byFocus = true;
    this.send(events, now);
  }

  /**
   * After the pointer's input, whose handlers may have moved the focus and
   * the hover with it: back to what is under it, as many times as Flash
   * Player 32 does it for a clip whose onRollOver moves the focus. A field a
   * press's handlers gave it loses it so, as the press is on something else.
   */
  private settle(p: PointerState, press: boolean): void {
    const events: ButtonEvent[] = [];
    for (let i = 0; i < FOCUS_PICKS && this.leaveFocus(events); i++) {
      const target = this.pick(p.x, p.y);
      const { focused } = this.avm1;
      if (press && !this.keepFocus && focused instanceof TextObject && target !== focused) {
        this.avm1.focus(target instanceof TextObject ? target : null, true);
      }

      this.send(this.hoverTo(target, events));
      events.length = 0;
    }
  }

  /**
   * The hover the pointer's again, where the focus moved it. One it was
   * moved onto with the button down rolls out, as with it up.
   */
  private leaveFocus(events: ButtonEvent[]): boolean {
    const { byFocus, hover } = this;
    this.byFocus = false;
    if (byFocus && this.held && hover && hover !== this.pressed) {
      events.push([hover, ClipEvent.rollOut]);
      this.hover = null;
      this.hoverAt = null;
    }

    return byFocus;
  }

  /**
   * A hover or a pressed object taken off the stage, a goto having made it
   * again at its depth, is the one made again, in its state, as Ruffle has
   * it: a button a press's goto remakes still takes the release.
   */
  private replaced(): void {
    this.hover = this.again(this.hover, this.hoverAt);
    this.pressed = this.again(this.pressed, this.pressedAt);
  }

  private again(d: DisplayObject | null, spot: Spot | null): DisplayObject | null {
    if (d === null || this.onStage(d)) {
      return d;
    }

    const found =
      spot && this.onStage(spot.parent)
        ? spot.parent.children.find(
            (c) => c !== d && c.depth === spot.depth && c.character?.id === spot.id,
          )
        : undefined;
    if (found instanceof ButtonObject && d instanceof ButtonObject && found.state !== d.state) {
      found.setState(d.state, false);
    }

    return found ?? null;
  }

  /**
   * The events to their objects: a hidden button up gets none, one not up
   * all, and a hidden clip only those of the pointer leaving it, its roll
   * out, drag out and release outside, as Flash Player 32 sends them
   * where Ruffle's filter_clip_event sends the last alone; one disabled
   * gets none, a button going up whatever the event, a clip staying on its
   * frame (Flash Player 32), and the pointer letting go of it, so that
   * enabled again under the pointer it gets its roll over (Avm1Button's).
   * Then the cursor follows what is under it.
   */
  private send(events: ButtonEvent[], now = true): void {
    const kept: ButtonEvent[] = [];
    for (const event of events) {
      const [d, e] = event;
      const button = d instanceof ButtonObject ? d : null;
      if (!d.visible && (button ? button.state === "up" : !LEAVING.has(e))) {
        continue;
      }

      if (!this.avm1.input.flag(d, "enabled")) {
        this.letGo(d);
        continue;
      }

      kept.push(event);
    }

    if (kept.length > 0) {
      // A text field's, a press on it that sets its caret, wait for the next frame.
      if (kept.some(([d]) => !(d instanceof TextObject))) {
        this.redraws++;
      }

      this.avm1.input.buttonEvents(kept, now);
    }

    this.updateCursor();
  }

  /** A disabled button or clip let go of, the button up. */
  private letGo(d: DisplayObject): void {
    if (this.hover === d) {
      this.hover = null;
      this.hoverAt = null;
    }

    if (this.pressed === d) {
      this.pressed = null;
      this.pressedAt = null;
    }

    if (d instanceof ButtonObject && d.state !== "up") {
      d.setState("up", false);
      this.redraws++;
    }
  }

  /**
   * What takes the pointer at (x, y) on the stage: the topmost button or
   * clip in button mode there, searched from the topmost level down
   * (Ruffle's mouse_pick_avm1).
   */
  private pick(x: number, y: number, mode: PickMode = "button"): DisplayObject | null {
    return this.pickable ? this.targetAt(x, y, mode) : null;
  }

  /**
   * What `_droptarget` names at (x, y): the clip or text field there, for a
   * button the clip it is in, and nothing for what a level draws itself
   * (Flash Player 32).
   */
  private dropTargetAt(x: number, y: number): DisplayObject | null {
    let d = this.targetAt(x, y, "drop");
    while (d instanceof ButtonObject) {
      d = d.parent;
    }

    return d === null || this.avm1.levels.levelOf(d) !== null ? null : d;
  }

  /** Whether this movie has a button or a clip in button mode under the host's pointer, not a field. */
  pressable(x: number, y: number): boolean {
    const target = this.targetAt(x, y);
    return target !== null && !(target instanceof TextObject);
  }

  /** What a right click at (x, y) is on, and the link there where it is a field's. */
  menuSpot(x: number, y: number): MenuSpot {
    const target = this.targetAt(x, y, "content");
    const link = target instanceof TextObject ? linkFormatAt(target, this.stage, x, y) : null;
    return { target, link };
  }

  /** Whether this movie has a button, a selectable field or a link under the host's pointer. */
  hit(x: number, y: number): boolean {
    return this.targetAt(x, y) !== null;
  }

  private targetAt(x: number, y: number, mode: PickMode = "button"): DisplayObject | null {
    if (this.root) {
      return this.pickIn(this.root, x, y, mode);
    }

    const children = this.stage.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const found = this.pickIn(children[i], x, y, mode);
      if (found) {
        return found;
      }
    }

    return null;
  }

  /**
   * What `d` picks at (x, y): in content mode the innermost clip whose own
   * drawing is there, the button or the text field whose box is, the topmost
   * deciding, whatever handles the mouse there or has a hitArea; in drop mode
   * too, but nothing where a mask layer leaves it out.
   */
  private pickIn(
    d: DisplayObject,
    x: number,
    y: number,
    mode: PickMode = "button",
  ): DisplayObject | null {
    if (!d.visible || d.clipDepth > 0 || d.maskOf) {
      return null;
    }

    if ((mode === "wheel" || mode === "scroll") && d instanceof TextObject) {
      return (mode === "wheel" || d.selectable) &&
        hitsOwnPoint(d, x, y, this.stage, this.avm1.quality)
        ? d
        : null;
    }

    if (d instanceof TextObject) {
      // One that is not selectable lets the pointer through, but on its links (Flash Player 32).
      const hit =
        mode === "drop" || mode === "content"
          ? hitsOwnPoint(d, x, y, this.stage, this.avm1.quality)
          : (d.selectable || linkFormatAt(d, this.stage, x, y) !== null) &&
            hitsPoint(d, x, y, false, this.stage);
      return hit && (mode === "content" || !this.clipped(d, x, y)) ? d : null;
    }

    // A button: what is in the state it shows first, a clip in button mode
    // there taking the pointer from it, then its hit test state, tested as
    // its child, whatever state it shows.
    if (d instanceof ButtonObject) {
      const shown = this.pickChildren(d, x, y, mode);
      if (shown || mode === "wheel") {
        return shown;
      }

      const area = d.hitTestState;
      if (!area) {
        return null;
      }

      const parent = area.parent;
      area.parent = d;
      parentage.changes++;
      try {
        const hit = pointerHits(area, x, y, this.stage, this.avm1.quality, "all");
        return hit && (mode === "content" || !this.clipped(d, x, y)) ? d : null;
      } finally {
        area.parent = parent;
        parentage.changes++;
      }
    }

    if (!(d instanceof MovieClip)) {
      return null;
    }

    // A clip in button mode takes the pointer itself, its children's
    // buttons and fields with it, where its hitArea, or else it, is drawn,
    // a text field in it by its whole box, and what is hidden in the area,
    // not in the clip, all the same; where it misses, its children may
    // still be hit.
    const drawing = mode === "drop" || mode === "content";
    if (mode !== "wheel" && !drawing && this.avm1.input.buttonMode(d)) {
      const area = this.avm1.input.hitArea(d);
      const { quality } = this.avm1;
      const hit = pointerHits(area ?? d, x, y, this.stage, quality, area ? "area" : "shown");
      if (hit && !this.clipped(d, x, y)) {
        return d;
      }

      if (mode === "scroll") {
        return null;
      }
    }

    const child = this.pickChildren(d, x, y, mode);
    // A clip's own drawing, as the drawing API makes it, below its children.
    return (
      child ??
      ((drawing || mode === "wheel") &&
      d.drawing !== null &&
      hitsOwnPoint(d, x, y, this.stage, this.avm1.quality) &&
      (mode !== "drop" || !this.clipped(d, x, y))
        ? d
        : null)
    );
  }

  private pickChildren(d: Container, x: number, y: number, mode: PickMode): DisplayObject | null {
    const children = d.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (
        child instanceof MovieClip ||
        child instanceof ButtonObject ||
        child instanceof TextObject
      ) {
        const found = this.pickIn(child, x, y, mode);
        if (found) {
          return found;
        }
      } else if (mode === "wheel" && child.visible && child.clipDepth === 0 && !child.maskOf) {
        // The global listener gets the owner of the artwork currently shown,
        // including a button's visible records, independent of its hit area.
        if (child instanceof Container) {
          const found = this.pickChildren(child, x, y, mode);
          if (found) {
            return found;
          }
        } else if (hitsOwnPoint(child, x, y, this.stage, this.avm1.quality)) {
          for (let owner: DisplayObject | null = d; owner; owner = owner.parent) {
            if (owner instanceof MovieClip) {
              return owner;
            }
          }
        }
      } else if (
        (mode === "drop" || mode === "content") &&
        d instanceof MovieClip &&
        this.drawnAt(child, x, y) &&
        (mode === "content" || !this.clipped(child, x, y))
      ) {
        return d;
      }
    }

    return null;
  }

  /**
   * Whether a mask, a script's or a timeline's mask layer, over `d` or over
   * what holds it leaves (x, y) out: it takes no pointer there, wherever its
   * hitArea is. A mask layer over the hitArea alone takes nothing away, a
   * mask a script gave it does (Flash Player 32).
   */
  private clipped(d: DisplayObject, x: number, y: number): boolean {
    return clippedAt(d, probeAt(x, y, this.stage, this.avm1.quality), true);
  }

  /** Whether `d`, a shape or anything but a clip or button, draws at (x, y), shown and no mask. */
  private drawnAt(d: DisplayObject, x: number, y: number): boolean {
    return (
      d.visible &&
      d.clipDepth === 0 &&
      !d.maskOf &&
      pointerHits(d, x, y, this.stage, this.avm1.quality, "shown")
    );
  }

  /** Whether `d` is still on the stage, not taken off since it was picked. */
  private onStage(d: DisplayObject): boolean {
    let o: DisplayObject | null = d;
    while (o && o !== this.stage) {
      o = o.parent;
    }

    return o === this.stage;
  }

  /**
   * The hand over a link, over a button whose useHandCursor and enabled are
   * true, and over a clip whose nearest ancestor in button mode, itself
   * perhaps, has them so; the I-beam over other text, the arrow elsewhere,
   * and nothing while Mouse.hide holds.
   */
  updateCursor(): void {
    let cursor: Cursor = this.avm1.input.mouseShown ? "default" : "none";
    const hover = this.avm1.input.mouseShown ? this.hover : null;
    if (hover instanceof TextObject) {
      const at = this.last;
      cursor = at && linkFormatAt(hover, this.stage, at.x, at.y) ? "pointer" : "text";
    } else if (hover instanceof ButtonObject) {
      cursor = this.hand(hover) ? "pointer" : "default";
    } else {
      for (let o = hover; o && o !== this.stage; o = o.parent) {
        if (o instanceof MovieClip && this.avm1.input.buttonMode(o)) {
          cursor = this.hand(o) ? "pointer" : "default";
          break;
        }
      }
    }

    if (cursor !== this.shown) {
      this.shown = cursor;
      this.onCursor?.(cursor);
    }
  }

  private hand(d: DisplayObject): boolean {
    return this.avm1.input.flag(d, "useHandCursor") && this.avm1.input.flag(d, "enabled");
  }
}

/** How often a handler may move the focus as the pointer's input is handled, the hover picked again after each. */
const FOCUS_PICKS = 5;

/** The events of the pointer leaving a clip, which it gets hidden too. */
const LEAVING: ReadonlySet<number> = new Set([
  ClipEvent.rollOut,
  ClipEvent.dragOut,
  ClipEvent.releaseOutside,
]);

function spotOf(d: DisplayObject): Spot | null {
  return d.parent ? { parent: d.parent, depth: d.depth, id: d.character?.id } : null;
}

/**
 * Whether a release is on what was pressed: the same object, or one a goto
 * made again in its place, at its depth, of its character, as Ruffle's
 * check_display_object_equality has it.
 */
function same(a: DisplayObject, b: DisplayObject): boolean {
  return (
    a === b ||
    (a.parent === b.parent &&
      a.depth === b.depth &&
      a.character !== null &&
      a.character?.id === b.character?.id)
  );
}
