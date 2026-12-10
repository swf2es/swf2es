// The test page's drawer of BitmapData's draws of display objects: the
// drawer a run draws with, wrapped to count its draws, so that run.ts can
// tell which cases draw (CHECK_CASES); and under ?drawer=check
// (docs/cpu-raster.md, section 5) each draw drawn by the CPU's drawer too,
// its pixels compared with the GPU's by the image tests' rule (compare.ts)
// and the GPU's kept, so that a case plays and draws as it does without the
// flag while every draw the CPU takes is held to the GPU's.
// Free of the DOM and of node, so that node's tests can drive it with
// drawers of their own (check-drawer.test.ts).
import type { Drawer } from "@swf2es/player";
import { compareImages } from "./compare.ts";

/**
 * How far a channel of a CPU draw may be from the GPU's, by section 5's
 * table: 0 for solid fills and lines, colour transforms, and bitmap fills
 * nearest and smoothed, which is all the CPU draws yet (smoothed ones were
 * given 1 to begin with, and measured at 0 on SwiftShader, whose sampler
 * the kernel follows). Later slices pick by what a draw uses (blend
 * layers, filters), as the table does.
 */
export const TOLERANCE = 0;

/**
 * How far a channel of a CPU draw with filtered layers whose chains ran
 * (FILTER, HOLD) may be from the GPU's, and how many of its channels may be
 * further, a share of the filtered layers' pixels (section 5's table): set
 * from what SwiftShader measures, past the 1 a channel and 1 in 1,000 aimed
 * at. The cases' furthest channel is 3 (filters-draw-quality's inner glows,
 * bevels and gradient filters: the GPU's float formulas against adl's
 * integer steps, which the CPU follows and comes closer to Flash by);
 * tests/player/raster-filters.ts's random draws of one filter put 3.5 in
 * 1,000 channels past 3.
 */
export const FILTERED_TOLERANCE = 3;
export const FILTERED_OUTLIERS = 4 / 1000;

/** How many mismatches of a run keep both drawers' pixels, for a failure to show them. */
const KEPT = 3;

/** The most pixels a mismatch keeps of each drawer's draw: larger ones only say their size. */
export const KEPT_PIXELS = 512 * 512;

type SnapshotArgs = Parameters<Drawer["snapshot"]>;

/** What the CPU's drawer tells of what it left out, as CpuDrawer counts it. */
export interface CpuCounts extends Drawer {
  readonly unsupported: number;
  readonly refused: number;
  /** The pixels of the filtered layers whose chains it ran, of every draw. */
  readonly filteredPixels?: number;
  destroy(): void;
}

/** A draw the two drawers drew apart, its pixels as `Pixels`: words here, bytes past the page. */
export interface DrawMismatch<Pixels = Uint32Array> {
  /** Which draw of the run, from 1, compared or not. */
  draw: number;
  width: number;
  height: number;
  samples: number;
  /** Channels further apart than the tolerance, and the furthest apart. */
  outliers: number;
  maxDifference: number;
  /** The pixels of its filtered layers, and the outliers they allow (FILTERED_OUTLIERS). */
  filteredPixels: number;
  allowed: number;
  /**
   * Both drawers' pixels, premultiplied, for the first few mismatches of no
   * more than KEPT_PIXELS: ARGB words here.
   */
  gpu?: Pixels;
  cpu?: Pixels;
}

/** What a run's draws came to. */
export interface DrawChecks<Pixels = Uint32Array> {
  /** Draws asked of the drawer, a display object drawn into a bitmap each, compared or not. */
  draws: number;
  /** Draws both drew and compared. */
  compared: number;
  /** Draws the CPU left something out of (CpuDrawer's `unsupported`), not compared. */
  unsupported: number;
  /** Draws the CPU refused as too large, or its kernel could not take, not compared. */
  refused: number;
  mismatches: DrawMismatch<Pixels>[];
  /** What the compared draws with filtered layers came to, mismatched or not. */
  filtered: FilteredChecks;
}

/** The compared draws with filtered layers: the measurement FILTERED_TOLERANCE is set from. */
export interface FilteredChecks {
  draws: number;
  /** Their filtered layers' pixels, and their channels past FILTERED_TOLERANCE. */
  pixels: number;
  outliers: number;
  /** The largest share of a draw's filtered pixels its outliers came to, and its furthest channel. */
  share: number;
  maxDifference: number;
}

/** A draw into a store the drawer refused, which the player asks a snapshot of next. */
interface Refused {
  o: SnapshotArgs[0];
  m: SnapshotArgs[1];
  width: number;
  height: number;
  samples: number;
  /** The drawer's snapshot of it, taken to compare, handed back for that snapshot. */
  pixels: Uint32Array | null;
}

