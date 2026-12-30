// Whether the performance meter shows over an element's player and in which
// corner: as a script of the page has it, or as the viewer chose in the
// context menu, a choice kept for every element of the origin. It also has
// the player told whom its frames concern, the meter, the page's frame
// listener or both.
import type { MenuItem } from "@swf2es/player";
import { configuration } from "./config.js";
import { attribute, dispatch } from "./dom.js";
import { isMeterCorner, METER_CORNERS, type MeterCorner, PerformanceMeter } from "./meter.js";
import type { FrameListener, Playback } from "./playback.js";

/** Where the viewer's choice is kept for every element of the origin, "1" for on. */
const STORED = "swf2es.performanceMeter";
/** Where the viewer's choice of corner is kept, likewise. */
const STORED_CORNER = "swf2es.performanceMeterCorner";

/** The corner after `corner`, the first after the last. */
function nextCorner(corner: MeterCorner): MeterCorner {
  return METER_CORNERS[(METER_CORNERS.indexOf(corner) + 1) % METER_CORNERS.length];
}

/** The viewer's corner as last kept: top-left where none is, or storage is refused. */
function storedCorner(): MeterCorner {
  try {
    const corner = localStorage.getItem(STORED_CORNER);
    return isMeterCorner(corner) ? corner : "top-left";
  } catch {
    return "top-left";
  }
}

function storeCorner(corner: MeterCorner): void {
  try {
    if (corner === "top-left") {
      localStorage.removeItem(STORED_CORNER);
    } else {
      localStorage.setItem(STORED_CORNER, corner);
    }
  } catch {
    // Kept for this page alone.
  }
}

/** The viewer's choice as last kept: off where none is, or storage is refused. */
function storedMeter(): boolean {
  try {
    return localStorage.getItem(STORED) === "1";
  } catch {
    return false;
  }
}

function storeMeter(on: boolean): void {
  try {
    if (on) {
      localStorage.setItem(STORED, "1");
    } else {
      localStorage.removeItem(STORED);
    }
  } catch {
    // Kept for this page alone.
  }
}

/** One element's, which shows it over the player and gives it corners. */
export class MeterControl {
  readonly #element: HTMLElement;
  /** The player's box in the element, beside which the meter shows. */
  readonly #box: HTMLElement;
  /** What plays now, if anything does. */
  readonly #playback: () => Playback | null | undefined;
  readonly #memory: () => { codegen: number; native: number };
  /** The performance meter, made the first time it shows. */
  #meter: PerformanceMeter | null = null;
  #shown = false;
  /** Whether the meter shows by the viewer's choice, the menu's or the one kept, not a script's. */
  #chosen = false;
  /** The element's corner the meter sits in. */
  #corner: MeterCorner = "top-left";
  /** Whether a script put the meter in its corner, which the viewer's kept corner then leaves. */
  #cornerSet = false;
  #pageListener: FrameListener | null = null;
  /** The page's frame listener and the meter's together, made once both listen. */
  #both: FrameListener | null = null;

  constructor(
    element: HTMLElement,
    box: HTMLElement,
    playback: () => Playback | null | undefined,
    memory: () => { codegen: number; native: number },
  ) {
    this.#element = element;
    this.#box = box;
    this.#playback = playback;
    this.#memory = memory;
  }

  get shown(): boolean {
    return this.#shown;
  }

  /** A script of the page shows or hides it. */
  set shown(on: boolean) {
    this.#chosen = false;
    this.#turn(on);
  }

  get corner(): MeterCorner {
    return this.#corner;
  }

  /** A script of the page moves it; to what is no corner, not. */
  set corner(corner: MeterCorner) {
    if (isMeterCorner(corner)) {
      this.#cornerSet = true;
      this.#place(corner);
    }
  }

  get listener(): FrameListener | null {
    return this.#pageListener;
  }

  set listener(listener: FrameListener | null) {
    this.#pageListener = listener;
    this.#listen();
  }

