// AVM1's names for display objects, as Ruffle's
// (https://github.com/ruffle-rs/ruffle) core/src/display_object.rs (path,
// slash_path, avm1_parent) and container.rs (child_by_name) have them: MIT
// OR Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle
// contributors. Where adl parts from Ruffle, adl decides (docs/avm1.md,
// "Clips and paths").
import { avm1 } from "@swf2es/runtime";
import { Container, type DisplayObject } from "../display/display.js";

/** ASCII's lower case, as Flash compares instance names and frame labels without case. */
export function asciiLower(s: string): string {
  // A loop and not a regular expression's test, which allocates: clips' display properties are looked up so.
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x41 && c <= 0x5a) {
      return s.replace(/[A-Z]/g, (u) => String.fromCharCode(u.charCodeAt(0) + 32));
    }
  }

  return s;
}

/** The level a display object is, null for one that is none. */
export type LevelOf = (d: DisplayObject) => number | null;

/**
 * The dot path of `d`, `_level0.a.b`, as a clip converts to a string and
 * TargetPath gives it: from its level, or from level 0 for one off the
 * display list. In an AVM1 movie an AS3 Loader holds (`hosted`), its root,
 * level 0 here, is `_root`, as Flash Player 32 names it there: `_root.a.b`.
 */
export function pathOf(d: DisplayObject, levelOf: LevelOf, hosted = false): string {
  // Built from its end, each name added before the rest: every clip removed keeps its path,
  // which mostly nothing reads, and so is never written out.
  let names = "";
  let level = 0;
  for (let o: DisplayObject | null = d; o !== null; o = o.parent) {
    const n = levelOf(o);
    if (n !== null) {
      level = n;
      break;
    }

    names = `.${o.name}${names}`;
  }

  return (hosted && level === 0 ? "_root" : `_level${level}`) + names;
}

/** A display object's names from its level, or from level 0 for one off the display list. */
export interface NamePath {
  level: number;
  names: string[];
}

export function namePathOf(d: DisplayObject, levelOf: LevelOf): NamePath {
  const names: string[] = [];
  for (let o: DisplayObject | null = d; o !== null; o = o.parent) {
    const level = levelOf(o);
    if (level !== null) {
      return { level, names: names.reverse() };
    }

    names.push(o.name);
  }

  return { level: 0, names: names.reverse() };
}

/**
 * The slash path of `d`, `_target`'s: "/" for a level, `/a/b` below level
 * 0 and `_level1/a/b` below another, as Ruffle's slash_path has it.
 */
export function slashPathOf(d: DisplayObject, levelOf: LevelOf): string {
  if (levelOf(d) !== null) {
    return "/";
  }

  const { level, names } = namePathOf(d, levelOf);
  return `${level === 0 ? "" : `_level${level}`}/${names.join("/")}`;
}

/**
 * The child of `d` named `name`, the lowest in depth of those that are, in
 * its case or, up to SWF 6, folded as Flash folds names (the corpus's
 * `swf6_case_insensitive`); one `accept` refuses is passed by.
 */
export function childByName(
  d: DisplayObject,
  name: string,
  caseSensitive: boolean,
  accept?: (d: DisplayObject) => boolean,
): DisplayObject | null {
  if (!(d instanceof Container)) {
    return null;
  }

  if (accept === undefined && d.names?.caseSensitive === caseSensitive) {
    return d.names.find(name);
  }

  return search(d, name, caseSensitive, accept);
}

function search(
  d: Container,
  name: string,
  caseSensitive: boolean,
  accept?: (d: DisplayObject) => boolean,
): DisplayObject | null {
  // An object without a name, a shape's, has none to find it by. Folding
  // keeps a name's length, so a name of another length is passed by
  // unfolded: `_x` read on a clip asks each of its children.
  const key = caseSensitive ? name : avm1.fold(name);
  for (const child of d.children) {
    const n = child.name;
    if (
      n.length === key.length &&
      n !== "" &&
      (caseSensitive ? n : avm1.fold(n)) === key &&
      (accept === undefined || accept(child))
    ) {
      return child;
    }
  }

  return null;
}

/** How many children have a name, and the first of them in render order; null until it is looked for. */
interface Named {
  count: number;
  first: DisplayObject | null;
  /** Whether a path that ends in it does not read it as one name, for a `.`, `/` or `:` in it. */
  readonly parted: boolean;
}

/**
 * The names a container's children have, kept from when AVM1 first asks
 * (Container.names) and told of each child put, taken, moved and renamed:
 * whether a clip is the one its name finds is asked at each call that takes
 * it by its path, and a search each time would be a list's length long.
 * Mostly each child has a name of its own, and which is first then never
 * changes, however a game sorts them by depth.
 */
export class ChildNames {
  /** By name as written and, up to SWF 6, as folded: names that differ only in case share an entry. */
  private readonly named = new Map<string, Named>();
  /** How many names more than one child has. */
  private shared = 0;
  /** The entries at which those of no child are dropped, as names come and go. */
  private limit: number;
  /** Told once a name may find another child, by a test's hooks that follow a path (hooks.ts). */
  changed: ((name: string) => void) | null = null;

