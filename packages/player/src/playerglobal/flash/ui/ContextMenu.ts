// flash.ui.ContextMenu: AS3 keeps the items; input/context-menu.ts snapshots them on opening,
// a link's two entries among them.
import { avm2 } from "@swf2es/runtime";

type Value = avm2.Value;

export function contextMenuNatives(): avm2.Natives {
  const natives: avm2.Natives = {};

  class ContextMenuNatives {
    declare $link: Value;

    get link(): Value {
      return this.$link ?? null;
    }

    set link(v: Value) {
      this.$link = v;
    }
  }

  avm2.registerNativeClass(natives, "flash.ui::ContextMenu", ContextMenuNatives);
  return natives;
}