  /** A player begins: its frames go to whom they concern, and the viewer's choice shows. */
  begin(playback: Playback): void {
    playback.onFrame = this.#frameHook();
    playback.onContext = () => this.#meter?.context(playback.gl);
    if (this.#shown) {
      this.#meter?.attach(playback.gl, true);
    }

    this.applyChoice();
  }

  /** The player is over: the meter, if shown, waits for the next. */
  end(): void {
    this.#meter?.attach(null, false);
  }

  /**
   * The viewer's kept choice applied where the menu offers the meter, as a
   * SWF starts and as the offer changes: read then, not as the element is
   * connected, so that a page's configure() after its markup holds. Not
   * offered, a meter the viewer's choice showed goes; a script's stays.
   */
  applyChoice(): void {
    const shown = this.#shown;
    const corner = this.#corner;
    if (!this.#cornerSet) {
      this.#place(this.#offered() ? storedCorner() : "top-left", false);
    }

    if (this.#offered()) {
      if (!this.#shown && storedMeter()) {
        this.#chosen = true;
        this.#turn(true, false);
      }
    } else if (this.#chosen && this.#shown) {
      this.#chosen = false;
      this.#turn(false, false);
    }

    // Told once, and only of what shows differently: not of a hidden meter's corner.
    if (this.#shown !== shown || (this.#shown && this.#corner !== corner)) {
      this.#changed();
    }
  }

  /**
   * The context menu's items for the meter, where it offers them: one to
   * show or hide it and, while it shows, one to move it to the next corner.
   * Flash's menus had no submenus, nor has this one. Each is the viewer's own
   * choice, kept for the next time.
   */
  menu(): MenuItem[] {
    if (!this.#offered()) {
      return [];
    }

    const items: MenuItem[] = [
      {
        caption: this.#shown ? "Hide stats" : "Show stats",
        enabled: true,
        select: () => {
          const on = !this.#shown;
          storeMeter(on);
          this.#chosen = on;
          this.#turn(on);
        },
      },
    ];
    if (this.#shown) {
      items.push({
        caption: "Move stats",
        enabled: true,
        select: () => {
          const corner = nextCorner(this.#corner);
          storeCorner(corner);
          this.#cornerSet = false;
          this.#place(corner);
        },
      });
    }

    return items;
  }

  /** Whether the context menu offers the meter, by the element's attribute or the page's configuration. */
  #offered(): boolean {
    const own = attribute(this.#element, "performancemeter")?.trim().toLowerCase();
    return own === "true" || (own !== "false" && configuration().performanceMeter !== false);
  }

  /** The meter shown or hidden, the page told where `tell`. */
  #turn(on: boolean, tell = true): void {
    const parent = this.#box.parentNode;
    if (on === this.#shown || !parent) {
      return;
    }

    this.#shown = on;
    if (on) {
      this.#meter ??= new PerformanceMeter(parent, this.#memory);
      this.#meter.place(this.#corner);
      const playback = this.#playback();
      this.#meter.attach(playback?.gl ?? null, !!playback);
    }

    this.#meter?.show(on);
    this.#listen();
    if (tell) {
      this.#changed();
    }
  }

  /** The meter moved to `corner`, the page told where `tell` and it moved. */
  #place(corner: MeterCorner, tell = true): void {
    if (corner === this.#corner) {
      return;
    }

    this.#corner = corner;
    this.#meter?.place(corner);
    if (tell) {
      this.#changed();
    }
  }

  #changed(): void {
    dispatch(
      this.#element,
      new CustomEvent("performancemeterchange", {
        detail: { shown: this.#shown, corner: this.#corner },
      }),
    );
  }

  /** The playback told of each frame by whichever listen, the page's listener and the meter's. */
  #listen(): void {
    const playback = this.#playback();
    if (playback) {
      playback.onFrame = this.#frameHook();
    }
  }

  #frameHook(): FrameListener | null {
    const meter = this.#shown ? this.#meter : null;
    if (!meter) {
      return this.#pageListener;
    }

    if (!this.#pageListener) {
      return meter.heard;
    }

    this.#both ??= (stats) => {
      this.#meter?.heard(stats);
      this.#pageListener?.(stats);
    };
    return this.#both;
  }
}
