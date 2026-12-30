// The loading screen of one element (loading-screen.ts): whether it shows,
// by the element's attribute and the page's configuration, and the colour of
// the stage to come under it.
import { offered, parseColor } from "./attributes.js";
import { configuration } from "./config.js";
import { attribute } from "./dom.js";
import { LoadingOverlay } from "./loading-screen.js";

export class LoadingControl {
  readonly #element: HTMLElement;
  /** The player's box in the element, over which the screen shows. */
  readonly #box: HTMLElement;
  /** Made the first time a SWF loads with one. */
  #screen: LoadingOverlay | null = null;
  /** The background colour of the SWF loading, once it is read; null before. */
  #background: number | null = null;

  constructor(element: HTMLElement, box: HTMLElement) {
    this.#element = element;
    this.#box = box;
  }

  /** A load starts: its screen shows, where there is to be one. */
  begin(): void {
    this.#background = null;
    if (this.#offered()) {
      this.#show(true);
    } else {
      this.end();
    }
  }

  /** The SWF loading is read, its stage of `background`, null where it names no colour. */
  read(background: number | null): void {
    this.#background = background;
    this.color();
  }

  progress(loaded: number, total: number): void {
    this.#screen?.progress(loaded, total);
  }

  /** The load is over, playing or not. */
  end(): void {
    this.#screen?.hide();
  }

  /**
   * The `loadingscreen` attribute changed, while a SWF was `loading` or not.
   * Taken away mid-load, the screen hides; given back, the same one shows
   * again with the bytes so far, a page's factory not called a second time
   * for the load.
   */
  offer(loading: boolean): void {
    if (!this.#offered()) {
      this.#screen?.conceal();
    } else if (loading && !this.#screen?.shown) {
      this.#show(false);
    }
  }

  /** The loading screen on what the stage will show: nothing, `bgcolor`, the SWF's colour, or the browser's. */
  color(): void {
    const transparent =
      (attribute(this.#element, "wmode") ?? "").trim().toLowerCase() === "transparent";
    this.#screen?.stage(
      transparent
        ? "transparent"
        : (parseColor(attribute(this.#element, "bgcolor")) ?? this.#background),
    );
  }

  #offered(): boolean {
    return offered(attribute(this.#element, "loadingscreen"), configuration().loadingScreen);
  }

  /** The screen shown for the load, `fresh` for one starting. */
  #show(fresh: boolean): void {
    const configured = configuration().loadingScreen;
    this.#screen ??= new LoadingOverlay(this.#box.parentNode as ShadowRoot);
    this.color();
    this.#screen.show(typeof configured === "function" ? configured : null, fresh);
  }
}
