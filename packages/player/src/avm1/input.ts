// An AVM1 movie's input as its scripts see it: Key's state and its
// listeners, keyPress's buttons and clips, Mouse's listeners and wheel,
// and the pointer's button events to buttons and to clips in button mode,
// in Ruffle's (https://github.com/ruffle-rs/ruffle) order (Avm1Button,
// MovieClip's event_dispatch: MIT OR Apache-2.0, Copyright (c) 2018-2022
// Ruffle LLC and Ruffle contributors). avm1/keyboard.ts and
// avm1/pointer.ts turn the host's events into these.
import { ButtonCondition, ClipEvent } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import {
  ButtonObject,
  Container,
  type DisplayObject,
  MovieClip,
  TextObject,
} from "../display/display.js";
import type { Avm1 } from "./avm1.js";
import { ClipNative, give, nativeOf } from "./clip-native.js";
import type { InputState } from "./globals/Key.js";
import { ON_BUTTON } from "./handlers.js";
import { BLOCK, NO_ARGS, NORMAL, NOTIFY, Queued } from "./queue.js";
import { handlersOfButton, NO_HANDLERS } from "./swf.js";

/** The pointer's events that make a clip a button where its clip actions have one (Ruffle's BUTTON_EVENT_FLAGS). */
const BUTTON_EVENTS =
  ClipEvent.press |
  ClipEvent.release |
  ClipEvent.releaseOutside |
  ClipEvent.rollOver |
  ClipEvent.rollOut |
  ClipEvent.dragOver |
  ClipEvent.dragOut |
  ClipEvent.keyPress;

/** The button transition each of the pointer's events is, by the event's bit (Ruffle's Avm1Button). */
const CONDITIONS = new Map<number, number>([
  [ClipEvent.rollOver, ButtonCondition.idleToOverUp],
  [ClipEvent.rollOut, ButtonCondition.overUpToIdle],
  [ClipEvent.press, ButtonCondition.overUpToOverDown],
  [ClipEvent.release, ButtonCondition.overDownToOverUp],
  [ClipEvent.releaseOutside, ButtonCondition.outDownToIdle],
  [ClipEvent.dragOut, ButtonCondition.overDownToOutDown],
  [ClipEvent.dragOver, ButtonCondition.outDownToOverDown],
]);

/** The frame label a clip in button mode goes to and stops at on each of the pointer's events. */
const LABELS = new Map<number, string>([
  [ClipEvent.rollOut, "_up"],
  [ClipEvent.releaseOutside, "_up"],
  [ClipEvent.rollOver, "_over"],
  [ClipEvent.release, "_over"],
  [ClipEvent.dragOut, "_over"],
  [ClipEvent.press, "_down"],
  [ClipEvent.dragOver, "_down"],
]);

/** What Mouse's listeners hear of the pointer's clip events. */
const MOUSE_MESSAGES = new Map<number, string>([
  [ClipEvent.mouseMove, "onMouseMove"],
  [ClipEvent.mouseDown, "onMouseDown"],
  [ClipEvent.mouseUp, "onMouseUp"],
]);

/** The state a button goes to on each of the pointer's events (Ruffle's Avm1Button: a drag out shows over). */
const BUTTON_STATES = new Map<number, "up" | "over" | "down">([
  [ClipEvent.rollOver, "over"],
  [ClipEvent.rollOut, "up"],
  [ClipEvent.press, "down"],
  [ClipEvent.release, "over"],
  [ClipEvent.releaseOutside, "up"],
  [ClipEvent.dragOut, "over"],
  [ClipEvent.dragOver, "down"],
]);

/** The movie's keys and pointer, as its scripts see them. */
export class Avm1Input implements InputState {
  /** The keys down by Flash's codes, the mouse's buttons among them as 1, 2 and 4. */
  private readonly keysDown = new Set<number>();
  /**
   * The keys toggled on, by their codes: each press of a key, a mouse
   * button's too, turns it on or off, Caps Lock's as any other's (the
   * corpus's `key_isToggled`).
   */
  private readonly toggled = new Set<number>();
  keyCode = 0;
  keyAscii = 0;
  private shown = true;

  constructor(private readonly movie: Avm1) {}

  keyIsDown(code: number): boolean {
    return this.keysDown.has(code);
  }

  keyToggled(code: number): boolean {
    return this.toggled.has(code);
  }

  /**
   * Every key let go, with no event, as the player loses focus
   * (Player.setActive): their releases go elsewhere and never come. The
   * mouse's buttons, 1, 2 and 4, stay the pointer's, which tells their
   * releases. What is toggled stays, as a release toggles nothing.
   */
  releaseKeys(): void {
    for (const code of this.keysDown) {
      if (code !== 1 && code !== 2 && code !== 4) {
        this.keysDown.delete(code);
      }
    }
  }

