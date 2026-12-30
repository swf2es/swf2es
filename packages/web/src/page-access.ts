// What a SWF reaches of the page its element is on, by the element's
// attributes: the network, navigation, and the page's scripts, which it
// calls through ExternalInterface and fscommand and which call it by the
// callbacks it puts on the element.
import type { AllowNetworking, ExternalInterfaceHost } from "@swf2es/player";
import { scriptAccess } from "./attributes.js";
import { attribute, dispatch, idOf } from "./dom.js";
import { externalInterfaceHost, type PageBridge, type PageValue } from "./external.js";
import { log } from "./logging.js";
import type { Session } from "./session.js";

/** What pageAccess found allowed. */
export interface PageAccess {
  networking: AllowNetworking;
  /** Whether the page's scripting and navigation are kept from it. */
  internal: boolean;
  /** Whether every network access is, besides. */
  offline: boolean;
  /** Whether the SWF of `swfUrl` may script the page. */
  allows: (swfUrl: string) => boolean;
  /** The element's id, or its name, by which the page knows it. */
  objectID: string | null;
}

/** What the element's attributes let a SWF reach of its page and the network. */
export function pageAccess(
  element: HTMLElement,
  { pageUrl, opaqueUrl }: { pageUrl: string; opaqueUrl: string | null },
): PageAccess {
  const access = attribute(element, "allowscriptaccess");
  // Flash's allowNetworking: "internal" takes the page's scripting and
  // navigation away, "none" every network access besides.
  const given = attribute(element, "allownetworking")?.toLowerCase();
  const networking = given === "internal" || given === "none" ? given : "all";
  const internal = networking !== "all";
  return {
    networking,
    internal,
    offline: networking === "none",
    // Asked of the calling SWF, as Flash asked: a child from another origin is not the main SWF.
    allows: (swfUrl) =>
      !internal &&
      scriptAccess(
        access,
        opaqueUrl !== null && swfUrl === opaqueUrl ? "about:blank" : swfUrl,
        pageUrl,
      ),
    objectID: idOf(element) || attribute(element, "name") || null,
  };
}

/** The page's ExternalInterface for a load, an AS3 or an AVM1 SWF's alike, for the SWFs `allows` lets script it. */
export function pageInterface(
  element: HTMLElement,
  session: Session,
  { objectID, allows }: PageAccess,
): ExternalInterfaceHost {
  const bridge: PageBridge = {
    objectID,
    callback: (name, call) => setCallback(element, session, name, call),
    alive: () => session.current(),
  };
  return externalInterfaceHost(bridge, (error) => session.report(error), allows);
}

/**
 * Callback names the element refuses though it has no such property:
 * protocols other code looks for on any object. A `then` would make the
 * element a thenable, so that awaiting it, or Promise.resolve(it), would
 * call into the SWF and hang; `toJSON` would answer JSON.stringify, and
 * `handleEvent` would take every event the element is added as a listener for.
 */
const RESERVED = new Set(["then", "toJSON", "handleEvent"]);

/** The SWF's callback `name` on the element, or taken off it, while its load is the one playing. */
function setCallback(
  element: HTMLElement,
  session: Session,
  name: string,
  call: ((...args: PageValue[]) => PageValue) | null,
): void {
  if (!session.current()) {
    return;
  }

  if (call) {
    // Never over what the element is or does, its own methods or the DOM's.
    if ((name in element || RESERVED.has(name)) && !session.callbacks.has(name)) {
      log(
        "warn",
        `swf2es: the SWF's ExternalInterface callback "${name}" is the element's own; left out`,
      );
      return;
    }

    Object.defineProperty(element, name, {
      value: call,
      configurable: true,
      writable: true,
      enumerable: false,
    });
    session.callbacks.add(name);
  } else if (session.callbacks.delete(name)) {
    Reflect.deleteProperty(element, name);
  }
}

/** The session's callbacks taken off the element, as it ends. */
export function removeCallbacks(element: HTMLElement, session: Session): void {
  for (const name of session.callbacks) {
    Reflect.deleteProperty(element, name);
  }

  session.callbacks.clear();
}

/** fscommand's commands, for the page where it lets every SWF that may be calling script it. */
export function fsCommandHost(
  element: HTMLElement,
  { objectID, allows }: PageAccess,
): (command: string, args: string, callers: string[]) => void {
  // Asked of the calling SWF: a child from another origin is not the main one.
  return (command, args, callers) => {
    if (callers.every(allows)) {
      fsCommand(element, objectID, command, args);
    }
  };
}

/** fscommand as Flash's plug-in delivered it, to the page's `<id>_DoFSCommand`, and as an event. */
function fsCommand(
  element: HTMLElement,
  objectID: string | null,
  command: string,
  args: string,
): void {
  dispatch(element, new CustomEvent("fscommand", { detail: { command, args } }));
  const handler = objectID
    ? (globalThis as Record<string, unknown>)[`${objectID}_DoFSCommand`]
    : undefined;
  if (typeof handler === "function") {
    handler(command, args);
  }
}
