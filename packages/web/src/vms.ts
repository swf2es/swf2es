// The VM of a movie an element plays, AS3's Scripting or AVM1's, given what
// the element's attributes and the page's configuration have for it.
import type { Codegen } from "@swf2es/codegen";
import {
  definesImports,
  definesInput,
  definesSound,
  isAs3,
  readActions,
  type Swf,
  tags,
} from "@swf2es/format";
import { Avm1, Scripting, type WebSocketHost, type WorkerHost } from "@swf2es/player";
import { apiVersion, offered, parseFlashVars } from "./attributes.js";
import {
  captureHost,
  codegenForPlayer,
  configuration,
  jpegXrDecode,
  moduleCacheOptions,
  playerLibraries,
  socketHost,
} from "./config.js";
import { attribute } from "./dom.js";
import { fetchFor } from "./fetching.js";
import { fullScreenHost } from "./full-screen.js";
import { log, logWarningOnce } from "./logging.js";
import { fsCommandHost, type PageAccess, pageAccess, pageInterface } from "./page-access.js";
import type { Session } from "./session.js";
import { namesWorkers, workersOrNone } from "./workers.js";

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
 * Whether an AS3 SWF needs its VM. One with no code still does for the
 * input its buttons and fields take, for a sound of its own, which its VM's
 * SoundHost plays, and to import from another SWF, whose code it links. The
 * page can also request AS3 objects for a timeline with no scripts of its
 * own, and fills a `blank` movie by them.
 */
export function needsScripting(element: HTMLElement, swf: Swf, blank: boolean): boolean {
  return (
    isAs3(swf) &&
    (blank ||
      attribute(element, "preloadas3")?.toLowerCase() === "true" ||
      playsByVm(swf) ||
      swf.tags.some((t) => t.code === tags.DoABC || t.code === tags.DoABC2))
  );
}

/** Whether an AVM1 SWF needs its VM, for its actions or as an AS3 one with none does. */
export function needsAvm1(element: HTMLElement, swf: Swf, blank: boolean): boolean {
  return (
    !isAs3(swf) &&
    (blank ||
      attribute(element, "preloadavm1")?.toLowerCase() === "true" ||
      readActions(swf).blocks.length > 0 ||
      playsByVm(swf))
  );
}

function playsByVm(swf: Swf): boolean {
  return definesInput(swf) || definesSound(swf) || definesImports(swf);
}

/**
 * `session` given the scripting of `swf`, once the compiler, the player's
 * libraries and, as the page configured them, Stage3D and the workers have
 * loaded, and the libraries are linked. The caller asks again whether the
 * session is over: one that is by the time any of them came gets no more.
 */
export async function startScripting(
  element: HTMLElement,
  box: HTMLElement,
  session: Session,
  swf: Swf,
  urls: MovieUrls,
): Promise<void> {
  const { stage3D = true } = configuration();
  const [codegen, abcs, stage3DModule] = await Promise.all([
    codegenForPlayer(),
    playerLibraries(session.air !== null || !!configuration().air),
    stage3D ? import("./stage3d.js") : null,
  ]);
  if (!session.current()) {
    return;
  }

  const host = offered(attribute(element, "workers"), configuration().workers)
    ? await workersOrNone(namesWorkers(swf))
    : null;
  if (!session.current()) {
    host?.release?.();
    return;
  }

  session.workers = host;
  session.codegen = codegen;
  session.scripting = makeScripting(element, session, codegen, urls, host, swf.header.version);
  if (stage3D && stage3DModule) {
    session.stage3D = new stage3DModule.Stage3DSession(box, session.scripting, stage3D, () =>
      session.playback?.invalidate(),
    );
  }

  await session.scripting.loadLibraries(abcs);
}

/**
 * The scripting of a load from `url`, a root SWF of `swfVersion`, its
 * ExternalInterface and fscommand the page's only for the SWFs it lets
 * script it.
 */
function makeScripting(
  element: HTMLElement,
  session: Session,
  codegen: Codegen,
  urls: MovieUrls,
  workerHost: WorkerHost | null,
  swfVersion: number,
): Scripting {
  const access = pageAccess(element, urls);
  const { air } = configuration();
  const scripting = new Scripting(codegen, {
    ...movieOptions(element, session, urls, access),
    avm1Warnings: avm1Warnings(),
    memory: configuration().memory ?? null,
    // An AIR application's: AIR's API, its application and its file system.
    air: session.air !== null || !!air,
    application: session.air?.application ?? air?.application,
    fileSystem: session.air?.fileSystem ?? air?.fileSystem,
    encryptedStore: session.air?.items ?? air?.encryptedStore,
    webSocket: webSocketHost(session, access.offline),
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
  urls: MovieUrls,
): Avm1 {
  return new Avm1(codegen, {
    ...movieOptions(element, session, urls, pageAccess(element, urls)),
    warnings: avm1Warnings(),
  });
}

/**
 * What both VMs are given. AVM1's XML, LoadVars and XMLSocket reach the
 * network as an AS3 SWF's loads and sockets do.
 */
function movieOptions(
  element: HTMLElement,
  session: Session,
  { url, base }: MovieUrls,
  access: PageAccess,
) {
  const {
    clipboard,
    codecs,
    debugger: debug,
    fileHost,
    imageDecoding,
    loadPolicyFile,
    openPage,
    sandboxType,
    storage,
  } = configuration();
  return {
    url,
    base: base ?? undefined,
    parameters: parseFlashVars(attribute(element, "flashvars")),
    fetch: fetchFor(session, access.offline),
    loadPolicyFile,
    debugger: debug,
    storage: storage ?? undefined,
    sandboxType: session.air ? "application" : sandboxType,
    socket: access.offline ? undefined : socketHost(logWarningOnce),
    capture: captureHost(attribute(element, "allowcapture")?.toLowerCase() !== "false"),
    codecs,
    navigate: access.internal ? null : undefined,
    openPage,
    fileHost,
    clipboard,
    imageDecoding,
    decodeJpegXr: jpegXrDecode(logWarningOnce),
    fullScreen: fullScreenHost(element, session),
    allowNetworking: access.networking,
    externalInterface: pageInterface(element, session, access),
    fsCommand: fsCommandHost(element, access),
    onUncaught: (error: unknown) => session.report(error),
    print: (line: string) => log("info", line),
    warn: (message: string) => log("warn", message),
  };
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
