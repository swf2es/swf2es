// The VM of a movie an element plays, AS3's Scripting or AVM1's, given what
// the element's attributes and the page's configuration have for it.
import type { Codegen } from "@swf2es/codegen";
import { Avm1, Scripting, type WebSocketHost, type WorkerHost } from "@swf2es/player";
import { apiVersion, parseFlashVars } from "./attributes.js";
import {
  captureHost,
  configuration,
  jpegXrDecode,
  moduleCacheOptions,
  socketHost,
} from "./config.js";
import { attribute } from "./dom.js";
import { fetchFor } from "./fetching.js";
import { fullScreenHost } from "./full-screen.js";
import { log, logWarningOnce } from "./logging.js";
import { fsCommandHost, pageAccess, pageInterface } from "./page-access.js";
import type { Session } from "./session.js";

/** The URLs a movie goes by. */
export interface MovieUrls {
  /** Its own, by which its SharedObjects are kept and its rights judged. */
  url: string;
  /** Where every SWF's relative URLs resolve; null where each SWF's own is. */
  base: string | null;
  pageUrl: string;
  /** `url`, where it is no more than the page's, given to bytes: no origin of the movie's own. */
  opaqueUrl: string | null;
}

/**
 * The scripting of a load from `url`, a root SWF of `swfVersion`, its
 * ExternalInterface and fscommand the page's only for the SWFs it lets
 * script it.
 */
export function makeScripting(
  element: HTMLElement,
  session: Session,
  codegen: Codegen,
  { url, base, pageUrl, opaqueUrl }: MovieUrls,
  workerHost: WorkerHost | null,
  swfVersion: number,
): Scripting {
  const access = pageAccess(element, pageUrl, opaqueUrl);
  const scripting = new Scripting(codegen, {
    url,
    base: base ?? undefined,
    parameters: parseFlashVars(attribute(element, "flashvars")),
    fetch: fetchFor(session, access.offline),
    loadPolicyFile: configuration().loadPolicyFile,
    debugger: configuration().debugger,
    avm1Warnings: avm1Warnings(),
    memory: configuration().memory ?? null,
    storage: configuration().storage ?? undefined,
    sandboxType: session.air ? "application" : configuration().sandboxType,
    // An AIR application's: AIR's API, its application and its file system.
    air: session.air !== null || !!configuration().air,
    application: session.air?.application ?? configuration().air?.application,
    fileSystem: session.air?.fileSystem ?? configuration().air?.fileSystem,
    encryptedStore: session.air?.items ?? configuration().air?.encryptedStore,
    socket: access.offline ? undefined : socketHost(logWarningOnce),
    webSocket: webSocketHost(session, access.offline),
    capture: captureHost(attribute(element, "allowcapture")?.toLowerCase() !== "false"),
    navigate: access.internal ? null : undefined,
    openPage: configuration().openPage,
    fileHost: configuration().fileHost,
    imageDecoding: configuration().imageDecoding,
    decodeJpegXr: jpegXrDecode(logWarningOnce),
    allowNetworking: access.networking,
    externalInterface: pageInterface(element, session, access),
    fsCommand: fsCommandHost(element, access),
    onUncaught: (error) => session.report(error),
    print: (line) => log("info", line),
    warn: (message) => log("warn", message),
    fullScreen: fullScreenHost(element, session),
    apiVersion: apiVersion(attribute(element, "apiversion"), configuration().apiVersion),
    swfVersion,
    workerHost,
    ...moduleCacheOptions(cached(element)),
  });
  if (
    attribute(element, "allowcapture")?.toLowerCase() === "false" ||
    configuration().allowCapture === false ||
    configuration().capture === null
  ) {
    scripting.captureLifetime.abort();
  }

  return scripting;
}

/**
 * The VM of an AVM1 SWF. Its URL keys its SharedObjects, as a page's AS3
 * SWFs' are. Its fscommand, getURL and ExternalInterface reach the page as
 * an AS3 SWF's do: "quit" goes to the page, as a plug-in's did, and stops
 * nothing.
 */
export function makeAvm1(
  element: HTMLElement,
  session: Session,
  codegen: Codegen,
  { url, base, pageUrl, opaqueUrl }: MovieUrls,
): Avm1 {
  const access = pageAccess(element, pageUrl, opaqueUrl);
  return new Avm1(codegen, {
    capture: captureHost(attribute(element, "allowcapture")?.toLowerCase() !== "false"),
    url,
    parameters: parseFlashVars(attribute(element, "flashvars")),
    // Without a base of the page's, its own URL.
    base: base ?? undefined,
    // XML, LoadVars and XMLSocket reach the network as an AS3 SWF's loads and sockets do.
    fetch: fetchFor(session, access.offline),
    socket: access.offline ? undefined : socketHost(logWarningOnce),
    allowNetworking: access.networking,
    onUncaught: (error) => session.report(error),
    print: (line) => log("info", line),
    debugger: configuration().debugger,
    warnings: avm1Warnings(),
    fsCommand: fsCommandHost(element, access),
    navigate: access.internal ? null : undefined,
    openPage: configuration().openPage,
    fileHost: configuration().fileHost,
    imageDecoding: configuration().imageDecoding,
    decodeJpegXr: jpegXrDecode(logWarningOnce),
    externalInterface: pageInterface(element, session, access),
    storage: configuration().storage ?? undefined,
    sandboxType: session.air ? "application" : configuration().sandboxType,
    loadPolicyFile: configuration().loadPolicyFile,
  });
}

/** The WebSocketHost for `session`: null when offline or auto-promoted AIR without opt-in. */
function webSocketHost(session: Session, offline: boolean): WebSocketHost | null | undefined {
  if (offline) {
    return null;
  }

  const configured = configuration().webSockets;
  if (configured !== undefined) {
    return configured;
  }

  if (session.air?.auto && !configuration().autoAirWebSockets) {
    return null;
  }

  return undefined;
}

/**
 * Whether the SWFs the element plays next may use the page's module
 * cache: not with `cache="false"`, which a page whose players are in its
 * markup, and so start before its scripts could configure them, needs;
 * any other value leaves it to the page's configuration.
 */
export function cached(element: HTMLElement): boolean {
  return attribute(element, "cache")?.trim().toLowerCase() !== "false";
}

/** Whether AVM1 writes what nothing catches: as asked, else as the debugger player does. */
function avm1Warnings(): boolean | undefined {
  const { avm1Warnings: asked, debugger: debug } = configuration();
  return asked ?? debug;
}
