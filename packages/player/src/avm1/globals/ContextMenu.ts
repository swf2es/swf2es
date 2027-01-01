// ContextMenu and ContextMenuItem, AS2's menu of a clip, a button or the
// root, as adl and Flash Player 32 have them. Flash wrote them in
// ActionScript, so they make an Array and each other by the global of the
// name and set what they keep by name, in the order the corpus's
// `context_menu` tells. A menu has onSelect, builtInItems, which a copy
// shares, and customItems, which a copy copies one by one with each item's
// copy; an item has caption, onSelect, separatorBefore, enabled and
// visible, kept as given. Their methods are SWF 7's. A right click reads
// the menu of what is under it (menuAt).
import { avm1 } from "@swf2es/runtime";
import type { DisplayObject } from "../../display/display.js";

const FIXED = avm1.DONT_ENUM | avm1.DONT_DELETE | avm1.VERSION_7;

/** The built-in items, in the order Flash lists them. */
const BUILT_IN = ["save", "zoom", "quality", "play", "loop", "rewind", "forward_back", "print"];

/** The two classes. */
export interface ContextMenus {
  ContextMenu: avm1.Avm1Function;
  ContextMenuItem: avm1.Avm1Function;
}

/** `ContextMenu` and `ContextMenuItem`. */
export function contextMenuClasses(realm: avm1.Realm): ContextMenus {
  const { get, set } = avm1;
  /** `new name()`, by the global of the name as it is now. */
  const make = (name: string, v: number): avm1.Value => {
    const constr = get(realm.global, name, v);
    return constr instanceof avm1.Avm1Function ? realm.construct(constr, [], v) : undefined;
  };
  const builtInItems = (shown: boolean, v: number) => {
    const items = realm.newObject(v);
    for (let i = BUILT_IN.length - 1; i >= 0; i--) {
      items.define(BUILT_IN[i], shown, 0);
    }

    return items;
  };

  const itemProto = new avm1.Avm1Object(realm.objectProto);
  const ContextMenuItem = realm.classOf(itemProto, (self, args, v) => {
    const [caption, onSelect, separatorBefore, enabled, visible] = args;
    // In Flash's order: for..in lists the last first.
    set(self, "caption", caption, v);
    set(self, "onSelect", onSelect, v);
    set(self, "separatorBefore", separatorBefore ?? false, v);
    set(self, "enabled", enabled ?? true, v);
    set(self, "visible", visible ?? true, v);
    return self;
  });
  itemProto.define(
    "copy",
    realm.method((self, _, v) => {
      const copy = make("ContextMenuItem", v);
      if (copy instanceof avm1.Avm1Object) {
        for (const name of ["caption", "onSelect", "separatorBefore", "enabled", "visible"]) {
          set(copy, name, get(self, name, v), v);
        }
      }

      return copy;
    }),
    FIXED,
  );

  const menuProto = new avm1.Avm1Object(realm.objectProto);
  const ContextMenu = realm.classOf(menuProto, (self, args, v) => {
    set(self, "onSelect", args[0], v);
    set(self, "builtInItems", builtInItems(true, v), v);
    set(self, "customItems", make("Array", v), v);
    return self;
  });
  menuProto.define(
    "copy",
    realm.method((self, _, v) => {
      const copy = make("ContextMenu", v);
      if (!(copy instanceof avm1.Avm1Object)) {
        return copy;
      }

      set(copy, "onSelect", get(self, "onSelect", v), v);
      set(copy, "builtInItems", get(self, "builtInItems", v), v);
      set(copy, "customItems", make("Array", v), v);
      // Both read anew for each item, as `this.customItems` and the copy's in a loop.
      const member = (o: avm1.Value, name: string) =>
        o instanceof avm1.Avm1Object ? get(o, name, v) : undefined;
      const call = (o: avm1.Value, name: string, args: avm1.Value[]) =>
        o instanceof avm1.Avm1Object ? avm1.callMember(o, name, args, v) : undefined;
      for (let i = 0; avm1.lessThan(i, member(get(self, "customItems", v), "length"), v); i++) {
        const item = member(get(self, "customItems", v), String(i));
        const items = get(copy, "customItems", v);
        const copied = call(item, "copy", []);
        call(items, "push", [copied]);
      }

      return copy;
    }),
    FIXED,
  );
  menuProto.define(
    "hideBuiltInItems",
    realm.method((self, _, v) => {
      // An object of its own: a copy that shared the items keeps them.
      set(self, "builtInItems", builtInItems(false, v), v);
      return undefined;
    }),
    FIXED,
  );
  return { ContextMenu, ContextMenuItem };
}