  get mouseShown(): boolean {
    return this.shown;
  }

  set mouseShown(shown: boolean) {
    this.shown = shown;
    this.movie.pointer?.updateCursor();
  }

  /** A mouse button, as the pointer gives it (0 left, 1 middle, 2 right), down or up: Key's 1, 4 or 2. */
  mouseButton(button: number, down: boolean): void {
    const code = button === 0 ? 1 : button === 1 ? 4 : button === 2 ? 2 : 0;
    if (code === 0) {
      return;
    }

    this.keyState(code, down);
  }

  /**
   * A key down or up in Key's state: the last key, a press toggling it
   * unless it was already down (a held key's repeats do not), as Ruffle's
   * input state has it.
   */
  private keyState(code: number, down: boolean): void {
    this.keyCode = code;
    if (code === 0) {
      return;
    }

    if (!down) {
      this.keysDown.delete(code);
      return;
    }

    if (!this.keysDown.has(code) && !this.toggled.delete(code)) {
      this.toggled.add(code);
    }

    this.keysDown.add(code);
  }

  /**
   * A key pressed or let go (avm1/keyboard.ts): every clip's keyDown or
   * keyUp clip actions, the newest first as a mouse event's (Flash Player
   * 32), then Key's listeners' onKeyDown or onKeyUp; then, for a press of a
   * key that `press` is a keyPress of, the first button or clip in the
   * order they are drawn whose keyPress it is runs its actions for it. The
   * queue runs once. Whether a keyPress ran. Without `tabs`, as for a movie
   * an AS3 host holds, whose Tab moves the focus through the host's order,
   * Tab moves nothing here.
   */
  key(
    down: boolean,
    keyCode: number,
    charCode: number,
    press: number,
    typed = 0,
    shift = false,
    tabs = true,
  ): boolean {
    if (this.movie.halted || !this.movie.loaded) {
      return false;
    }

    this.keyState(keyCode, down);
    this.keyAscii = charCode;
    this.movie.timers.begin();
    try {
      // What has the focus also hears onKeyDown or onKeyUp, from SWF 6, while the highlight is
      // active: a clip after its own clip actions, a button before every clip's, where Flash has
      // it among them by when it was made.
      const event = down ? ClipEvent.keyDown : ClipEvent.keyUp;
      const focused = this.movie.focusTracker.focusedObject;
      const heard =
        this.movie.version >= 6 &&
        this.movie.focusTracker.highlight !== "inactive" &&
        focused !== null &&
        this.flag(focused, "enabled")
          ? focused
          : null;
      if (heard instanceof ButtonObject) {
        this.movie.events.method(heard, event, false);
      }

      this.toClips(event, (clip) => clip === heard);
      this.notify("keyFace", down ? "onKeyDown" : "onKeyUp");
      const pressed = down && press !== 0 && this.queueKeyPress(press);

      // A key no keyPress took: Tab moves the focus, after what is queued runs; Enter and Space
      // press what has it.
      let used = pressed;
      let handled = pressed;
      if (down && !pressed && keyCode === 9) {
        this.movie.queue.run();
        // A movie with nothing to tab to leaves Tab to the page.
        used = tabs && this.movie.focusTracker.tab(shift);
      } else if (down && !pressed && (keyCode === 13 || typed === 32)) {
        // A press it made keeps the page from acting on the key too: Space would scroll it.
        used = this.movie.focusTracker.activate();
        handled = used;
      }

      this.movie.queue.run();
      this.keyShown(handled);
      return used;
    } finally {
      this.movie.timers.end();
    }
  }

  /** Text typed with no key events (avm1/keyboard.ts): a keyPress of its character, as `key` runs one. */
  keyPress(press: number): boolean {
    if (this.movie.halted || !this.movie.loaded || press === 0) {
      return false;
    }

    this.movie.timers.begin();
    try {
      const pressed =
        this.queueKeyPress(press) || (press === 32 && this.movie.focusTracker.activate());
      this.movie.queue.run();
      this.keyShown(pressed);
      return pressed;
    } finally {
      this.movie.timers.end();
    }
  }

  /** A keyPress, or Enter or Space pressing what has the focus, draws at once as a button's events do. */
  private keyShown(handled: boolean): void {
    if (handled) {
      this.movie.redrawn();
    }
  }

