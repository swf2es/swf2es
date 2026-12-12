import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../../scripting.js";
import { coerceArgument } from "../../display/InteractiveObject.js";

export function graphicElementNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class GraphicElementNatives {
    declare $graphic: avm2.Value;
    declare $elementWidth: number;
    declare $elementHeight: number;

    get graphic(): avm2.Value {
      return this.$graphic ?? null;
    }

    set graphic(value: avm2.Value) {
      this.$graphic = coerceArgument(s, value, "flash.display::DisplayObject");
    }

    get elementWidth(): number {
      return this.$elementWidth ?? 15;
    }

    set elementWidth(value: number) {
      this.$elementWidth = value;
    }

    get elementHeight(): number {
      return this.$elementHeight ?? 15;
    }

    set elementHeight(value: number) {
      this.$elementHeight = value;
    }
  }

  avm2.registerNativeClass(natives, "flash.text.engine::GraphicElement", GraphicElementNatives);
  return natives;
}
