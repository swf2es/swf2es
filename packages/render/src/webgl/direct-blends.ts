// Layers of one fill drawn straight onto what is below them in their blend modes, with no layer
// made, resolved and composited: which may be, and the copies of what is below that those after one
// another share (backdrops.ts).
import type { GlState } from "@swf2es/context3d/device";
import { type Commands, holdsOneEntry } from "../commands.js";
import { readsBelow, type SceneList } from "../scene.js";
import { Backdrops } from "./backdrops.js";
import type { Compositor } from "./composite.js";
import type { Draws, Masks } from "./draws.js";
import type { Open } from "./targets.js";

/** Draws a frame's layers straight where it may (blendDirect), told as each frame begins. */
export class DirectBlends {
  /** A layer's rectangle, as blendDirect reads it. */
  private readonly rect = { x: 0, y: 0, width: 0, height: 0 };
  /** The blends drawn direct that share the copy of what is below made last (shareCopy). */
  private readonly backdrops = new Backdrops();
  /**
   * The blends drawn direct that shareCopy's look-ahead found, from command
   * `aheadFrom` to before `aheadTo`, one every three commands: where each
   * lies on its target (Compositor.cover), four numbers each in aheadPlaces
   * (x and y in its framebuffer, width and height, of no size off it). As
   * nothing draws between them but they, blendDirect takes these rather
   * than finding them again. This frame's commands alone (execute).
   */
  private aheadFrom = 0;
  private aheadTo = 0;
  private readonly aheadPlaces: number[] = [];

  constructor(
    private readonly state: GlState,
    private readonly draws: Draws,
    private readonly compositor: Compositor,
  ) {}

  /** A frame begun: the last one's copy is not shared, nor what was found ahead in it taken. */
  begin(): void {
    this.backdrops.begin(false);
    this.aheadFrom = 0;
    this.aheadTo = 0;
  }

  /**
   * The layer pushed at command `k` drawn straight onto the target below,
   * `under`, where the masks pushed on it let it be, if it may: unfiltered,
   * not grouped (SceneList.groups) and not kept, one run of a flat geometry
   * alone (Draws.blendable) drawn normally in it, and a mode (blendsDirect)
   * whose blend of the fill pixel by pixel, its edges covering the pixels
   * in part, is that of the layer's pixels covered alike, as each is linear
   * in what covers it (add short of its sums' clamp); its colour on the
   * quad's. Where fills of one shape meet inside a pixel, each blended by
   * what it covers there is as adl blends them, not the pixel they make
   * together, which a layer would blend. A layer and its resolve and
   * composite left out, what reads what is below copies it as the composite
   * would, or shares the copy made for one drawn direct before it
   * (shareCopy). Whether it was.
   */
  blendDirect(commands: Commands, k: number, scene: SceneList, under: Open, masks: Masks): boolean {
    const ahead = k - this.aheadFrom;
    const known = k < this.aheadTo && ahead >= 0 && ahead % 3 === 0;
    if (!known && !this.drawsDirect(commands, k, scene)) {
      return false;
    }

    const ops = commands.ops;
    const pop = k * 4 + 8;
    const mode = ops[pop + 1];
    const below = ops[k * 4 + 3] >> 1;
    const compositor = this.compositor;
    let fx: number;
    let fy: number;
    let width: number;
    let height: number;
    if (known) {
      const places = this.aheadPlaces;
      const at = (ahead / 3) * 4;
      fx = places[at];
      fy = places[at + 1];
      width = places[at + 2];
      height = places[at + 3];
    } else {
      const place = compositor.place;
      compositor.cover(this.rectAt(commands, k), under);
      fx = place.fx;
      fy = place.fy;
      width = place.width;
      height = place.height;
    }

    if (!(width > 0 && height > 0)) {
      return true;
    }

    // Drawn into already, as a kept output is composited (COMPOSITE); a copy of what is below
    // binds its framebuffer back.
    const reads = readsBelow(mode, under.opaque, below);
    let box = -1;
    if (reads) {
      // Shared only while the copy is the last made, which nothing but blends sharing it come
      // between.
      const backdrops = this.backdrops;
      box = backdrops.copy === compositor.copies ? backdrops.boxFor(k) : -1;
      if (box < 0) {
        box = this.shareCopy(commands, k, scene, under, fx, fy, width, height);
      } else {
        compositor.bindBack();
      }
    }

    this.draws.maskBy(masks);
    // Kept to the layer's rectangle, as the composite is, past which nothing below is copied.
    this.state.scissor([fx, fy, width, height]);
    this.draws.drawBlended(
      scene,
      ops[k * 4 + 5],
      mode,
      reads,
      under.fresh,
      below,
      ops[pop + 2],
      reads ? compositor.offsets[box * 2] : 0,
      reads ? compositor.offsets[box * 2 + 1] : 0,
    );
    this.state.scissor(null);
    return true;
  }

  /**
   * Whether the layer pushed at command `k` may be drawn straight onto the
   * target below (blendDirect): unfiltered, not kept, one run of a flat
   * geometry alone drawn normally in it, in a mode that blendsDirect.
   */
  private drawsDirect(commands: Commands, k: number, scene: SceneList): boolean {
    return holdsOneEntry(commands, k) && this.draws.blendable(scene, commands.ops[k * 4 + 5]);
  }

  /** The rectangle of the layer pushed at command `k`, into rect. */
  private rectAt(
    commands: Commands,
    k: number,
  ): { x: number; y: number; width: number; height: number } {
    const p = commands.params;
    const from = commands.ops[k * 4 + 1];
    const rect = this.rect;
    rect.x = p[from];
    rect.y = p[from + 1];
    rect.width = p[from + 2];
    rect.height = p[from + 3];
    return rect;
  }

  /**
   * What is below the blend drawn direct at command `k`, which reads it and
   * lies at `fx`, `fy`, `width` by `height` of its target's framebuffer,
   * copied once for it and for the blends drawn direct right after it that
   * may share the copy (Backdrops): the box that holds its rectangle. What
   * the look-ahead finds of those blends is kept for them (aheadPlaces).
   */
  private shareCopy(
    commands: Commands,
    k: number,
    scene: SceneList,
    under: Open,
    fx: number,
    fy: number,
    width: number,
    height: number,
  ): number {
    const compositor = this.compositor;
    const backdrops = this.backdrops;
    const place = compositor.place;
    const places = this.aheadPlaces;
    backdrops.begin(compositor.copiesWhereLying(under));
    // Drawn direct and placed already (blendDirect), and the first offered always takes the copy.
    backdrops.offer(k, fx, fy, width, height, true);
    places[0] = fx;
    places[1] = fy;
    places[2] = width;
    places[3] = height;
    let n = 1;

    for (let j = k + 3; j < commands.length && this.drawsDirect(commands, j, scene); j += 3) {
      const lies = compositor.cover(this.rectAt(commands, j), under);
      const at = n++ * 4;
      places[at] = place.fx;
      places[at + 1] = place.fy;
      places[at + 2] = place.width;
      places[at + 3] = place.height;
      if (
        lies &&
        !backdrops.offer(
          j,
          place.fx,
          place.fy,
          place.width,
          place.height,
          readsBelow(commands.ops[j * 4 + 9], under.opaque, commands.ops[j * 4 + 3] >> 1),
        )
      ) {
        break;
      }
    }

    this.aheadFrom = k;
    this.aheadTo = k + n * 3;
    compositor.copyBoxes(under, backdrops.boxes, backdrops.boxCount);
    backdrops.copy = compositor.copies;
    return backdrops.boxFor(k);
  }
}