/**
 * A drawer that draws with `drawer` and counts its draws; given `cpu`, the
 * CPU's drawer, it draws each draw with that too and compares, the
 * drawer's pixels given back: what `checks` reports. A draw into a store
 * (drawInto) is compared by both drawers' snapshots first, which is what
 * the drawer then composites; refused, the snapshot the player asks for
 * next is the same draw, counted and compared once, the snapshot already
 * taken handed back.
 */
export class CheckingDrawer implements Drawer {
  readonly checks: DrawChecks = {
    draws: 0,
    compared: 0,
    unsupported: 0,
    refused: 0,
    mismatches: [],
    filtered: { draws: 0, pixels: 0, outliers: 0, share: 0, maxDifference: 0 },
  };

  private readonly drawer: Drawer;
  private readonly cpu: CpuCounts | null;
  /** The last draw into a store, if the drawer refused it and no snapshot came since. */
  private pending: Refused | null = null;

  constructor(drawer: Drawer, cpu: CpuCounts | null = null) {
    this.drawer = drawer;
    this.cpu = cpu;
  }

  get displayDraws(): boolean {
    return this.drawer.displayDraws === true;
  }

  snapshot(...args: SnapshotArgs): Uint32Array {
    const pending = this.pending;
    this.pending = null;
    if (pending && sameDraw(pending, args)) {
      return pending.pixels ?? this.drawer.snapshot(...args);
    }

    // Any other draw is a draw of its own, whatever came before it.
    this.checks.draws++;
    const pixels = this.drawer.snapshot(...args);
    this.compare(pixels, args);

    return pixels;
  }

  drawInto(...args: Parameters<Drawer["drawInto"]>): boolean {
    const [store, o, m, x, y, width, height, samples] = args;
    this.pending = null;
    this.checks.draws++;
    // Compared before the drawer draws into the store, which what is drawn may show.
    let pixels: Uint32Array | null = null;
    if (this.cpu) {
      pixels = this.drawer.snapshot(o, m, width, height, samples);
      this.compare(pixels, [o, m, width, height, samples]);
    }

    const drawn = this.drawer.drawInto(store, o, m, x, y, width, height, samples);
    if (!drawn) {
      this.pending = { o, m: { ...m }, width, height, samples, pixels };
    }

    return drawn;
  }

  drawn(...args: Parameters<NonNullable<Drawer["drawn"]>>): void {
    this.drawer.drawn?.(...args);
  }

  frame(): void {
    this.drawer.frame?.();
    this.cpu?.frame?.();
  }

  /** `pixels`, the drawer's of a draw, against the CPU's of the same draw, if it checks. */
  private compare(pixels: Uint32Array, args: SnapshotArgs): void {
    const cpu = this.cpu;
    if (!cpu) {
      return;
    }

    const checks = this.checks;
    const unsupported = cpu.unsupported;
    const refused = cpu.refused;
    const filteredBefore = cpu.filteredPixels ?? 0;
    const theirs = cpu.snapshot(...args);
    const filteredPixels = (cpu.filteredPixels ?? 0) - filteredBefore;
    if (cpu.unsupported !== unsupported) {
      checks.unsupported++;
      return;
    }

    if (cpu.refused !== refused) {
      checks.refused++;
      return;
    }

    checks.compared++;
    const [, , width, height, samples] = args;
    // ARGB words compared as bytes: each channel against its own, whatever their order.
    const d = compareImages(
      { width, height, data: new Uint8Array(theirs.buffer, theirs.byteOffset, theirs.byteLength) },
      { width, height, data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) },
      filteredPixels > 0 ? FILTERED_TOLERANCE : TOLERANCE,
    );
    const allowed = Math.floor(filteredPixels * FILTERED_OUTLIERS);
    if (filteredPixels > 0) {
      const filtered = checks.filtered;
      filtered.draws++;
      filtered.pixels += filteredPixels;
      filtered.outliers += d.outliers;
      filtered.share = Math.max(filtered.share, d.outliers / filteredPixels);
      filtered.maxDifference = Math.max(filtered.maxDifference, d.maxDifference);
    }

    if (d.outliers <= allowed) {
      return;
    }

    const keeping = checks.mismatches.filter((mismatch) => mismatch.gpu).length;
    const kept = keeping < KEPT && width * height <= KEPT_PIXELS;
    checks.mismatches.push({
      draw: checks.draws,
      width,
      height,
      samples,
      outliers: d.outliers,
      maxDifference: d.maxDifference,
      filteredPixels,
      allowed,
      ...(kept ? { gpu: pixels.slice(), cpu: theirs.slice() } : {}),
    });
  }
}

/** Whether `args` ask for the draw `refused` names: the same object, matrix, size and samples. */
function sameDraw(refused: Refused, [o, m, width, height, samples]: SnapshotArgs): boolean {
  const r = refused.m;
  return (
    refused.o === o &&
    refused.width === width &&
    refused.height === height &&
    refused.samples === samples &&
    r.a === m.a &&
    r.b === m.b &&
    r.c === m.c &&
    r.d === m.d &&
    r.tx === m.tx &&
    r.ty === m.ty
  );
}
