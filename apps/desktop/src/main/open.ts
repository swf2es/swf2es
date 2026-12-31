// What plays, and opening it: a SWF by its path or its URL, or an AIR
// application by its descriptor or its package, from the command line, the
// menu, a dialog or a drop; and closing it. Only this module changes what plays;
// the others read it.
import { statSync } from "node:fs";
import { open as openFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileAttributes, isSwf } from "@swf2es/format";
import { app, dialog, safeStorage } from "electron";
import type { OpenedMovie } from "../shared/api.js";
import { type AirCommand, airLaunch, EncryptedItems, isAirFile } from "./air.ts";
import type { UnpackedAir } from "./air-package.ts";
import type { AllowedSocket } from "./allowed-sockets.ts";
import { resetCapture } from "./capture.ts";
import { refuse } from "./dialogs.ts";
import { type Embedding, embeddingArguments, embeddingFor } from "./embedding.ts";
import { buildMenu } from "./menu.ts";
import type { Movie } from "./network-types.ts";
import { APP_ORIGIN } from "./protocol.ts";
import {
  airPackages,
  listening,
  pageGone,
  sandbox,
  settings,
  setWindowTitle,
  TITLE,
  window,
} from "./state.ts";
import { network } from "./switches.ts";

/** What the network judges the movie playing as; null for none, or one without networking. */
export let networkMovie: Movie | null = null;
/**
 * What plays: what the user opened, how the page plays it, the embedding it was opened with, and
 * the servers it connects a socket to unasked (--allow-socket, for what the command line opens).
 */
export let current: {
  path: string;
  movie: OpenedMovie;
  embedding: Embedding;
  sockets: readonly AllowedSocket[];
} | null = null;
/** The servers the SWF playing was allowed, or denied, a socket to until it closes: "host:port". */
export let allowedOnce = new Set<string>();
export let deniedOnce = new Set<string>();

/** The longest URL a SWF is opened by. */
const MAX_URL = 8192;
/** The AIR application playing, as its command line asked for it; null for none. */
export let air: AirCommand | null = null;
/** Counts what is opened and closed, for a package still unpacking to tell that something came after it. */
let turn = 0;
/** The EncryptedLocalStore of the AIR application playing, if one is. */
export let encryptedItems: EncryptedItems | null = null;
/**
 * Reset hooks for bridges whose state would otherwise outlive a movie switch or
 * close: the window reuses the same page without navigating, so onPageEnd never
 * runs between movies.
 */
const bridgeResets: (() => void)[] = [];

/** Register a bridge reset hook to run when a movie switches or closes on the reused page. */
export function onMovieReset(reset: () => void): void {
  bridgeResets.push(reset);
}

function resetBridges(): void {
  resetCapture();
  for (const reset of bridgeResets) {
    reset();
  }
}

/**
 * `text` as the URL of a remote SWF: http or https, with a host and no
 * credentials, its fragment dropped; null if it is not one.
 */
export function remoteUrl(text: string): URL | null {
  if (text.length > MAX_URL) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }

  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    return null;
  }

  if (url.username || url.password) {
    return null;
  }

  url.hash = "";
  return url;
}

/**
 * The SWF named on a command line, from `cwd`: the last argument after the
 * app's own that is an http or https URL or names a .swf file there is.
 * Chromium's and Electron's switches may take values of their own
 * (`--switch value`), so the first argument that is not a switch could be one;
 * the values of the app's own (embedding.ts) are never one.
 */
export function movieFromArguments(argv: string[], cwd = process.cwd()): string | null {
  const named = embeddingArguments(argv)
    .rest.slice(process.defaultApp ? 2 : 1)
    .filter((a) => !a.startsWith("-"))
    .map((a) => remoteUrl(a)?.href ?? (/\.swf$/i.test(a) ? resolve(cwd, a) : null))
    .filter((a) => a !== null);
  return (
    named.reverse().find((a) => remoteUrl(a) || statSync(a, { throwIfNoEntry: false })?.isFile()) ??
    null
  );
}

/** The app's own switches that stand alone: what follows one is no value of its. */
const FLAGS =
  /^--(trace|log-network|log-sockets|ignore-certificate-errors|ignore-policy-files|no-http-cache|interpolate|software-gl)$/i;

/**
 * The file a command line names, from `cwd`, though neither a SWF
 * (movieFromArguments) nor an AIR application (airCommand) by its name: to
 * be opened or refused, rather than passed over. Its last argument that is
 * no switch; one right after a switch that may take a value only where it is
 * named as a SWF or such a file is there.
 */
export function otherFromArguments(argv: string[], cwd = process.cwd()): string | null {
  const own = embeddingArguments(argv).rest.slice(process.defaultApp ? 2 : 1);
  const end = own.indexOf("--");
  const given = end < 0 ? own : own.slice(0, end);
  const files = given.filter((a, i) => {
    const before = i > 0 ? given[i - 1] : "";
    const value = before.startsWith("-") && !before.includes("=") && !FLAGS.test(before);
    return (
      a !== "" &&
      !a.startsWith("-") &&
      (!value ||
        /\.swf$/i.test(a) ||
        statSync(resolve(cwd, a), { throwIfNoEntry: false })?.isFile())
    );
  });
  const last = files.at(-1);
  return last === undefined ? null : resolve(cwd, last);
}

