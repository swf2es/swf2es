// A menu is a snapshot made after menuSelect, not something polled by the renderer.
import type { avm2 } from "@swf2es/runtime";
import type { As3 } from "../as3/types.js";
import { type Container, type DisplayObject, TextObject } from "../display/display.js";
import { dispatchAlong, dispatchEvent, dispatchTo } from "../scripting/events.js";
import { openLink } from "../scripting/requests.js";
import type { Scripting } from "../scripting.js";
import { linkFormatAt, pointerTarget } from "./hit-test.js";
import type { Keyboard } from "./keyboard.js";
import type { PointerState } from "./pointer.js";
import {
  below,
  fieldEntries,
  linkEntries,
  readForPaste,
  takesEntries,
  textEntries,
} from "./text-menu.js";

export interface MenuItem {
  caption: string;
  enabled: boolean;
  separatorBefore?: boolean;
  checked?: boolean;
  select(): void;
}

export interface ContextMenu {
  items: MenuItem[];
  quality: boolean;
}

/**
 * The menu a right click at `p` shows: that of the nearest of what is under
 * the pointer and its parents with a ContextMenu, and the entries Flash has
 * for text and links in place of its ordinary ones, `quality` among those:
 *
 * - over a selectable field, which the press has focused, Cut to Select All
 *   below the custom items, whatever its menu sets for them;
 * - over a link, a field's or a menu's `link`, that link's two entries alone,
 *   with no menuSelect;
 * - elsewhere with a `clipboardMenu`, Cut to Select All again, each sending
 *   its event.
 *
 * AIR's menus differ: a field's own menu is its whole menu, one with none has
 * the text entries without its parents' items, and a link's stand beside the
 * rest.
 */
export function customContextMenu(
  s: Scripting,
  stage: Container,
  p: PointerState,
  keyboard: Keyboard | null,
): ContextMenu {
  const result: ContextMenu = { items: [], quality: s.showDefaultContextMenu };
  s.mouseStageX = p.x;
  s.mouseStageY = p.y;
  const rt = s.rt;
  const picked = pointerTarget(
    stage,
    p.x,
    p.y,
    s.stageViewportWidth || s.stageWidth,
    s.stageViewportHeight || s.stageHeight,
    undefined,
    s.stageViewportX,
    s.stageViewportY,
    s.quality,
  );
  // Over a loaded AVM1 movie, the movie's menu where one of its clips has one, as Flash Player 32 shows it.
  const hosted = s.avm1Input?.menu(p, picked) ?? null;
  if (hosted !== null) {
    return { items: hosted.items, quality: result.quality && hosted.quality };
  }

  const target = picked === stage ? s.root : picked;
  const field = takesEntries(target, s.focus);
  const fieldItems = () =>
    field && keyboard
      ? fieldEntries(field, {
          keyboard,
          clipboard: s.clipboard,
          air: s.air,
          focused: () => (s.destroyed || s.halted ? null : s.focus),
          run: (body) => chosen(s, body),
        })
      : [];
  const link = target instanceof TextObject ? linkFormatAt(target, stage, p.x, p.y) : null;
  const linkItems = link
    ? linkEntries(link.url, s.clipboard, s.air, () =>
        chosen(s, () => openLink(s, link.url, link.target || null)),
      )
    : [];
  if (link && !s.air) {
    return { items: linkItems, quality: false };
  }

  const found = menuOver(s, target);
  if (s.air && field && found?.owner !== field) {
    return { items: below(linkItems, fieldItems()), quality: false };
  }

  if (!found) {
    return { items: fieldItems(), quality: result.quality && !field };
  }

  const { menu, owner } = found;
  const request = rt.prop(menu, "link");
  const address = request && rt.prop(request, "url");
  const requestItems = address
    ? linkEntries(address, s.clipboard, s.air, () => chosen(s, () => openLink(s, request, null)))
    : [];
  if (requestItems.length > 0 && !field && !s.air) {
    return { items: requestItems, quality: false };
  }

  const mouse = target?.object ?? null;
  const event = (type: string) =>
    rt.construct(
      rt.classNamed("flash.events::ContextMenuEvent"),
      type,
      false,
      false,
      mouse,
      owner.object,
    );
  dispatchTo(s, menu, event("menuSelect"));
  const builtIn = rt.prop(menu, "builtInItems");
  result.quality &&= !!builtIn && rt.toBoolean(rt.prop(builtIn, "quality"));
  result.items = customItems(s, menu, event);
  const clipboardMenu = rt.toBoolean(rt.prop(menu, "clipboardMenu"));
  if (field) {
    // AIR shows a field's own menu as it is, with the text's entries where it asks for them.
    const own = !s.air || clipboardMenu ? fieldItems() : [];
    return { items: below(result.items, own), quality: false };
  }

  result.items = below(result.items, requestItems);
  if (clipboardMenu) {
    const entries = clipboardEntries(s, menu, s.air ? owner : (target ?? owner));
    return { items: below(result.items, entries), quality: false };
  }

  return result;
}