/** A custom item of a menu a right click shows, and what choosing it calls. */
export interface Avm1MenuItem {
  caption: string;
  enabled: boolean;
  separatorBefore: boolean;
  /** The item, whose onSelect a choice calls. */
  item: avm1.Avm1Object;
}

/** What a right click on an object shows: the menu of the nearest of it and its parents that has one. */
export interface Avm1Menu {
  /** The object whose `menu` it is, its onSelect's first argument. */
  owner: avm1.Avm1Object;
  items: Avm1MenuItem[];
  /** Whether its builtInItems keep the quality's. */
  quality: boolean;
}

/**
 * The entries Flash keeps for itself, which a custom caption may not
 * begin, case aside, "" among those that do; and the names a caption may
 * not hold anywhere. Flash Player 32's debug projector dropped each such
 * caption from a menu and showed "High", "Medium", "Low", "Global" and
 * "Hi"; a release player may keep "Show Redraw Regions" and "Debugger" for
 * itself or not, which no probe measured.
 */
const RESERVED = [
  "zoom in",
  "zoom out",
  "100%",
  "show all",
  "quality",
  "play",
  "loop",
  "rewind",
  "forward",
  "back",
  "print...",
  "settings...",
  "about adobe flash player",
  "show redraw regions",
  "debugger",
  "save",
  "undo",
  "cut",
  "copy link",
  "paste",
  "delete",
  "select all",
  "open",
  "movie not loaded",
];
const NAMES = ["adobe", "macromedia", "flash player", "settings"];

/** Whether a menu may show `caption`, as Flash Player 32 kept its own entries. */
function allowed(caption: string): boolean {
  const lower = caption.toLowerCase();
  return (
    !RESERVED.some((entry) => entry.startsWith(lower)) &&
    !NAMES.some((name) => lower.includes(name))
  );
}

/**
 * The menu a right click on `d` shows, from `d` up through its parents to
 * the first whose AVM1 object's `menu` is an object, a ContextMenu or not:
 * its onSelect called first with that object and the menu, as Flash
 * Player 32 calls it as the menu opens, through `call`; then its custom
 * items as the projector showed them: each object whose onSelect is a
 * function, a ContextMenuItem or not, but one whose caption Flash allows
 * and is no earlier one's, the first 15 of those, the
 * hidden among them, and of those the visible. An object that holds a `menu`
 * which is none, null or a number, ends the search, and no custom item shows
 * (Flash Player 32). Null where none has a menu.
 */
export function menuAt(
  d: DisplayObject | null,
  version: number,
  call: (o: avm1.Avm1Object, name: string, args: avm1.Value[]) => void,
): Avm1Menu | null {
  for (let o = d; o !== null; o = o.parent) {
    const owner = o.avm1;
    if (owner === null) {
      continue;
    }

    const menu = avm1.get(owner, "menu", version);
    const result: Avm1Menu = { owner, items: [], quality: true };
    if (!(menu instanceof avm1.Avm1Object)) {
      if (owner.own("menu", version) !== undefined) {
        return result;
      }

      continue;
    }

    call(menu, "onSelect", [owner, menu]);
    const builtIn = avm1.get(menu, "builtInItems", version);
    if (builtIn instanceof avm1.Avm1Object) {
      result.quality = avm1.toBoolean(avm1.get(builtIn, "quality", version), version);
    }

    const custom = avm1.get(menu, "customItems", version);
    if (!(custom instanceof avm1.Avm1Object)) {
      return result;
    }

    const captions = new Set<string>();
    const length = avm1.toNumber(avm1.get(custom, "length", version), version);
    for (let i = 0; i < length && captions.size < 15; i++) {
      const item = avm1.get(custom, String(i), version);
      if (
        !(item instanceof avm1.Avm1Object) ||
        !(avm1.get(item, "onSelect", version) instanceof avm1.Avm1Function)
      ) {
        continue;
      }

      const caption = avm1.stringOf(avm1.get(item, "caption", version), version);
      if (captions.has(caption) || !allowed(caption)) {
        continue;
      }

      captions.add(caption);
      const flag = (name: string) => avm1.toBoolean(avm1.get(item, name, version), version);
      if (flag("visible")) {
        result.items.push({
          caption,
          enabled: flag("enabled"),
          separatorBefore: flag("separatorBefore"),
          item,
        });
      }
    }

    return result;
  }

  return null;
}