  /**
   * The first button or clip, as they are drawn, the lowest first and what
   * is in one before it, whose keyPress is `press`: a button's condition
   * blocks with that key, enabled or not, with its parent as target; a
   * clip's `on (keyPress)` clip actions. A hidden clip takes none, nor what
   * is in it, a hidden button none while it is up, and a button in a button
   * none. Whether one was queued.
   */
  private queueKeyPress(press: number): boolean {
    const visit = (d: DisplayObject, inButton: boolean): boolean => {
      const button = d instanceof ButtonObject ? d : null;
      if (!d.visible && (button === null || button.state === "up")) {
        return false;
      }

      if (d instanceof Container) {
        for (const child of d.children) {
          if (visit(child, inButton || button !== null)) {
            return true;
          }
        }
      }

      if (button) {
        const id = button.character?.id;
        let found = false;
        if (!inButton && button.parent !== null && id !== undefined) {
          const swf = this.movie.swfOf(button);
          for (const h of handlersOfButton(swf, id)) {
            if (h.key === press) {
              this.movie.queue.enqueue(NORMAL, new Queued(BLOCK, button.parent, swf, h.block));
              found = true;
            }
          }
        }

        return found;
      }

      const native = d instanceof MovieClip ? nativeOf(d) : null;
      if (native !== null && this.movie.swfOf(d).version >= 5) {
        let found = false;
        for (const h of native.handlers ?? NO_HANDLERS) {
          if (h.events & ClipEvent.keyPress && h.key === press) {
            this.movie.queue.enqueue(NORMAL, new Queued(BLOCK, d, native.swf, h.block));
            found = true;
          }
        }

        return found;
      }

      return false;
    };

    return this.movie.levels.levelClips().some((level) => visit(level, false));
  }

  /** Every clip's clip actions for `event` queued, the newest clip first, and its method for it where `methods`. */
  private toClips(event: number, methods: (clip: MovieClip) => boolean): void {
    const { clips, events } = this.movie;
    for (let i = clips.list.length - 1; i >= 0; i--) {
      const clip = clips.list[i];
      if (!this.movie.removed(clip)) {
        events.dispatch(clip, event, methods(clip));
      }
    }
  }

  /** Key's or Mouse's listeners told `name` with `args`, each set's, queued after what is queued now. */
  private notify(face: "keyFace" | "mouseFace", name: string, args: avm1.Value[] = NO_ARGS): void {
    for (const set of this.movie.sets) {
      this.movie.queue.enqueue(
        NORMAL,
        new Queued(NOTIFY, this.movie.root, null, 0, 0, false, name, set[face], args),
      );
    }
  }

  /** Whether Mouse has listeners, or the page's for the wheel, which it would tell: the page keeps it otherwise. */
  get mouseHeard(): boolean {
    const { version } = this.movie;
    return this.movie.sets.some(({ mouseFace }) => {
      const listeners = avm1.get(mouseFace, "_listeners", version);
      return (
        (listeners instanceof avm1.Avm1Object &&
          avm1.toNumber(avm1.get(listeners, "length", version), version) > 0) ||
        this.movie.external.hears(mouseFace, ["onMouseWheel"])
      );
    });
  }

  /** The wheel turned by `delta` lines over `target`: Mouse's listeners' onMouseWheel, then the queue runs. */
  mouseWheel(delta: number, target: DisplayObject | null): void {
    if (this.movie.halted || !this.movie.loaded) {
      return;
    }

    this.movie.timers.begin();
    try {
      this.notify("mouseFace", "onMouseWheel", [delta, (target && give(target)) ?? undefined]);
      this.movie.queue.run();
    } finally {
      this.movie.timers.end();
    }
  }

  /**
   * Whether the pointer takes `clip` as a button (Ruffle's is_button_mode):
   * its clip actions have one of the pointer's button events, or, below
   * the root and from SWF 6, its object has one of their AS2 methods, its
   * own or inherited, a class's among them. A clip in it named as one does
   * not count (Flash Player 32).
   */
  buttonMode(clip: MovieClip): boolean {
    for (const h of nativeOf(clip)?.handlers ?? NO_HANDLERS) {
      if (h.events & BUTTON_EVENTS) {
        return true;
      }
    }

    const { movie } = this;
    return (
      clip !== movie.root && movie.methodVersion(clip) >= 6 && movie.handlers.has(clip, ON_BUTTON)
    );
  }

  /** A button's or clip's AS2 flag, `enabled` or `useHandCursor`: true where it is undefined, as Flash reads it. */
  flag(d: DisplayObject, name: "enabled" | "useHandCursor"): boolean {
    const value = this.read(d, name);
    return value === undefined || avm1.toBoolean(value, this.movie.version);
  }

  /**
   * Whether a button or clip tracks as a menu's item: its `trackAsMenu`,
   * where a script set one, else a button's own flag from its tag.
   */
  tracksAsMenu(d: DisplayObject): boolean {
    const value = this.read(d, "trackAsMenu");
    return value === undefined
      ? d instanceof ButtonObject && d.trackAsMenu
      : avm1.toBoolean(value, this.movie.version);
  }