/** The ContextMenu of the nearest of `target` and its parents that has one, and whose it is. */
function menuOver(
  s: Scripting,
  target: DisplayObject | null,
): { menu: As3<"flash.ui::ContextMenu">; owner: DisplayObject } | null {
  const rt = s.rt;
  for (let owner = target; owner; owner = owner.parent) {
    const value = owner.object?.$contextMenu;
    if (value && rt.isInstance(value, rt.classNamed("flash.ui::ContextMenu"))) {
      return { menu: value as As3<"flash.ui::ContextMenu">, owner };
    }
  }

  return null;
}

/** `menu`'s custom items as Flash shows them, whose choice sends what `event` makes. */
function customItems(
  s: Scripting,
  menu: As3<"flash.ui::ContextMenu">,
  event: (type: string) => avm2.AsObject,
): MenuItem[] {
  const rt = s.rt;
  // An element of the custom items, by index, which no class declares.
  const at = (o: avm2.Value, i: number) => rt.getProperty(o, rt.publicName(String(i)));
  const items: MenuItem[] = [];
  const custom = rt.prop(menu, "customItems");
  if (!custom) {
    return items;
  }

  const length = rt.toUint(rt.prop(custom, "length"));
  const cls = rt.classNamed("flash.ui::ContextMenuItem");
  const captions = new Set<string>();
  let selected = false;
  for (let i = 0; i < length && items.length < 15; i++) {
    const element = at(custom, i);
    if (!rt.isInstance(element, cls)) {
      continue;
    }

    const item = element as As3<"flash.ui::ContextMenuItem">;
    if (!rt.toBoolean(rt.prop(item, "visible"))) {
      continue;
    }

    const caption = rt.toString(rt.prop(item, "caption"));
    if (!caption || captions.has(caption)) {
      continue;
    }

    captions.add(caption);
    const enabled = rt.toBoolean(rt.prop(item, "enabled"));
    items.push({
      caption,
      enabled,
      separatorBefore: rt.toBoolean(rt.prop(item, "separatorBefore")),
      select: () => {
        if (!enabled || selected || s.destroyed) {
          return;
        }

        selected = true;
        s.clipboard.gesture(() => dispatchTo(s, item, event("menuItemSelect")));
        s.updates++;
      },
    });
  }

  return items;
}

/**
 * The entries a `clipboardMenu` adds, enabled by its clipboardItems alone:
 * each sends Event.CUT, COPY, PASTE, CLEAR or SELECT_ALL to `target`,
 * whatever has the focus, in which a script may write the clipboard, and
 * read it in a paste. Flash Player 32's bubble from what was under the
 * pointer; AIR's go to the menu's owner alone.
 */
