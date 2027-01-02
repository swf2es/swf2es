// flash.system.Security: the sandbox the host placed the SWF in, a remote
// SWF's by default, which allows what a browser's would; the policy files
// a SWF names go to the host, which judges its requests by them.
import { avm2 } from "@swf2es/runtime";
import { policyFile } from "../../../scripting/requests.js";
import type { Scripting } from "../../../scripting.js";
import { loadedSandbox } from "../../../urls.js";

type Value = avm2.Value;

export function securityNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};
  // Kept as set, nothing reads it: a data field is not a native.
  let exactSettings = true;

  class SecurityNatives {
    static get exactSettings(): boolean {
      return exactSettings;
    }

    static set exactSettings(v: Value) {
      exactSettings = !!v;
    }

    // Loads reads it, for the whole player as in Flash. Flash refuses its set (#2110) to a SWF
    // of a domain the others did not allow; every one is allowed here (allowDomain).
    static get disableAVM1Loading(): boolean {
      return s.disableAvm1Loading;
    }

    static set disableAVM1Loading(v: Value) {
      s.disableAvm1Loading = !!v;
    }

    // The calling SWF's (loadedSandbox).
    static get sandboxType(): string {
      return loadedSandbox(s, s.code.runningUrl());
    }

    static get pageDomain(): Value {
      return null;
    }

    static allowDomain(): void {
      // Every domain is allowed already.
    }

    static allowInsecureDomain(): void {
      // Every domain is allowed already.
    }

    static loadPolicyFile(url: Value): void {
      if (url === null || url === undefined) {
        throw s.rt.error("TypeError", 2007, "url");
      }

      policyFile(s, s.rt.toString(url));
    }

    static showSettings(_panel: Value): void {
      // There is no settings panel.
    }
  }

  avm2.registerNativeClass(natives, "flash.system::Security", SecurityNatives);
  return natives;
}
