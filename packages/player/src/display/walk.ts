// The walks of the display list: the clips and buttons whose frames run,
// kept on each container between changes for the walks that visit them all,
// and a container's children through the timeline masks that clip them.
import type { ButtonObject } from "./buttonobject.js";
import type { Container } from "./container.js";
import { BUTTON, CLIP, type DisplayObject, OTHER } from "./displayobject.js";
import type { MovieClip } from "./movieclip.js";

/**
 * The clips and buttons a walk of them all visits at and under a container,
 * in tree order, parents first (a round of frame scripts that walks
 * everything, the checked build's walk of every clip to advance), the
 * order the walks by marks keep too. A button's states are not in it: they
 * are walked as they are, which a button changes without its parent knowing
 * (`frameChildren`, `scriptChildren`).
 */
export interface WalkList {
  items: DisplayObject[];
  /** Whether it is what is under its container now; once not, its array is made again in. */
  current: boolean;
}

/** The shortest list a container keeps for itself; a shorter one its parent's making walks again. */
const KEPT_WALK = 32;

/**
 * Those a walk of them all visits at and under `root`, as WalkList lays
 * them out: kept on each container till a clip or a container comes or goes
 * under it (Container.relist), so that such a walk visits the clips alone,
 * not every object with children. Made again in the array it had. The
 * frame's own walks go by marks (display/advance.ts, scripting/frame-scripts.ts' queueDue)
 * and make none.
 */
export function walkList(root: Container): WalkList {
  let list = root.walk;
  if (list?.current) {
    return list;
  }

  list ??= { items: [], current: false };
  const length = listInto(root, list, 0, false);
  // Cut to length, which keeps the array's room unless far shorter: a length of 0 would not.
  list.items.length = length;
  list.current = true;
  root.walk = list;
  return list;
}

/**
 * `c` and those under it written to `list` from index `at`, each
 * container's kept list copied where it has one; `c`'s own kept too where
 * `keep`, and long enough. Returns the index after the last written.
 */
function listInto(c: Container, list: WalkList, at: number, keep = true): number {
  // AS3 sees a loaded AVM1 movie as one opaque object; its VM owns the frame walk.
  if (c.avm1Root) {
    return at;
  }

  const { items } = list;
  const start = at;
  let n = at;
  if (c.kind === CLIP) {
    items[n++] = c;
  }

  const children = c.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.kind === BUTTON) {
      items[n++] = child;
      continue;
    }

    if (child.kind === OTHER && child.frameChildren.length === 0) {
      continue;
    }

    const kept = (child as Container).walk;
    if (!kept?.current) {
      n = listInto(child as Container, list, n);
      continue;
    }

    const keptItems = kept.items;
    for (let k = 0; k < keptItems.length; k++) {
      items[n++] = keptItems[k];
    }
  }

  // Long enough, kept for the next list made above it, which then copies it.
  const length = n - start;
  if (keep && length >= KEPT_WALK) {
    let own = c.walk;
    if (!own) {
      own = { items: [], current: false };
      c.walk = own;
    }

    const ownItems = own.items;
    for (let k = 0; k < length; k++) {
      ownItems[k] = items[start + k];
    }

    ownItems.length = length;
    own.current = true;
  }

  return n;
}

/**
 * The display objects whose frame scripts a display object's run: those
 * whose frames its frames run, but a button's first, in a SWF after 9, up,
 * over, down, then hit test, as Flash runs them while the button is made.
 * That order is had once: `peeked`, where given, keeps the buttons that had
 * it in place of taking their flag off, for a walk that changes nothing.
 */
export function scriptChildren(
  d: DisplayObject,
  peeked: Set<DisplayObject> | null = null,
): readonly DisplayObject[] {
  if (d.kind === BUTTON && (d as ButtonObject).firstScripts && !peeked?.has(d)) {
    const b = d as ButtonObject;
    if (peeked) {
      peeked.add(b);
    } else {
      b.firstScripts = false;
    }

    return [b.upState, b.overState, b.downState, b.hitTestState].filter(
      (o, i, all): o is DisplayObject => o !== null && all.indexOf(o) === i && !o.encloses(b),
    );
  }

  return d.kind === BUTTON ? (d as ButtonObject).playingStates() : d.frameChildren;
}

/** Neither `o` nor a clip under it is fresh any more (MovieClip.fresh). */
export function notFresh(o: DisplayObject): void {
  if (o.kind === CLIP) {
    (o as MovieClip).fresh = false;
  }

  const children = o.kind === BUTTON ? (o as ButtonObject).playingStates() : o.frameChildren;
  for (let i = 0; i < children.length; i++) {
    notFresh(children[i]);
  }
}

/**
 * Each clip at and under `o` sits out the advance of frame `frames`
 * (MovieClip.skipsAfter), or, once the advances have come to the clip
 * `turn`, the one after it where its own turn has been.
 */
export function sitOut(o: DisplayObject, frames: number, turn: MovieClip | null = null): void {
  if (o.kind === CLIP) {
    const clip = o as MovieClip;
    const passed = turn !== null && clip.madeAt >= turn.madeAt;
    clip.skipsAfter = passed ? frames + 1 : frames;
  }

  const children = o.kind === BUTTON ? (o as ButtonObject).playingStates() : o.frameChildren;
  for (let i = 0; i < children.length; i++) {
    sitOut(children[i], frames, turn);
  }
}

/**
 * A walk of a container's children in render order, for the timeline
 * masks that clip each: a mask clips the children after it until one
 * placed deeper than its clip depth; one a script put among them has no
 * depth and ends nothing. A class, not a generator: the renderer walks
 * every child each time a container's children change.
 */
export class Clips {
  /** The masks open, outermost first. */
  readonly masks: DisplayObject[] = [];

  /** The next child: how many of `masks`, from the first, clip it; it clips those after it, if a mask. */
  enter(child: DisplayObject): number {
    const depth = child.depth;
    const masks = this.masks;
    while (depth !== null && masks.length > 0 && masks[masks.length - 1].clipDepth < depth) {
      masks.pop();
    }

    const n = masks.length;
    if (child.clipDepth > 0) {
      masks.push(child);
    }

    return n;
  }
}
