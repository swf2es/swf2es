// An error no script caught, as Flash tells it (measured in adl): an
// UncaughtErrorEvent whose `error` is the value thrown, dispatched as the
// LoaderInfo of the SWF whose code the player called, to the listeners of
// its uncaughtErrorEvents. For a loaded SWF it goes on, in the capture and
// bubbling phases, to its Loader's, then to those of the LoaderInfo of the
// SWF the Loader is on the display list of, and so on up to the main
// SWF's; a Loader that is on no list is where it ends. An ErrorEvent, or
// a NetStatusEvent of level "error", dispatched where no listener of its
// type hears it is told the same way, as the SWF's whose code dispatched
// it, with the event for `error`. What no listener prevents is the host's
// to report.

import { avm2 } from "@swf2es/runtime";
import type { As3 } from "../as3/types.js";
import { rootOf } from "../display/display.js";
import type { Library } from "../display/timeline.js";
import type { Scripting } from "../scripting.js";
import { dispatchAlong } from "./events.js";

type AsObject = avm2.AsObject;
type Value = avm2.Value;

export class UncaughtErrors {
  /** Each SWF's LoaderInfo, by what its timeline and code were bound to. */
  private readonly infos = new WeakMap<Library, AsObject>();
  private main: AsObject | null = null;
  /** Whether an UncaughtErrorEvent's listeners are running: what they throw is not told again. */
  private telling = false;
  private errorEvent: AsObject | null = null;
  private statusEvent: AsObject | null = null;
  /** The SWF that asked for what the player is delivering (asCaller). */
  private asked: Library | null = null;

  constructor(private readonly s: Scripting) {}

  /** `info` is the LoaderInfo of the SWF `library` came from; the main SWF's is the first. */
  owns(library: Library, info: AsObject): void {
    this.infos.set(library, info);
    this.main ??= info;
  }

  /**
   * Tell of `error`, which code the player called threw: `by` the function
   * called, or the SWF it is of, if known. One of the player's own, which
   * no script could catch either, is no event's: the host's alone. So is
   * what is not supported, which only a catch of the script's own makes
   * an AS3 error: a listener that prevents every error must not hide it.
   */
  report(error: unknown, by: Value | Library = null): void {
    if (error instanceof avm2.UnsupportedError) {
      this.s.tellHost(error);
      return;
    }

    let value: Value;
    try {
      value = this.s.rt.caught(error);
    } catch {
      this.s.tellHost(error);
      return;
    }

    let library = by as Library | null;
    if (!this.infos.has(by as Library)) {
      library = this.telling ? null : this.s.code.calledLibrary(by as Value, value);
    }

    if (this.tell(value, library)) {
      this.s.tellHost(value);
    }
  }

  /** Tell the host alone of `error`, one Flash traces and dispatches no event for. */
  hostAlone(error: unknown): void {
    let value = error;
    if (!(error instanceof avm2.UnsupportedError)) {
      try {
        value = this.s.rt.caught(error);
      } catch {
        // One of the player's own, told as it is.
      }
    }

    this.s.tellHost(value);
  }

  /** Whether `event` is one that must be heard: an ErrorEvent, or a NetStatusEvent that tells an error. */
  mustBeHeard(event: AsObject): boolean {
    const { rt } = this.s;
    try {
      this.errorEvent ??= rt.classNamed("flash.events::ErrorEvent");
      this.statusEvent ??= rt.classNamed("flash.events::NetStatusEvent");
      return (
        rt.isInstanceOf(event, this.errorEvent.$it) ||
        (rt.isInstanceOf(event, this.statusEvent.$it) && this.statusOf(event, "level") === "error")
      );
    } catch {
      // Without the player's classes, or where a Proxy as a status's info fails.
      return false;
    }
  }

