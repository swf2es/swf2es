// A right click's menu in an AVM1 movie, from what globals/ContextMenu.ts
// finds under it, with its scripts run between frames as callbacks are, and
// Flash's entries for a text field and a link (input/text-menu.ts).
import type { avm1 } from "@swf2es/runtime";
import type { DisplayObject } from "../display/display.js";
import type { MenuItem } from "../input/context-menu.js";
import type { Keyboard } from "../input/keyboard.js";
import { below, fieldEntries, linkEntries, takesEntries } from "../input/text-menu.js";
import type { CharFormat } from "../text/text.js";
import type { Avm1 } from "./avm1.js";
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

  const run = <T>(body: () => T): T => {
    movie.timers.begin();
    try {
      const result = body();
      movie.queue.run();
      return result;
    } finally {
      movie.timers.end();
    }
  };
  const gone = () => movie.stopped || movie.destroyed;
  const choose = (body: () => void) => {
    if (!gone()) {
      movie.printing.gesture(() => run(body));
    }
  };
  const { target: d, link } = spot;
  if (d !== null && link !== null) {
    const { url, target } = link;
    const open = () => choose(() => openLink(movie, d, url, target));
    return { items: linkEntries(url, movie.clipboard, false, open), quality: false };
  }

  const call = (o: avm1.Avm1Object, name: string, args: avm1.Value[]) =>
    movie.callback(o, name, args);
  // A clip in another level with no menu has level 0's, as Flash Player 32 shows it alone.
  const menu = run(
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

/**
 * The link `url` of `field` opened from the menu: an `asfunction:` calls
 * the function it names, found from the field's clip, with what follows the
 * comma (Flash Player 32); any other is getURL's, in a window of its own
 * where the link names none, as a page is not its SWF's to replace.
 */
function openLink(movie: Avm1, field: DisplayObject, url: string, target: string): void {
  const clip = field.parent ?? movie.root;
  if (clip === null) {
    return;
  }

  movie.inActivation(clip, (cx) => {
    const code = movie.rt.version(movie.version);
    if (!url.startsWith("asfunction:")) {
      code.getUrl(cx, url, target || "_blank");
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
