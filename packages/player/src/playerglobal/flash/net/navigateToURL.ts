// flash.net's navigateToURL and sendToURL: a page the host opens, and a
// request the host sends whose response nobody reads. Both check their
// arguments as Flash does, request then its url (TypeError #2007, as adl
// throws them), and take the request as URLStream's load does.
import type { avm2 } from "@swf2es/runtime";
import { navigateTo, sendTo } from "../../../scripting/requests.js";
import type { Scripting } from "../../../scripting.js";
import { requestGiven } from "./URLRequest.js";

type Value = avm2.Value;

export function navigateNatives(s: Scripting): avm2.Natives {
  return {
    "flash.net::navigateToURL": (rt) => (request: Value, window: Value) => {
      const page = requestGiven(rt, request);
      s.checkNetworking("navigateToURL", true);
      const name = window === null || window === undefined ? null : rt.toString(window);
      navigateTo(s, page, name === null ? null : target(name));
    },
    "flash.net::sendToURL": (rt) => (request: Value) => {
      const sent = requestGiven(rt, request);
      s.checkNetworking("sendToURL");
      sendTo(s, sent);
    },
  };
}

/**
 * "blank" in any case, with or without its underscore, as "_blank", and any
 * other name as given, as Ruffle's navigateToURL_target_normalize records
 * Flash Player doing.
 */
function target(name: string): string {
  return /^_?blank$/i.test(name) ? "_blank" : name;
}