  /**
   * The string that the info of `event`, a NetStatusEvent, has as `name`,
   * "" for none: a dynamic object's, its prototypes' too, as Flash reads it,
   * never what a class declares, whose getter may throw.
   */
  private statusOf(event: AsObject, name: string): string {
    const { rt } = this.s;
    const info: Value = rt.prop(event as As3<"flash.events::NetStatusEvent">, "info");
    const traits = info === null || info === undefined ? null : rt.traitsOf(info);
    const mn = rt.publicName(name);
    const value = traits?.dynamic && traits.find(mn) === 0 ? rt.getProperty(info, mn) : null;
    return typeof value === "string" ? value : "";
  }

  /**
   * `deliver`, which gives a SWF what it asked for now, as that SWF's: an
   * ErrorEvent it dispatches that no listener hears is told to the SWF
   * that asked, as Flash tells a URLLoader's.
   */
  asCaller<A extends unknown[]>(deliver: (...args: A) => void): (...args: A) => void {
    const library = this.s.code.runningLibrary();
    return (...args) => {
      const outer = this.asked;
      this.asked = library;
      try {
        deliver(...args);
      } finally {
        this.asked = outer;
      }
    };
  }

  /**
   * Tell of `event`, which must be heard and no listener heard, as the SWF's whose
   * code is running, or, dispatched by the player, the one that asked for
   * what is being delivered.
   */
  unheard(event: AsObject): void {
    if (this.tell(event, this.s.code.runningLibrary() ?? this.asked)) {
      // As Flash words it: "Error #2044: Unhandled ioError:. text=…".
      const rt = this.s.rt;
      const text = `Error #2044: Unhandled ${this.worded(event)}`;
      this.s.tellHost(rt.construct(rt.classNamed("Error"), text, 2044));
    }
  }

  private worded(event: AsObject): string {
    const { rt } = this.s;
    if (rt.isInstance(event, rt.classNamed("flash.events::NetStatusEvent"))) {
      const [level, code] = ["level", "code"].map((name) => this.statusOf(event, name));
      return `NetStatusEvent:. level=${level}, code=${code}`;
    }

    const text = this.textOf(rt.prop(event as As3<"flash.events::ErrorEvent">, "text"));
    if (rt.isInstance(event, rt.classNamed("flash.events::AsyncErrorEvent"))) {
      const error = rt.prop(event as As3<"flash.events::AsyncErrorEvent">, "error");
      return `AsyncErrorEvent:. text=${text} error=${this.textOf(error)}`;
    }

    return `${rt.toString(rt.prop(event as As3<"flash.events::ErrorEvent">, "type"))}:. text=${text}`;
  }

  /** `value` as a string, empty for one whose own toString throws: the script that dispatched the event did not call it. */
  private textOf(value: Value): string {
    try {
      return this.s.rt.toString(value);
    } catch {
      return "";
    }
  }

  /** Dispatch the event for `error` as `library`'s SWF's; whether the host is to report it. */
  private tell(error: Value, library: Library | null): boolean {
    // What a listener of the event throws is dropped, as in Flash, and its other listeners go on.
    if (this.telling) {
      return false;
    }

    const info = (library && this.infos.get(library)) ?? this.main;
    if (!info) {
      return true;
    }

    // The LoaderInfo, its Loader, the LoaderInfo of the SWF that Loader is shown in, and so on.
    const path: [AsObject, AsObject | undefined][] = [];
    for (let at: AsObject | null = info; at; ) {
      path.push([at, at.$uncaught]);
      const loader: AsObject | null = at.$loader;
      if (!loader) {
        break;
      }

      path.push([loader, loader.$uncaught]);
      at = rootOf(loader.$display)?.loaderInfo ?? null;
    }

    if (!path.some(([, listeners]) => listeners)) {
      return true;
    }

    this.telling = true;
    try {
      const event = this.s.rt.construct(
        this.s.rt.classNamed("flash.events::UncaughtErrorEvent"),
        "uncaughtError",
        true,
        true,
        error,
      );

      return dispatchAlong(this.s, event, path);
    } finally {
      this.telling = false;
    }
  }
}
