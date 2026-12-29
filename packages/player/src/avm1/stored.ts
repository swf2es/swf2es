// What an AVM1 movie's objects have under a name, as a script's path finds
// it, read without running any of the movie's code: for the page's hooks
// (hooks.ts) and a test's snapshots (snapshot.ts).
import { avm1 } from "@swf2es/runtime";
import type { Avm1 } from "./avm1.js";
import { ClipNative, scriptedAs } from "./clip-native.js";
import { childByName } from "./paths.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** Where a member's function is: the property's value, or its getter or setter. */
export type Slot = "value" | "get" | "set";

/** A path to a clip or an object: the names from level `level`'s clip, or from `_global` where it is null. */
export interface StoredPath {
  readonly level: number | null;
  readonly names: readonly string[];
}

/** The deepest a prototype chain is walked, as the runtime walks one. */
export const DEPTH = 255;

/** `_root.a.b`, `_level5.a` or `_global.a` read as a path; null for text that starts otherwise. */
export function storedPath(text: string): StoredPath | null {
  const [first, ...names] = text.split(".");
  switch (first) {
    case "_root":
      return { level: 0, names };
    case "_global":
      return { level: null, names };
    default: {
      const level = /^_level(\d+)$/.exec(first);
      return level && { level: Number(level[1]), names };
    }
  }
}

/**
 * The objects a path from a level may start at now: its clip, if there is
 * one, or for null the `_global` of the main SWF and then that of the other
 * set of builtins, if there are two (docs/avm1.md, "Two sets of builtins").
 */
export function startsOf(movie: Avm1, level: number | null): Obj[] {
  if (level === null) {
    return movie.external.realms.map((realm) => realm.global);
  }

  const clip = movie.levels.level(level)?.avm1;
  return clip ? [clip] : [];
}

/**
 * What `target` has under a name, no getter called, and the objects looked
 * at to find it, the one that has it last: with `children`, a clip's child
 * too, the lowest in depth of its name, as a script reads one. A clip's
 * names are told apart as its own SWF tells them, anything else's as the
 * main one.
 */
export function look(
  movie: Avm1,
  target: Obj,
  name: string,
  slot: Slot,
  children = false,
): { value: Value; looked: Obj[] } {
  const clip = target.display instanceof ClipNative ? target.display.target : null;
  const { version } = movie.swfOf(clip);
  const looked: Obj[] = [];
  let o: Value = target;
  while (o instanceof avm1.Avm1Object && looked.length < DEPTH) {
    looked.push(o);
    const p = o.own(name, version);
    if (p !== undefined && avm1.allowed(p.flags, version)) {
      const value = slot !== "value" ? p[slot] : p.get === null ? p.value : undefined;
      return { value, looked };
    }

    if (children && o.display instanceof ClipNative && version > 4) {
      const child = childByName(o.display.target, name, version > 6);
      if (child !== null) {
        return { value: scriptedAs(child, version).avm1 ?? undefined, looked };
      }
    }

    o = o.protoFor(version);
  }

  return { value: undefined, looked };
}

/** The object a step of a path leads on from: a reference to a clip leads to the one it reaches now. */
export function reached(value: Value): Obj | null {
  if (!(value instanceof avm1.Avm1Object)) {
    return null;
  }

  return value.display === null ? value : value.display.live();
}

/** The object at a path now, null where it finds none without calling a getter. */
export function stored(movie: Avm1, { level, names }: StoredPath): Obj | null {
  for (const start of startsOf(movie, level)) {
    let o: Obj | null = start;
    for (const name of names) {
      o = o && reached(look(movie, o, name, "value", true).value);
    }

    if (o !== null) {
      return o;
    }
  }

  return null;
}