function clipboardEntries(
  s: Scripting,
  menu: As3<"flash.ui::ContextMenu">,
  target: DisplayObject,
): MenuItem[] {
  const rt = s.rt;
  const flags = rt.prop(menu, "clipboardItems");
  const flag = (name: "cut" | "copy" | "paste" | "clear" | "selectAll") =>
    !!flags && rt.toBoolean(rt.prop(flags, name));
  const send = (type: string) => {
    if (target.object) {
      const event = rt.construct(rt.classNamed("flash.events::Event"), type, !s.air, true);
      dispatchEvent(s, target.object, event);
    }
  };
  const enabled = {
    cut: flag("cut"),
    copy: flag("copy"),
    paste: flag("paste") && s.clipboard.read !== undefined,
    clear: flag("clear"),
    selectAll: flag("selectAll"),
  };

  return textEntries(s.air, enabled, (entry) => {
    if (entry === "paste") {
      readForPaste(s.clipboard, (data) =>
        chosen(s, () => s.clipboard.paste(data, () => send("paste"))),
      );
    } else {
      chosen(s, () => s.clipboard.gesture(() => send(entry)));
    }
  });
}

/** What a choice of Flash's own entries does, unless the player is gone: nothing it throws reaches the page. */
function chosen(s: Scripting, body: () => void): void {
  if (s.destroyed || s.halted) {
    return;
  }

  try {
    body();
  } catch (error) {
    s.reportUncaught(error);
  }

  s.updates++;
}

/**
 * NativeMenu.display's menu of `shown`, the items of `menu` it shows: a
 * separator item draws a line before the next, and a submenu's item is
 * there but cannot be opened yet. A choice is AIR's: a ContextMenuItem's
 * menuItemSelect, any other item's select, from the item up through `menu`
 * and the menus above it.
 */
export function nativeMenuItems(s: Scripting, menu: avm2.AsObject, shown: avm2.Value): MenuItem[] {
  const rt = s.rt;
  const at = (o: avm2.Value, i: number) => rt.getProperty(o, rt.publicName(String(i)));
  const length = rt.toUint(rt.prop(shown as As3<"Array">, "length"));
  const contextItem = rt.classNamed("flash.ui::ContextMenuItem");
  const items: MenuItem[] = [];
  let separator = false;
  let selected = false;
  for (let i = 0; i < length; i++) {
    const item = at(shown, i) as As3<"flash.display::NativeMenuItem">;
    if (rt.prop(item, "isSeparator")) {
      separator = items.length > 0;
      continue;
    }

    const isContext = rt.isInstance(item, contextItem);
    const submenu = rt.prop(item, "submenu");
    const enabled = !submenu && rt.prop(item, "enabled");
    const before =
      isContext && rt.prop(item as As3<"flash.ui::ContextMenuItem">, "separatorBefore");
    items.push({
      caption: `${rt.prop(item, "label") ?? ""}${submenu ? " \u25b8" : ""}`,
      enabled,
      separatorBefore: separator || before,
      checked: rt.prop(item, "checked") || undefined,
      select: () => {
        if (!enabled || selected || s.destroyed) {
          return;
        }

        selected = true;
        s.clipboard.gesture(() => {
          if (isContext) {
            const event = rt.construct(
              rt.classNamed("flash.events::ContextMenuEvent"),
              "menuItemSelect",
              false,
              false,
              null,
              null,
            );
            dispatchTo(s, item, event);
            return;
          }

          // Up through the menus, each once: a submenu set later may have closed a loop.
          const path: (readonly [avm2.AsObject, avm2.AsObject])[] = [[item, item]];
          const seen = new Set<avm2.AsObject>();
          for (
            let m: avm2.AsObject | null = menu;
            m && !seen.has(m);
            m = rt.prop(m as As3<"flash.display::NativeMenu">, "parent")
          ) {
            seen.add(m);
            path.push([m, m]);
          }

          const event = rt.construct(rt.classNamed("flash.events::Event"), "select", true, false);
          dispatchAlong(s, event, path);
        });
        s.updates++;
      },
    });
    separator = false;
  }

  return items;
}