  /**
   * What a clip's `hitArea` names, a clip, a button or a text field the
   * pointer tests in its place; null for none, as for one removed since,
   * but where another stands at its path (Flash Player 32).
   */
  hitArea(clip: MovieClip): DisplayObject | null {
    if (this.movie.version < 6) {
      return null;
    }

    const area = this.read(clip, "hitArea");
    const display = area instanceof avm1.Avm1Object ? area.display?.live()?.display : null;
    return display instanceof ClipNative ? display.target : null;
  }

  /**
   * `d`'s AVM1 object's property `name`, read as code reads it, in an
   * activation of `d`'s, as a getter `addProperty` gave it may be AVM1
   * code; undefined where it has no object, or the read throws. Within
   * a script, the begin and end go for nothing: the script's own hold.
   */
  read(d: DisplayObject, name: string): avm1.Value {
    const face = d.avm1;
    const cx = this.movie.halted ? null : this.movie.activationOf(d);
    if (face === null || cx === null) {
      return undefined;
    }

    let value: avm1.Value;
    this.movie.timers.begin();
    try {
      this.movie.rt.call(
        cx,
        () => {
          value = avm1.get(face, name, this.movie.version);
        },
        false,
      );
    } finally {
      this.movie.timers.end();
    }

    return value;
  }

  /**
   * The pointer's button events, each to its object, in the order given,
   * then the queue runs once. A button runs its condition blocks for the
   * transition, with its parent as target, plays the transition's sound
   * and changes state, then, from SWF 6, its AS2 method; a clip in button
   * mode goes to the event's frame label, if it has one, and stops, then
   * runs its clip actions and method for it. Ruffle's order (Avm1Button
   * and MovieClip's event_dispatch). Not `now`, for a script that still
   * runs, they wait in the queue for it to end.
   */
  buttonEvents(events: readonly (readonly [DisplayObject, number])[], now = true): void {
    if (this.movie.halted || !this.movie.loaded || events.length === 0) {
      return;
    }

    if (!now) {
      for (const [d, event] of events) {
        this.buttonDispatch(d, event);
      }

      return;
    }

    this.movie.timers.begin();
    try {
      for (const [d, event] of events) {
        this.buttonDispatch(d, event);
      }

      this.movie.queue.run();
      // What scripts have unloaded by now goes, whoever asked and whatever ran (Flash Player 32),
      // but not for a field's; a keyPress's, and Enter's or Space's press of what has the focus,
      // wait for the frame's end.
      if (events.some(([d]) => !(d instanceof TextObject))) {
        this.movie.loads.actionsRan();
      }
    } finally {
      this.movie.timers.end();
    }
  }

  /** One of the pointer's button events to `d`, a button or a clip in button mode, queued. */
  buttonDispatch(d: DisplayObject, event: number): void {
    if (this.movie.removed(d)) {
      return;
    }

    if (d instanceof ButtonObject) {
      this.buttonEvent(d, event);
    } else if (d instanceof MovieClip) {
      const label = LABELS.get(event);
      const timeline = this.movie.timeline(d);
      const frame = label === undefined ? undefined : timeline.labelFrame(label);
      if (frame !== undefined) {
        timeline.goto(frame, false);
      }

      this.movie.events.dispatch(d, event);
    }
  }

  private buttonEvent(button: ButtonObject, event: number): void {
    const condition = CONDITIONS.get(event) ?? 0;
    const parent = button.parent;
    const id = button.character?.id;
    if (parent !== null && id !== undefined) {
      const swf = this.movie.swfOf(button);
      for (const h of handlersOfButton(swf, id)) {
        if (h.conditions & condition) {
          this.movie.queue.enqueue(NORMAL, new Queued(BLOCK, parent, swf, h.block));
        }
      }
    }

    const state = BUTTON_STATES.get(event);
    if (state !== undefined && state !== button.state) {
      // A drag's transitions are silent.
      button.setState(state, event !== ClipEvent.dragOut && event !== ClipEvent.dragOver);
    }

    this.movie.events.method(button, event, false);
  }

  /**
   * Broadcast a pointer's event (avm1/pointer.ts): every clip's clip
   * actions for it, the newest first, then Mouse's listeners, then the
   * queue runs. A key's go by `key`.
   */
  clipEvent(event: number): void {
    if (this.movie.halted || !this.movie.loaded) {
      return;
    }

    this.movie.timers.begin();
    try {
      this.toClips(event, () => true);

      // Mouse's listeners after every clip's, as Ruffle queues them.
      const message = MOUSE_MESSAGES.get(event);
      if (message !== undefined) {
        this.notify("mouseFace", message);
      }

      this.movie.queue.run();
    } finally {
      this.movie.timers.end();
    }
  }
}
