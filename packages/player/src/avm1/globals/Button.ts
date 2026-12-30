// Button's AS2 face as far as the frame needs it, a button's prototype, as
// Ruffle's (https://github.com/ruffle-rs/ruffle) core/src/avm1/globals/
// button.rs has it: MIT OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC
// and Ruffle contributors. Its events are the pointer's (docs/avm1.md,
// "Clip events and buttons").
import { avm1 } from "@swf2es/runtime";
import { ButtonObject } from "../../display/display.js";
import type { Builtins } from "../builtins.js";
import { scriptDepth } from "../depths.js";
import { fillPrototype } from "../prototypes.js";
import { filtersProperty } from "./filters.js";
import {
  blendModeProperty,
  cacheAsBitmapProperty,
  scale9GridProperty,
  tabIndexProperty,
} from "./prototype-properties.js";
import type { SwfHost } from "./touch.js";

/**
 * Button: its constructor and its prototype, as `_global.Button`, and what a
 * button's prototype gets as the button is placed or made.
 */
export function buttonClass(
  set: Builtins,
  host: SwfHost,
): {
  constr: avm1.Avm1Function;
  proto: avm1.Avm1Object;
  fill: (proto: avm1.Avm1Object) => void;
} {
  const { realm } = set;
  const proto = new avm1.Avm1Object(realm.objectProto);
  const buttonOf = (self: avm1.Avm1Object) => {
    const d = self.display?.live()?.display?.target;
    return d instanceof ButtonObject ? d : null;
  };
  const fill = (o: avm1.Avm1Object) => tabIndexProperty(realm, o, avm1.VERSION_6, buttonOf);
  const constr = realm.classOf(
    proto,
    (self) => {
      fillPrototype(self.proto, fill);
      return self;
    },
    () => undefined,
  );
  proto.define("useHandCursor", true, 0);
  proto.define("enabled", true, 0);
  proto.define(
    "getDepth",
    realm.method((self) => {
      const d = self instanceof avm1.Avm1Object ? self.display?.target : undefined;
      const depth = (d as { depth?: number | null } | undefined)?.depth;
      return depth === undefined || depth === null ? undefined : scriptDepth(depth);
    }),
    avm1.VERSION_6,
  );
  // Read-only as Ruffle declares them, which their setters still take; listed (adl).
  const since8 = avm1.READ_ONLY | avm1.VERSION_8;
  scale9GridProperty(realm, proto, since8, buttonOf, host);
  filtersProperty(realm, proto, since8, buttonOf, () => set.filterFaces, host);
  cacheAsBitmapProperty(realm, proto, since8, buttonOf, host);
  blendModeProperty(realm, proto, since8, buttonOf, host);
  return { constr, proto, fill };
}
