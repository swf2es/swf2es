// AVM1's Stage singleton: the stage of the player the movie plays in, the
// AS3 player's for a SWF loaded inside AS3, which its scale mode, align and
// menu are shared with (Flash Player 32). Flash exposes them as
// enumerable, deletable getters and setters; assigning to the dimensions
// never changes the stage's size.
import { avm1 } from "@swf2es/runtime";
import type { StageFullScreen } from "../../full-screen.js";
import type { ScreenCapabilities } from "../../hosts.js";
import { stageAlignment } from "../../stage.js";
import { rectOf } from "./prototype-properties.js";

/** What Stage reads and sets of the stage. */
export interface StageHost {
  readonly stageWidth: number;
  readonly stageHeight: number;
  /** As AS3 names them: showAll, noScale, noBorder or exactFit. */
  scaleMode: string;
  /** As AS3 has it: some of T, B, L and R, in that order. */
  align: string;
  showMenu: boolean;
  readonly fullScreen: StageFullScreen;
}

const SCALE_MODES = ["showAll", "noScale", "noBorder", "exactFit"];

/** Stage, for SWFs of `version`; the properties are in Flash's order, which a for-in lists. */
export function stageObject(
  realm: avm1.Realm,
  host: StageHost,
  version: number,
  screen: ScreenCapabilities,
): avm1.Avm1Object {
  const stage = new avm1.Avm1Object(realm.objectProto);
  const property = (
    name: string,
    get: (self: avm1.Value, args: avm1.Value[], version: number) => avm1.Value,
    set?: (value: avm1.Value, version: number) => void,
  ) => {
    const slot = stage.add(name, undefined, 0);
    slot.get = realm.method(get);
    if (set) {
      slot.set = realm.method((_, args, version) => {
        set(args[0], version);
        return undefined;
      });
    }
  };
  // Read as L, T, R and B in that order, AS3's T, B, L and R.
  property(
    "align",
    () => ["L", "T", "R", "B"].filter((side) => host.align.includes(side)).join(""),
    (value, version) => {
      host.align = stageAlignment(avm1.stringOf(value, version));
    },
  );
  // Any case; a name of none of them is showAll.
  property(
    "scaleMode",
    () => host.scaleMode,
    (value, version) => {
      const name = avm1.stringOf(value, version).toLowerCase();
      host.scaleMode = SCALE_MODES.find((mode) => mode.toLowerCase() === name) ?? "showAll";
    },
  );
  property("height", () => host.stageHeight);
  property("width", () => host.stageWidth);
  property(
    "showMenu",
    () => host.showMenu,
    (value, version) => {
      host.showMenu = avm1.toBoolean(value, version);
    },
  );
  // Any case. A name of neither, and a request the host refuses, change nothing (Flash Player 32),
  // nor does "fullScreen" where an AS3 host is in the interactive kind, which reads as it.
  const { fullScreen } = host;
  property(
    "displayState",
    () => (fullScreen.active ? "fullScreen" : "normal"),
    (value, version) => {
      const name = avm1.stringOf(value, version).toLowerCase();
      if (name === (fullScreen.active ? "normal" : "fullscreen")) {
        fullScreen.ask(fullScreen.active ? "normal" : "fullScreen");
      }
    },
  );
  if (version >= 9) {
    // What scrollRect would keep, else null; read back as an object of its sides, with no prototype.
    property(
      "fullScreenSourceRect",
      () => {
        const rect = fullScreen.sourceRect;
        if (rect === null) {
          return null;
        }

        const { x, y, width, height } = rect;
        const sides = new avm1.Avm1Object(null);
        for (const [name, side] of [
          ["xMin", x],
          ["xMax", x + width],
          ["yMin", y],
          ["yMax", y + height],
        ] as const) {
          sides.define(name, side, 0);
        }

        return sides;
      },
      (value, version) => {
        const r = rectOf(value, version);
        fullScreen.setSourceRect(
          r && { x: r.xMin, y: r.yMin, width: r.xMax - r.xMin, height: r.yMax - r.yMin },
        );
      },
    );
    property("fullScreenHeight", () => screen.screenResolutionY);
    property("fullScreenWidth", () => screen.screenResolutionX);
  } else {
    // There, and nothing more than names (Flash Player 32).
    for (const name of ["fullScreenSourceRect", "fullScreenHeight", "fullScreenWidth"]) {
      stage.define(name, undefined, 0);
    }
  }

  // Older SWFs can reveal these functions by clearing their version flags.
  avm1.initializeBroadcaster(stage, realm, 6);

  return stage;
}