/**
 * How much of a SWF the main process reads to choose its sandbox: far more than FileAttributes
 * takes compressed.
 */
const START = 64 * 1024;
const USE_NETWORK = 0x01;

/**
 * The first `length` bytes of the file at `path`, or as many as it has, at least `least`; null
 * otherwise.
 */
export async function readStart(
  path: string,
  length: number,
  least = 8,
): Promise<Uint8Array | null> {
  try {
    const file = await openFile(path);
    try {
      const bytes = new Uint8Array(length);
      const { bytesRead } = await file.read(bytes, 0, length, 0);
      return bytesRead >= Math.min(least, length) ? bytes.subarray(0, bytesRead) : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

/**
 * Open what the recent list, the command line or a reload names: a URL, a
 * SWF's path, or an AIR application's descriptor's or package's; a SWF
 * given `embedding` and allowed `sockets` unasked, which the command line
 * names.
 */
export function openEntry(
  entry: string,
  embedding: Embedding = {},
  sockets: readonly AllowedSocket[] = [],
): Promise<void> {
  if (remoteUrl(entry)) {
    return openUrl(entry, embedding, sockets);
  }

  // An application reopened from the recent list or a reload, with the arguments it was run with.
  if (isAirFile(entry)) {
    return openAir(
      air?.descriptor === entry ? air : { descriptor: entry, root: null, arguments: [] },
      process.cwd(),
    );
  }

  return open(entry, embedding, sockets);
}

/**
 * Open what plays again, with the embedding it was opened with, as a page
 * reloaded keeps its tag's: View › Reload Movie, and the offer after the
 * page's process went, which this brings back.
 */
export async function reloadMovie(): Promise<void> {
  if (current) {
    await openEntry(current.path, current.embedding, current.sockets);
  }

  // Still gone where nothing played, or it would not open again: the page comes back all the same.
  reloadGonePage();
}

/** Whether a load of the page reloadGonePage made is under way. */
let reloading = false;

/**
 * A page whose process is gone hears nothing: a new one asks for the movie as it starts. Once the
 * load is over, made or failed, another may be tried (main.ts counts a failed one as gone).
 */
function reloadGonePage(): void {
  if (!pageGone || !window || reloading) {
    return;
  }

  reloading = true;
  window
    .loadURL(`${APP_ORIGIN}/`)
    .catch(() => {})
    .finally(() => {
      reloading = false;
    });
}

/**
 * Run the AIR application `command` names, as adl does, unpacked first if
 * it is a package (air-package.ts): its content SWF in the window, at the
 * descriptor's size, in AIR's application sandbox, with its launch
 * (shared/api.ts AirLaunch), from `cwd`.
 */
export async function openAir(command: AirCommand, cwd: string): Promise<void> {
  const name = basename(command.descriptor);
  const own = ++turn;
  let unpacked: UnpackedAir | null = null;
  let opened: ReturnType<typeof airLaunch>;
  let content: string;
  try {
    if (!/\.xml$/i.test(command.descriptor)) {
      unpacked = await airPackages.unpack(command.descriptor, () => turn === own);
      if (!unpacked) {
        return;
      }
    }

    opened = airLaunch({ ...command, ...unpacked }, cwd, app.getPath("userData"), {
      documents: app.getPath("documents"),
      desktop: app.getPath("desktop"),
      cache: app.getPath("temp"),
    });
    const head = await readStart(opened.content, START);
    if (!head || !isSwf(head)) {
      throw new Error(`its content, ${opened.url}, is ${head ? "not a SWF" : "not there"}`);
    }

    content = await realpath(opened.content);
  } catch (error) {
    if (unpacked) {
      airPackages.remove(unpacked.root);
    }

    refuse(`${name} could not be opened.`, error instanceof Error ? error.message : String(error));
    return;
  }

  sandbox.playApplication(content);
  air = command;
  // Beside its storage directory, by its id, as AIR keeps it; encrypted by the system's keychain where it has one.
  encryptedItems = new EncryptedItems(
    join(dirname(opened.launch.directories.applicationStorage), "EncryptedLocalStore"),
    safeStorage.isEncryptionAvailable()
      ? {
          encrypt: (text) => new Uint8Array(safeStorage.encryptString(text)),
          decrypt: (data) => safeStorage.decryptString(Buffer.from(data)),
        }
      : null,
  );
  if (window && opened.width && opened.height) {
    window.setSize(opened.width, opened.height);
  }

  show(
    command.descriptor,
    { url: opened.url, name: opened.title, sandbox: "application", air: opened.launch },
    { kind: "application" },
    {},
    [],
    unpacked?.root ?? null,
  );
}

/**
 * Play `movie` in the window, in place of what plays: what the user opened,
 * as `entry`, given `embedding` and allowed `sockets` unasked; an AIR
 * application's package unpacked into `unpacked`.
 */
function show(
  entry: string,
  movie: OpenedMovie,
  onNetwork: Movie | null,
  embedding: Embedding,
  sockets: readonly AllowedSocket[] = [],
  unpacked: string | null = null,
): void {
  turn++;
  airPackages.play(unpacked);
  const params = embeddingFor(embedding, movie.url);
  if (Object.keys(params).length > 0) {
    movie.params = params;
  }

  resetBridges();
  current = { path: entry, movie, embedding, sockets };
  playOnNetwork(onNetwork);
  allowedOnce = new Set();
  deniedOnce = new Set();
  settings.opened(entry);
  buildMenu();
  if (window) {
    // An AIR application's window is its own: its title alone, as adl shows it.
    setWindowTitle(movie.air ? movie.name : `${movie.name} — ${TITLE}`);
    if (listening) {
      window.webContents.send("desktop:open", movie);
    } else {
      reloadGonePage();
    }
  }
}

/**
 * Play the SWF at `text`, an http or https URL, in Flash's remote sandbox:
 * no local file, and the network as its origin's (network.ts). The page
 * fetches it through the main process like anything it loads. Its query is
 * its loaderInfo.parameters, as Flash had it, `embedding`'s FlashVars over it.
 */
export async function openUrl(
  text: string,
  embedding: Embedding = {},
  sockets: readonly AllowedSocket[] = [],
): Promise<void> {
  const url = remoteUrl(text);
  if (!url) {
    refuse("Only an http or https URL opens.", text.slice(0, 200));
    return;
  }

  const last = url.pathname.split("/").pop() ?? "";
  let name: string;
  try {
    name = decodeURIComponent(last) || url.host;
  } catch {
    name = last;
  }

  air = null;
  sandbox.playRemote(url.href);
  show(
    url.href,
    { url: url.href, name, sandbox: "remote" },
    { kind: "remote", url: url.href },
    embedding,
    sockets,
  );
}

/**
 * Open the file the user chose in the dialog, dropped on the window or
 * opened with the app: an AIR application's descriptor (`.xml`) or package
 * (`.air`, `.zip`) runs the application, anything else is played as a SWF.
 */
export async function openChosen(path: string): Promise<void> {
  if (!isAirFile(path)) {
    return open(path);
  }

  // An application has an installed program's reach, which a file chosen in
  // passing should not get unasked: asked once, until it leaves the recent list.
  if (window && !settings.settings.recent.includes(path)) {
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      message: `Run ${basename(path)} as an AIR application?`,
      detail:
        "An AIR application reads and writes your files and reaches the network unasked, as an installed program does. Run only one you trust.",
      buttons: ["Run", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) {
      return;
    }
  }

  // Run from its own directory, with no arguments, as one started by its icon is.
  return openAir({ descriptor: path, root: null, arguments: [] }, dirname(path));
}

/**
 * Play the SWF at `path` in the window, in place of what plays, in its sandbox, given `embedding`
 * and allowed `sockets` unasked.
 */
async function open(
  path: string,
  embedding: Embedding = {},
  sockets: readonly AllowedSocket[] = [],
): Promise<void> {
  const name = basename(path);
  // Its start alone: the main process never decompresses a SWF whole, whose
  // header may name 4 GB. FileAttributes, the first tag, lies in it.
  const head = await readStart(path, START);
  if (!head && !statSync(path, { throwIfNoEntry: false })?.isFile()) {
    refuse(`${name} could not be opened.`, `There is no file ${path}.`);
    return;
  }

  if (!head || !isSwf(head)) {
    refuse(`${name} is not a SWF or an AIR application.`, path);
    return;
  }

  const useNetwork = (fileAttributes(head) & USE_NETWORK) !== 0;

  let url: string;
  try {
    air = null;
    url = sandbox.play(path, useNetwork);
  } catch (error) {
    // Gone, or unreadable, since it was read.
    refuse(`${name} could not be opened.`, String(error));
    return;
  }

  app.addRecentDocument(path);
  show(
    path,
    { url, name, sandbox: useNetwork ? "localWithNetwork" : "localWithFile" },
    useNetwork ? { kind: "local" } : null,
    embedding,
    sockets,
  );
}

/** Judge requests for `movie` from now on: the last one's are aborted. */
function playOnNetwork(movie: Movie | null): void {
  networkMovie = movie;
  network.play(movie);
}

export function closeMovie(): void {
  turn++;
  resetBridges();
  current = null;
  air = null;
  sandbox.stop();
  airPackages.play(null);
  playOnNetwork(null);
  buildMenu();
  setWindowTitle(TITLE);
  if (listening) {
    window?.webContents.send("desktop:close");
  } else {
    reloadGonePage();
  }
}
