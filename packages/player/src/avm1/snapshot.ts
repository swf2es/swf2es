// A copy of what a clip or an object of an AVM1 movie is now, for a test:
// read past every getter and what the queue holds, so that taking one
// changes nothing the movie or its scripts could tell.
import { avm1 } from "@swf2es/runtime";
import { EMPTY_TIMELINE, MovieClip } from "../display/display.js";
import { type TwipsMatrix, toStageTwips, twipsMatrix } from "../display/twips.js";
import type { Avm1 } from "./avm1.js";
import { ClipNative } from "./clip-native.js";
import { scriptDepth } from "./depths.js";
import { HIDDEN } from "./describe.js";
import { DEPTH } from "./stored.js";

type Obj = avm1.Avm1Object;

/** Where a clip is, in pixels, as Flash's own matrices have it. */
export interface Avm1Matrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
}

/** What a clip or an object was as the snapshot was taken: a copy, which nothing changes later. */
export interface Avm1Snapshot {
  /**
   * The same in every snapshot of one clip or object, and no other's: a
   * clip removed and made again has another, one a movie is loaded into
   * keeps its own.
   */
  readonly id: number;
  /** Its path as ActionScript has it, "_level0.hero"; null for an object that is no clip, as what follows to `values` is. */
  readonly path: string | null;
  /** The `id` of the clip it is in, null for a level's. */
  readonly parent: number | null;
  /** getDepth()'s. */
  readonly depth: number | null;
  /** A clip's `_currentframe`, null for a button or a text field too. */
  readonly frame: number | null;
  /** In its parent. */
  readonly matrix: Avm1Matrix | null;
  /** On the stage, as localToGlobal() has it. */
  readonly worldMatrix: Avm1Matrix | null;
  /** Its variables that hold a string, a number, a boolean, null or undefined, those its class gives it too. */
  readonly values: Readonly<Record<string, avm1.Primitive>>;
  /**
   * Its other variables, whose values are not here, and why: "getter",
   * which was not called, or what `typeof` says it holds, "function",
   * "object" or "movieclip".
   */
  readonly skipped: Readonly<Record<string, string>>;
}

const pixels = ({ a, b, c, d, tx, ty }: TwipsMatrix): Avm1Matrix =>
  Object.freeze({ a, b, c, d, tx: tx / 20, ty: ty / 20 });

const isScript = (value: avm1.Value): boolean => value instanceof avm1.ScriptFunction;

/** The snapshots a test takes of one movie, which these hold nothing of. */
export class Snapshots {
  private readonly ids = new WeakMap<Obj, number>();
  private last = 0;

  take(movie: Avm1, object: Obj): Avm1Snapshot {
    const { display } = object;
    const variables = variablesOf(movie, object);
    const id = this.idOf(object);
    if (!(display instanceof ClipNative)) {
      return Object.freeze({
        id,
        path: null,
        parent: null,
        depth: null,
        frame: null,
        matrix: null,
        worldMatrix: null,
        ...variables,
      });
    }

    const { target } = display;
    const level = movie.levels.levelOf(target);
    const parent = level === null ? (target.parent?.avm1 ?? null) : null;
    // Level 0's clip has no depth of the timeline's, and 0 to scripts, less their bias.
    const depth = target.depth ?? (level === 0 ? 0 : null);
    let frame: number | null = null;
    if (target instanceof MovieClip) {
      frame = target.timeline === EMPTY_TIMELINE ? 0 : target.currentFrame;
    }

    return Object.freeze({
      id,
      path: movie.levels.pathOf(target),
      parent: parent && this.idOf(parent),
      depth: depth === null ? null : scriptDepth(depth),
      frame,
      matrix: pixels(twipsMatrix(target.matrix)),
      worldMatrix: pixels(toStageTwips(target, movie.stageOf(target))),
      ...variables,
    });
  }

  private idOf(object: Obj): number {
    let id = this.ids.get(object);
    if (id === undefined) {
      id = ++this.last;
      this.ids.set(object, id);
    }

    return id;
  }
}

/** The variables of `object` and those it inherits, the nearest of each name, but not the player's own. */
function variablesOf(movie: Avm1, object: Obj): Pick<Avm1Snapshot, "values" | "skipped"> {
  const clip = object.display instanceof ClipNative ? object.display.target : null;
  const { version } = movie.swfOf(clip);
  const values: Record<string, avm1.Primitive> = {};
  const skipped: Record<string, string> = {};
  const seen = new Set<string>();
  let o: avm1.Value = object;
  for (let depth = 0; o instanceof avm1.Avm1Object && depth < DEPTH; depth++) {
    // A class of the player's: what is hidden on its prototype is the player's too.
    const constr = depth === 0 ? undefined : o.own("constructor", version)?.value;
    const builtin = constr instanceof avm1.Avm1Function && !isScript(constr);
    for (const p of o.ownProperties()) {
      const key = avm1.caseSensitive(version) ? p.name : avm1.fold(p.name);
      if (HIDDEN.has(key) || seen.has(key) || !avm1.allowed(p.flags, version)) {
        continue;
      }

      seen.add(key);
      if (builtin && p.flags & avm1.DONT_ENUM) {
        continue;
      }

      const { value } = p;
      if (p.get !== null) {
        skipped[p.name] = "getter";
      } else if (value instanceof avm1.Avm1Object) {
        skipped[p.name] = value.typeOf();
      } else {
        values[p.name] = value as avm1.Primitive;
      }
    }

    o = o.protoFor(version);
  }

  return { values: Object.freeze(values), skipped: Object.freeze(skipped) };
}
