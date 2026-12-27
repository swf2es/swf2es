// Which objects were given event handlers, and the news of it to their
// movie (docs/avm1.md, "Remembered handlers"). Flash Player 8 and later
// remember which handlers each clip and button has, and look again only
// while something may have been given one since: Randomno's finding
// (ruffle-rs/ruffle#25815), as Flash Player 32 was measured to do. An
// object keeps the handlers it was given as bits (Avm1Object.handlers), by
// the names as they were set, not its properties' own.

/** The handlers Flash remembers: a bit each, by its place here. The first seven make a clip a button. */
const NAMES = [
  "onPress",
  "onRelease",
  "onReleaseOutside",
  "onRollOver",
  "onRollOut",
  "onDragOver",
  "onDragOut",
  "onLoad",
  "onUnload",
  "onEnterFrame",
  "onMouseMove",
  "onMouseDown",
  "onMouseUp",
  "onKeyDown",
  "onKeyUp",
  "onData",
  "onConstruct",
  "onInitialize",
];

const BITS = new Map(NAMES.map((name, i) => [name.toLowerCase(), 1 << i]));

/**
 * The bit of the handler `name` names, 0 for any other name. In every
 * version it begins with a lower-case `on`, and the rest counts in any
 * case: `onpress` is one from SWF 7 too, which finds no `onPress` by it,
 * and `OnPress` is none even up to SWF 6, which does.
 */
export function handlerBit(name: string): number {
  return name.charCodeAt(0) === 0x6f && name.charCodeAt(1) === 0x6e
    ? (BITS.get(name.toLowerCase()) ?? 0)
    : 0;
}

/** How many handlers were given while no movie was hearing of its own (hear): news to them all. */
let unheard = 0;

/** The movie that runs, told of the handlers given meanwhile. */
let hearing: HandlerNews | null = null;

/** Whether a movie's clips may have gained a handler since it last looked at them all, as at its start. */
export class HandlerNews {
  /** Whether one was given while it ran (hear). */
  given = true;
  private heard = 0;

  /** Whether any was, by whatever ran. */
  get any(): boolean {
    return this.given || this.heard !== unheard;
  }

  /** The movie has looked at its clips. */
  clear(): void {
    this.given = false;
    this.heard = unheard;
  }
}

/** Tell `news` alone of the handlers given from now on, or every movie for null: whom it told before. */
export function hear(news: HandlerNews | null): HandlerNews | null {
  const before = hearing;
  hearing = news;
  return before;
}

/** News no movie hears, there from the start, so that no handler is even looked for. */
export const NOBODY = new HandlerNews();

/** An object was given a handler, or a prototype that has one. */
export function given(): void {
  if (hearing !== null) {
    hearing.given = true;
  } else {
    unheard++;
  }
}

/** Whether the movie that runs already has news, which more would not change. */
export const known = (): boolean => hearing?.given === true;
