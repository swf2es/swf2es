// A right click's menu in an AVM1 movie, from what globals/ContextMenu.ts
// finds under it, with its scripts run between frames as callbacks are, and
// Flash's entries for a text field and a link (input/text-menu.ts).
import type { avm1 } from "@swf2es/runtime";
import type { DisplayObject } from "../display/display.js";
import { linkWindow } from "../hosts.js";
import type { MenuItem } from "../input/context-menu.js";
import type { Keyboard } from "../input/keyboard.js";
import { below, fieldEntries, linkEntries, takesEntries } from "../input/text-menu.js";
import type { CharFormat } from "../text/text.js";
import type { Avm1 } from "./avm1.js";
import { parentClip } from "./bindings.js";
import { menuAt } from "./globals/ContextMenu.js";

/** What a script's menu shows: its items, and whether it keeps the quality's. */
export interface ShownMenu {
  items: MenuItem[];
  quality: boolean;
}

/** What a right click is on (Avm1Pointer's menuSpot). */
export interface MenuSpot {
  /** The button, the text field or the clip whose drawing is there; null for none. */
  target: DisplayObject | null;
  /** The format of the link there, where that is a text field. */
  link: CharFormat | null;
}

/**
 * The menu a right click on `spot` shows, from it up through its parents
 * (globals/ContextMenu.ts): its onSelect run now, and each item's as it
 * is chosen, as a callback runs, what they queue after them; null where
 * none has a menu. A selectable field, which the press has focused, has Cut
 * to Select All below the items, typing by `keyboard`, and a link its two
 * entries alone, no onSelect called (Flash Player 32).
 */
export function menuFor(movie: Avm1, spot: MenuSpot, keyboard: Keyboard): ShownMenu | null {
  if (movie.halted || !movie.loaded) {
    return null;
  }

  const gone = () => movie.stopped || movie.destroyed;
  const choose = (body: () => void) => {
    if (!gone()) {
      movie.printing.gesture(() => run(movie, body));
    }
  };
  const { target: d, link } = spot;
  if (d !== null && link !== null) {
    const open = () => followLink(movie, d, link);
    return { items: linkEntries(link.url, movie.clipboard, false, open), quality: false };
  }

  const call = (o: avm1.Avm1Object, name: string, args: avm1.Value[]) =>
    movie.callback(o, name, args);
  // A clip in another level with no menu has level 0's, as Flash Player 32 shows it alone.
  const menu = run(
    movie,
    () =>
      menuAt(d, movie.version, call) ??
      (!movie.hosted && d !== movie.root ? menuAt(movie.root, movie.version, call) : null),
  );
  const field = takesEntries(d, movie.focused);
  if (menu === null && field === null) {
    return null;
  }

  let chosen = false;
  const items = (menu?.items ?? []).map(({ caption, enabled, separatorBefore, item }) => ({
    caption,
    enabled,
    separatorBefore,
    select: () => {
      if (!enabled || chosen || gone()) {
        return;
      }

      chosen = true;
      choose(() => movie.callback(item, "onSelect", [menu?.owner, item]));
    },
  }));
  if (field === null) {
    return { items, quality: menu?.quality ?? true };
  }

  const entries = fieldEntries(field, {
    keyboard,
    clipboard: movie.clipboard,
    air: false,
    focused: () => (gone() ? null : movie.focused),
    run: choose,
  });
  return { items: below(items, entries), quality: false };
}

/** `body` between frames, as a callback runs, and then what it queued. */
function run<T>(movie: Avm1, body: () => T): T {
  movie.timers.begin();
  try {
    const result = body();
    movie.queue.run();
    return result;
  } finally {
    movie.timers.end();
  }
}

/** The link of `field` the user has clicked, or opened from the menu, unless the movie is gone. */
export function followLink(movie: Avm1, field: DisplayObject, link: CharFormat): void {
  if (!movie.stopped && !movie.destroyed) {
    const { url, target } = link;
    movie.printing.gesture(() => run(movie, () => openLink(movie, field, url, target)));
  }
}

/**
 * The link `url` of `field`: an `asfunction:`, in any case, calls the
 * function it names, found from the clip the field is in, past a button,
 * with what follows the comma (Flash Player 32); any other is getURL's, a
 * page in linkWindow's window.
 */
function openLink(movie: Avm1, field: DisplayObject, url: string, target: string): void {
  const clip = parentClip(field) ?? movie.root;
  if (clip === null) {
    return;
  }

  movie.inActivation(clip, (cx) => {
    const code = movie.rt.version(movie.version);
    if (!/^asfunction:/i.test(url)) {
      code.getUrl(cx, url, target, linkWindow(target));
      return;
    }

    const call = url.slice("asfunction:".length);
    const comma = call.indexOf(",");
    const args = comma < 0 ? [] : [call.slice(comma + 1)];
    cx.st.push(...args, args.length, comma < 0 ? call : call.slice(0, comma));
    code.callFunction(cx);
    cx.st.pop();
  });
}
