// The test page's checking drawer (?drawer=check, docs/cpu-raster.md,
// section 5): BitmapData's draws of display objects drawn by both the GPU's
// drawer and the CPU's, their pixels compared by the image tests' rule
// (compare.ts), and the GPU's kept, so that a case plays and draws as it
// does without the flag while every draw the CPU takes is held to the GPU's.
// Free of the DOM and of node, so that node's tests can drive it with
// drawers of their own (check-drawer.test.ts).
import type { Drawer } from "@swf2es/player";
import { compareImages } from "./compare.ts";

/**
 * How far a channel of a CPU draw may be from the GPU's, by section 5's
 * table: 0 for solid fills and lines, and colour transforms, which is all
 * the CPU draws yet. Later slices pick by what a draw uses (bitmap fills,
 * blend layers, filters), as the table does.
 */
export const TOLERANCE = 0;

/** How many mismatches keep both drawers' pixels, for a failure to show them. */
const KEPT = 3;

/** What the CPU's drawer tells of what it left out, as CpuDrawer counts it. */
export interface CountingDrawer extends Drawer {
  readonly unsupported: number;
  readonly refused: number;
  destroy(): void;
}

/** A draw the two drawers drew apart. */
export interface DrawMismatch {
  /** Which draw of the run, from 1, compared or not. */
  draw: number;
  width: number;
  height: number;
  samples: number;
  /** Channels further apart than the tolerance, and the furthest apart. */
  outliers: number;
  maxDifference: number;
  /** Both drawers' pixels, premultiplied ARGB, for the first few mismatches. */
  gpu?: Uint32Array;
  cpu?: Uint32Array;
}

/** What a run's draws came to. */
export interface DrawChecks {
  /** Draws asked of the drawer, compared or not. */
  draws: number;
  /** Draws both drew and compared. */
  compared: number;
  /** Draws the CPU left something out of (CpuDrawer's `unsupported`), not compared. */
  unsupported: number;
  /** Draws the CPU refused as too large, or its kernel could not take, not compared. */
  refused: number;
  mismatches: DrawMismatch[];
}

/**
 * A drawer that draws with `gpu` and gives back its pixels, and draws each
 * draw with `cpu` too and compares: what `checks` reports. A draw into a
 * store on the GPU (drawInto) is compared by both drawers' snapshots of it
 * first, which is what the GPU then composites; one the GPU leaves to a
 * snapshot is compared once, as that snapshot.
 */
export class CheckingDrawer implements Drawer {
  readonly checks: DrawChecks = {
    draws: 0,
    compared: 0,
    unsupported: 0,
    refused: 0,
    mismatches: [],
  };

  private readonly gpu: Drawer;
  private readonly cpu: CountingDrawer;
  /** Whether the next snapshot is the one drawInto has compared already, which it handed back. */
  private comparedNext = false;

  constructor(gpu: Drawer, cpu: CountingDrawer) {
    this.gpu = gpu;
    this.cpu = cpu;
  }

  get displayDraws(): boolean {
    return this.gpu.displayDraws === true;
  }

  snapshot(...args: Parameters<Drawer["snapshot"]>): Uint32Array {
    const pixels = this.gpu.snapshot(...args);
    if (this.comparedNext) {
      this.comparedNext = false;
    } else {
      this.compare(pixels, ...args);
    }

    return pixels;
  }

  drawInto(...args: Parameters<Drawer["drawInto"]>): boolean {
    const [store, o, m, x, y, width, height, samples] = args;
    // Compared before the GPU draws into the store, which what is drawn may show.
    this.compare(this.gpu.snapshot(o, m, width, height, samples), o, m, width, height, samples);
    const drawn = this.gpu.drawInto(store, o, m, x, y, width, height, samples);
    // Refused, the player asks for the same snapshot next, compared now.
    this.comparedNext = !drawn;
    return drawn;
  }

  drawn(...args: Parameters<NonNullable<Drawer["drawn"]>>): void {
    this.gpu.drawn?.(...args);
  }

  frame(): void {
    this.gpu.frame?.();
    this.cpu.frame?.();
  }

  /** `gpu`, the GPU's pixels of a draw, against the CPU's of the same draw. */
  private compare(gpu: Uint32Array, ...args: Parameters<Drawer["snapshot"]>): void {
    const checks = this.checks;
    const cpu = this.cpu;
    const draw = ++checks.draws;
    const unsupported = cpu.unsupported;
    const refused = cpu.refused;
    const pixels = cpu.snapshot(...args);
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
      { width, height, data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) },
      { width, height, data: new Uint8Array(gpu.buffer, gpu.byteOffset, gpu.byteLength) },
      TOLERANCE,
    );
    if (d.outliers === 0) {
      return;
    }

    const kept = checks.mismatches.length < KEPT;
    checks.mismatches.push({
      draw,
      width,
      height,
      samples,
      outliers: d.outliers,
      maxDifference: d.maxDifference,
      ...(kept ? { gpu: gpu.slice(), cpu: pixels.slice() } : {}),
    });
  }
}
