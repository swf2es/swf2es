// What a SWF's shape covers, and is hit by, as a mask. Drawn, each fill is
// filled by parity on its own. A mask is one sum: Flash adds up every edge
// that has a fill beside it, once and in the direction it is drawn,
// whichever side and whichever fill, and covers where the sum is not 0. So
// a hole wound as what is around it is covered, and a contour with one fill
// on both sides, which draws nothing, covers what it holds. Hits go by the
// edges with a fill on one side alone. A shape that a timeline places as a
// mask layer by itself, in no sprite, is filled by parity, as drawn, but its
// fills as one.
//
// Flash sums along the lines of the screen. Edges that do not join into
// contours drawn one way, as two fills' that share a side, never sum to 0
// again past the last of them: such a mask covers on to the right without
// end, and is hit on to the left (Flash Player 32, however it is turned).
//
// Made only as a shape first masks.
import type { Matrix, Shape } from "@swf2es/format";
import {
  LINE,
  type MaskEdges,
  maskContours,
  type Path,
  type ShapeLayer,
  type Winding,
} from "./shapes.js";
import { moveLast } from "./value-lists.js";

const WHITE = { type: "solid" as const, color: 0xffffffff };

/** How far on the screen, in pixels, what does not join is taken: past any bitmap or window. */
const FAR = 16384;

/** How many ways far off a shape is kept closed by, as one drawn at a few turns is each frame. */
const TURNS_KEPT = 4;

/** The edges of one kind joined: `open` those that do not come back to where they start. */
interface Joined {
  closed: Path[];
  open: Path[];
}

/** What was made of open edges closed far off by (x, y), in the shape's space. */
interface Far<T> {
  x: number;
  y: number;
  made: T;
}

/** The linear transform a mask is seen through. */
type Through = Pick<Matrix, "a" | "b" | "c" | "d">;

/** Where a mask's shape is read from: its tag, or a morph's blend. */
export interface MaskSource {
  read(): Shape;
  /** Told as contours read of it are used, which `release` lets go of. */
  used(): void;
}

export class ShapeMask {
  private readonly joined = new Map<MaskEdges, Joined>();
  private aloneLayer: ShapeLayer | null = null;
  /** The layer of what joins, and whether all does, known from the first reading on. */
  private summedLayer: ShapeLayer | null = null;
  private joins = true;
  private hitsWithin = false;
  private readonly leaks: Far<ShapeLayer>[] = [];
  private readonly struck: Far<Path[]>[] = [];

  constructor(private readonly source: MaskSource) {}

  /** What it covers as a timeline's mask layer by itself, filled by its own rule and not a mask's. */
  alone(): ShapeLayer {
    if (!this.aloneLayer) {
      const { closed, open } = this.edges("outline");
      const none = closed.length === 0 && open.length === 0;
      this.aloneLayer = none
        ? NOTHING
        : layerOf(this.source.read().nonZero ? "nonZero" : "evenOdd", () => {
            const edges = this.edges("outline");
            return edges.closed.concat(edges.open);
          });
    }

    return this.aloneLayer;
  }

  /** What it covers as any other mask, or as part of one, seen on the screen through `m`. */
  summed(m: Through): ShapeLayer {
    if (!this.summedLayer) {
      const { closed, open } = this.edges("filled");
      this.joins = open.length === 0;
      this.summedLayer =
        closed.length === 0 ? NOTHING : layerOf("nonZero", () => this.edges("filled").closed);
    }

    return this.joins
      ? this.summedLayer
      : farFrom(this.leaks, m, 1, (x, y) =>
          layerOf("nonZero", () => closedBy(this.edges("filled"), x, y)),
        );
  }

  /**
   * The contours whose turns about a point, summed, say whether it is hit.
   * `through` gives what they are seen on the screen through, asked for
   * only where some do not join.
   */
  hits(through: () => Through): Path[] {
    const edges = this.edges("bounding");
    this.hitsWithin = edges.open.length === 0;
    return this.hitsWithin
      ? edges.closed
      : farFrom(this.struck, through(), -1, (x, y) => closedBy(edges, x, y));
  }

  /** Whether it is known to be hit nowhere but in the box around its edges, as where all join. */
  get bounded(): boolean {
    return this.hitsWithin;
  }

  /** Its contours let go of, read again when next asked for; its layers stay, and what is made of them. */
  release(): void {
    this.joined.clear();
    this.struck.length = 0;
  }

  private edges(kind: MaskEdges): Joined {
    this.source.used();
    let joined = this.joined.get(kind);
    if (!joined) {
      joined = { closed: [], open: [] };
      for (const path of maskContours(this.source.read(), kind)) {
        const end = path.length - 2;
        const back = path[end] === path[1] && path[end + 1] === path[2];
        (back ? joined.closed : joined.open).push(path);
      }

      this.joined.set(kind, joined);
    }

    return joined;
  }
}

const NOTHING: ShapeLayer = { fills: [], strokes: [] };

/** A layer of one fill, its contours asked for as they are tessellated. */
function layerOf(winding: Winding, contours: () => Path[]): ShapeLayer {
  const fill = {
    fill: WHITE,
    winding,
    get contours() {
      return contours();
    },
  };
  return { fills: [fill], strokes: [] };
}

/**
 * What `make` makes of the way from the shape to far off on the screen, to
 * its right or, `side` being -1, its left: kept in `kept` for the few ways
 * asked for last. How far is a power of two in the shape's space, so that
 * one that only moves, grows or shrinks is seldom made again.
 */
function farFrom<T>(
  kept: Far<T>[],
  { a, b, c, d }: Through,
  side: number,
  make: (x: number, y: number) => T,
): T {
  // A pixel's way across the screen, in the shape's space; none through what flattens the plane.
  const det = a * d - b * c;
  const px = det === 0 ? 0 : (side * d) / det;
  const py = det === 0 ? 0 : (-side * b) / det;
  const pixel = Math.hypot(px, py);
  const far = pixel === 0 ? 0 : 2 ** Math.ceil(Math.log2(pixel * FAR)) / pixel;
  const x = px * far;
  const y = py * far;
  const at = kept.findIndex((one) => one.x === x && one.y === y);
  if (at >= 0) {
    return moveLast(kept, at).made;
  }

  if (kept.length === TURNS_KEPT) {
    kept.shift();
  }

  const made = make(x, y);
  kept.push({ x, y, made });
  return made;
}

/** The contours of `edges`, those open closed by way of (x, y) from both their ends. */
function closedBy(edges: Joined, x: number, y: number): Path[] {
  const far = edges.open.map((path) => {
    const [, startX, startY] = path;
    const endX = path[path.length - 2];
    const endY = path[path.length - 1];
    return path.concat(
      [LINE, endX + x, endY + y],
      [LINE, startX + x, startY + y],
      [LINE, startX, startY],
    );
  });
  return edges.closed.concat(far);
}
