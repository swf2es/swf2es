// A right click's menu in an AVM1 movie, from what globals/ContextMenu.ts
// finds under it, with its scripts run between frames as callbacks are.
import type { avm1 } from "@swf2es/runtime";
import type { DisplayObject } from "../display/display.js";
import type { MenuItem } from "../input/context-menu.js";
import type { Avm1 } from "./avm1.js";
import { menuAt } from "./globals/ContextMenu.js";

/** What a script's menu shows: its items, and whether it keeps the quality's. */
export interface ShownMenu {
  items: MenuItem[];
  quality: boolean;
}

/**
 * The menu a right click on `d` shows, from it up through its parents
 * (globals/ContextMenu.ts): its onSelect run now, and each item's as it
 * is chosen, as a callback runs, what they queue after them; null where
 * none has a menu.
 */
export function menuFor(movie: Avm1, d: DisplayObject | null): ShownMenu | null {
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
  const call = (o: avm1.Avm1Object, name: string, args: avm1.Value[]) =>
    movie.callback(o, name, args);
  // A clip in another level with no menu has level 0's, as Flash Player 32 shows it alone.
  const menu = run(
    () =>
      menuAt(d, movie.version, call) ??
      (!movie.hosted && d !== movie.root ? menuAt(movie.root, movie.version, call) : null),
  );
  if (menu === null) {
    return null;
  }

  let chosen = false;
  return {
    quality: menu.quality,
    items: menu.items.map(({ caption, enabled, separatorBefore, item }) => ({
      caption,
      enabled,
      separatorBefore,
      select: () => {
        if (!enabled || chosen || movie.stopped || movie.destroyed) {
          return;
        }

        chosen = true;
        movie.printing.gesture(() =>
          run(() => movie.callback(item, "onSelect", [menu.owner, item])),
        );
      },
    })),
  };
}
