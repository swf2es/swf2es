// The AS2 event handlers of a movie's clips and buttons (onPress,
// onEnterFrame...), remembered as Flash Player 8 and later remember them
// (docs/avm1.md, "Remembered handlers"): each frame begins by looking at
// every clip where a handler was given since the last, and what a clip has
// is asked of what it was found to have then. A clip no handler was found
// on costs a frame and an event a test of a bit.
import { ClipEvent } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import type { ButtonObject, DisplayObject } from "../display/display.js";
import type { Avm1 } from "./avm1.js";
import { nativeOf } from "./clip-native.js";

/** Handlers asked for together: their names, as the page listens for them, and their bits. */
export interface Handlers {
  readonly names: readonly string[];
  readonly bits: number;
}

const handlers = (...names: string[]): Handlers => ({
  names,
  bits: names.reduce((bits, name) => bits | avm1.handlerBit(name), 0),
});

/** The AS2 methods a clip's events call from SWF 6, by the event's bit. */
export const METHODS = new Map<number, Handlers>([
  [ClipEvent.load, handlers("onLoad")],
  [ClipEvent.enterFrame, handlers("onEnterFrame")],
  [ClipEvent.unload, handlers("onUnload")],
  [ClipEvent.mouseMove, handlers("onMouseMove")],
  [ClipEvent.mouseDown, handlers("onMouseDown")],
  [ClipEvent.mouseUp, handlers("onMouseUp")],
  [ClipEvent.keyDown, handlers("onKeyDown")],
  [ClipEvent.keyUp, handlers("onKeyUp")],
  [ClipEvent.press, handlers("onPress")],
  [ClipEvent.release, handlers("onRelease")],
  [ClipEvent.releaseOutside, handlers("onReleaseOutside")],
  [ClipEvent.rollOver, handlers("onRollOver")],
  [ClipEvent.rollOut, handlers("onRollOut")],
  [ClipEvent.dragOver, handlers("onDragOver")],
  [ClipEvent.dragOut, handlers("onDragOut")],
]);

export const ON_CONSTRUCT = handlers("onConstruct");
export const ON_DATA = handlers("onData");
const ON_ENTER_FRAME = handlers("onEnterFrame");
export const ON_LOAD = handlers("onLoad");
export const ON_UNLOAD = handlers("onUnload");

/** The AS2 methods that make a clip a button where its object, or what it inherits, has one. */
export const ON_BUTTON = handlers(
  "onPress",
  "onRelease",
  "onReleaseOutside",
  "onRollOver",
  "onRollOut",
  "onDragOver",
  "onDragOut",
);

/** What a movie's clips and buttons remember of their handlers. */
export class ClipHandlers {
  /** Whether one may have gained a handler since the frame began. */
  readonly news = new avm1.HandlerNews();
  /** The buttons, PlayingClips having the clips. */
  private buttons: ButtonObject[] = [];

  constructor(private readonly movie: Avm1) {}

  /** A button was made. */
  button(button: ButtonObject): void {
    this.buttons.push(button);
  }

  /** The buttons removed since let go of, as a frame does its clips. */
  sweep(): void {
    if (this.buttons.length > 0) {
      this.buttons = this.buttons.filter((b) => !this.movie.removed(b));
    }
  }

  /**
   * A frame begins: where a handler was given since the last did, every
   * clip and button is looked at, and remembers those it has now besides
   * those it did. Only a delete of its own has it forget one, and a load
   * into it (Contents.empty): one deleted from its prototype it goes on
   * counting as having (Flash Player 32).
   */
  look(): void {
    if (!this.news.any) {
      return;
    }

    for (const clip of this.movie.clips.list) {
      this.remember(clip);
    }

    for (const button of this.buttons) {
      this.remember(button);
    }

    this.news.clear();
  }

  private remember(d: DisplayObject): void {
    const native = nativeOf(d);
    if (native !== null) {
      native.remembered |= avm1.handlersOf(d.avm1 as avm1.Avm1Object);
    }
  }

  /**
   * Whether `d` has one of `asked`: it remembers it, or one was given to
   * anything in this frame and it has it now, or the page listens for it.
   */
  has(d: DisplayObject, asked: Handlers): boolean {
    const native = nativeOf(d);
    if (native === null) {
      return false;
    }

    const face = d.avm1 as avm1.Avm1Object;
    return (
      (native.remembered & asked.bits) !== 0 ||
      (this.news.any && (avm1.handlersOf(face) & asked.bits) !== 0) ||
      (native.listened && this.movie.external.hears(face, asked.names))
    );
  }

  /** Whether `d`'s enterFrame may have anything to run: false for most clips, which a frame passes by. */
  entersFrame(d: DisplayObject): boolean {
    const native = nativeOf(d);
    return native !== null && (native.acts || this.has(d, ON_ENTER_FRAME));
  }
}
