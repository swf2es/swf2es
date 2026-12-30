// What compiled AVM1 code asks of the player (the runtime's Host), each
// question handed to the part of the movie it is about; and what of it
// leaves the movie: fscommand's commands, getURL's pages, and the debug
// projector's warnings. A page's form is Ruffle's
// (https://github.com/ruffle-rs/ruffle) object_into_request's: MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { avm1 } from "@swf2es/runtime";
import { type DisplayObject, MovieClip } from "../display/display.js";
import { browserNavigate, type Navigate } from "../hosts.js";
import type { Avm1 } from "./avm1.js";
import { give, scriptedAs } from "./clip-native.js";
import type { Avm1Options } from "./options.js";
import { asciiLower, childByName } from "./paths.js";
import { toggleQuality } from "./quality.js";

const textEncoder = new TextEncoder();

/**
 * getURL's page: the URL as the SWF gave it, the window or frame named,
 * and with a method, the variables the SWF sends.
 */
export type Avm1Navigate = (url: string, window: string, form: avm1.UrlForm | null) => void;

/**
 * `navigate` as getURL's: the URL resolved against the SWF's, a GET's
 * variables in its query and a POST's in its body as a form's, as Ruffle's
 * object_into_request has them; an empty URL opens nothing, as Ruffle's
 * navigators ignore it.
 */
export function getUrlNavigate(navigate: Navigate | null, swfUrl: string): Avm1Navigate | null {
  if (navigate === null) {
    return null;
  }

  return (url, window, form) => {
    if (url === "") {
      return;
    }

    let resolved = url;
    try {
      resolved = new URL(url, swfUrl).href;
    } catch {
      // Against a relative SWF URL, or none: the host resolves it against its page.
    }

    const query = form === null ? "" : new URLSearchParams(form.vars).toString();
    if (form?.method === "POST") {
      const headers: [string, string][] = [["Content-Type", "application/x-www-form-urlencoded"]];
      const body = textEncoder.encode(query);
      navigate({ url: resolved, method: "POST", headers, body }, window);
    } else {
      const sent = form === null ? resolved : `${resolved}${url.includes("?") ? "&" : "?"}${query}`;
      navigate({ url: sent, method: "GET", headers: [], body: null }, window);
    }
  };
}

/** Whether the movie's commands, pages and sends go out, as allowNetworking "internal" or "none" has them not. */
export const reachesPage = ({ allowNetworking = "all" }: Avm1Options): boolean =>
  allowNetworking === "all";

/** fscommand without a host's handler: "quit" stops the SWF after its frame, as a projector quits. */
function quit(movie: Avm1, command: string): void {
  if (asciiLower(command) === "quit") {
    movie.frames.stopNext();
  }
}

/**
 * The debug projector's warning of `value`, thrown and caught by
 * nothing: its text as the SWF's version converts it, "undefined" or
 * "" for undefined; where its toString throws, what trace writes then,
 * and the throw goes on to be told next (Flash Player 32).
 */
function warnUncaught(movie: Avm1, print: (line: string) => void, value: avm1.Value): void {
  let text: string;
  try {
    text = movie.rt.version(movie.version).toString(value);
  } catch (error) {
    if (error instanceof avm1.Avm1Throw) {
      print(
        `Warning: Uncaught exception, [type ${value instanceof avm1.Avm1Function ? "Function" : "Object"}]`,
      );
    }

    throw error;
  }

  print(`Warning: Uncaught exception, ${text}`);
}

/** What `movie`'s code asks, as `options` have it write and reach the page. */
export function hostOf(movie: Avm1, options: Avm1Options): avm1.Host {
  const print = options.print ?? ((line: string) => console.log(line));
  const reaches = reachesPage(options);
  const face = (d: DisplayObject | null | undefined) => d?.avm1 ?? undefined;
  const display = (object: object) =>
    object instanceof avm1.Avm1Object && object.display !== null
      ? (object.display.target as DisplayObject)
      : undefined;
  return {
    trace: print,
    uncaught: (value, error) => {
      movie.external.uncaught(value, error);
      if (options.warnings) {
        warnUncaught(movie, print, value);
      }
    },
    play: (target) => {
      if (target instanceof MovieClip) {
        target.playing = true;
      }
    },
    stop: (target) => {
      if (target instanceof MovieClip) {
        target.playing = false;
      }
    },
    halt: () => {
      movie.halted = true;
    },
    root: (base) => face(movie.levels.rootOf(base as DisplayObject)),
    heldRoot: () => (movie.hosted ? face(movie.root) : undefined),
    main: () => face(movie.root),
    level: (level) => face(movie.levels.namedLevel(level) ?? undefined),
    parent: (object, version) => {
      const d = display(object);
      if (d === undefined || d.parent === null || movie.levels.levelOf(d) !== null) {
        return undefined;
      }

      return give(scriptedAs(d.parent, version)) ?? undefined;
    },
    child: (object, name, version) => {
      const d = display(object);
      const child = d === undefined ? null : childByName(d, name, version > 6);
      // An object without an AVM1 object of its own, a shape's, is its parent's.
      return child === null ? undefined : (face(scriptedAs(child, version)) ?? face(d));
    },
    clipOf: display,
    boundField: (d, name, version) =>
      movie.bindings.fieldOf(d as DisplayObject, name, version)?.avm1 ?? null,
    objectOf: (target) => (target as DisplayObject).avm1 ?? movie.rt.newObject(),
    removed: (target) => movie.removed(target as DisplayObject),
    timeline: (target) => (target instanceof MovieClip ? movie.timeline(target) : null),
    toggleQuality: () => toggleQuality(movie),
    time: () => movie.timers.getTime(),
    duplicate: (target, name, depth) => {
      movie.duplicate(target as DisplayObject, name, depth, null);
    },
    remove: (target, version) => movie.remove(target as DisplayObject, version),
    startDrag: (target, lockCenter, bounds) =>
      movie.startDrag(target as DisplayObject, lockCenter, bounds),
    stopDrag: () => movie.stopDrag(),
    returned: () => movie.queue.returned(),
    stopSounds: () => movie.media.stopAll(),
    loadVariables: (into, url, form) => movie.loadVariables(into as DisplayObject, url, form),
    loadMovie: (into, url, form) =>
      movie.loadMovie(typeof into === "number" ? into : (into as DisplayObject), url, form),
    printMovie: (target, box, bitmap, v) => movie.printing.printMovie(target, box, bitmap, v),
    fsCommand: (command, args) => {
      if (!reaches) {
        return;
      }

      if (options.fsCommand === undefined) {
        quit(movie, command);
      } else {
        options.fsCommand(command, args, movie.external.callerUrls());
      }
    },
    navigate: reaches
      ? ((options.navigate === undefined
          ? // A page's window opens what the movie's base names, as its loads load it (Flash's plug-in).
            getUrlNavigate(browserNavigate(options.openPage), movie.net.base)
          : options.navigate) ?? undefined)
      : undefined,
  };
}
