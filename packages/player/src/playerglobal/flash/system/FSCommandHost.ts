// flash.system.fscommand: a message to the player's host, which a plug-in
// passed to its page and a projector acted on; here the host's, if it
// takes them, else nothing, as a plug-in whose page defines no handler.
import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../../scripting.js";

type Value = avm2.Value;

export function fsCommandNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class FSCommandHostNatives {
    static _fscommand(command: Value, args: Value): void {
      if (s.allowNetworking !== "all") {
        throw s.rt.error("SecurityError", 2149, s.url, "", "always");
      }

      // With the calling SWF's URL, or every loaded SWF's where the caller
      // cannot be told, for a host that lets some SWFs command it and not
      // others; 1 counts this native as the player's frame (Code.callerUrl).
      s.fsCommand?.(s.rt.toString(command), s.rt.toString(args), s.code.securityUrls(1));
    }
  }

  avm2.registerNativeClass(natives, "flash.system::FSCommandHost", FSCommandHostNatives);
  return natives;
}