  constructor(
    private readonly parent: Container,
    readonly caseSensitive: boolean,
  ) {
    const { children } = parent;
    this.limit = 2 * children.length + 64;
    for (let i = 0; i < children.length; i++) {
      this.put(children[i]);
    }
  }

  /** `child` is on the list, or on it by another name. */
  put(child: DisplayObject): void {
    if (child.name !== "") {
      const named = this.named.get(child.name) ?? this.enter(child.name);
      named.count++;
      named.first = named.count === 1 ? child : null;
      if (named.count === 2) {
        this.shared++;
      }
    }

    this.changed?.(child.name);
  }

  /** `child` is off the list. */
  gone(child: DisplayObject): void {
    this.take(child);
    this.changed?.(child.name);
  }

  /** `child` is off the list, or about to have another name. */
  take(child: DisplayObject): void {
    const named = this.named.get(child.name);
    if (named === undefined) {
      return;
    }

    named.count--;
    named.first = null;
    if (named.count === 1) {
      this.shared--;
    }
  }

  /** `child` is at another place in the list. Whether its name may find another child by now. */
  moved(child: DisplayObject): boolean {
    if (this.shared === 0) {
      return false;
    }

    const named = this.named.get(child.name);
    if (named === undefined || named.count === 1) {
      return false;
    }

    named.first = null;
    this.changed?.(child.name);
    return true;
  }

  /** The child `name` finds, as childByName; null for none. */
  find(name: string): DisplayObject | null {
    const named =
      this.named.get(name) ?? (this.caseSensitive ? undefined : this.named.get(avm1.fold(name)));
    if (named === undefined || named.count === 0) {
      return null;
    }

    named.first ??= search(this.parent, name, this.caseSensitive);
    return named.first;
  }

  /** The child that the path of `child`, one of them, finds; null where that takes reading the path. */
  at(child: DisplayObject): DisplayObject | null {
    const named = this.named.get(child.name);
    if (named === undefined || named.parted) {
      return null;
    }

    named.first ??= search(this.parent, child.name, this.caseSensitive);
    return named.first;
  }

  private enter(name: string): Named {
    if (this.named.size >= this.limit) {
      for (const [key, { count }] of this.named) {
        if (count === 0) {
          this.named.delete(key);
        }
      }

      this.limit = 2 * this.named.size + 64;
    }

    const key = this.caseSensitive ? name : avm1.fold(name);
    let named = this.named.get(key);
    if (named === undefined) {
      named = { count: 0, first: null, parted: /[./:]/.test(name) };
      this.named.set(key, named);
    }

    if (key !== name) {
      this.named.set(name, named);
    }

    return named;
  }
}

/** The names of `parent`'s children, by a movie's rule of case: made anew where another movie brings its own. */
export function namesOf(parent: Container, caseSensitive: boolean): ChildNames {
  const { names } = parent;
  if (names?.caseSensitive === caseSensitive) {
    return names;
  }

  const made = new ChildNames(parent, caseSensitive);
  made.changed = names?.changed ?? null;
  parent.names = made;
  return made;
}

/**
 * The display object at a dot path, `_level0.a.b`, as a clip's reference
 * finds it again: names from the level, each a child, or from `_root` in
 * a `hosted` movie (pathOf). Null where none is. Two dots or more after a
 * name are that name's, with all that comes after them (Flash Player 32).
 */
export function atPath(
  path: string,
  level: (n: number) => DisplayObject | null,
  caseSensitive: boolean,
  hosted = false,
): DisplayObject | null {
  const dots = /[^.]\.\./.exec(path);
  const last = dots === null ? -1 : path.lastIndexOf(".", dots.index);
  const parts =
    last < 0 ? path.split(".") : [...path.slice(0, last).split("."), path.slice(last + 1)];
  const match = hosted ? /^_root$/.exec(parts[0]) : /^_level(-?\d+)$/.exec(parts[0]);
  if (match === null) {
    return null;
  }

  let d: DisplayObject | null = level(hosted ? 0 : Number(match[1]));
  for (let i = 1; i < parts.length && d !== null; i++) {
    d = childByName(d, parts[i], caseSensitive);
  }

  return d;
}

/**
 * What Flash Player 32 finds at a clip's names later: at each, the lowest
 * child of that name `accept` takes. A last name of "", which only a
 * script gives, finds what holds it, and one before the last nothing.
 */
export function atNamePath(
  { level, names }: NamePath,
  levelAt: (n: number) => DisplayObject | null,
  caseSensitive: boolean,
  accept: (d: DisplayObject) => boolean,
): DisplayObject | null {
  let d = levelAt(level);
  const end = names[names.length - 1] === "" ? names.length - 1 : names.length;
  for (let i = 0; i < end && d !== null; i++) {
    d = childByName(d, names[i], caseSensitive, accept);
  }

  return d;
}

/** Whether `d` is on `root`'s display list, the root itself included. */
export function under(d: DisplayObject, root: DisplayObject): boolean {
  for (let o: DisplayObject | null = d; o !== null; o = o.parent) {
    if (o === root) {
      return true;
    }
  }

  return false;
}
