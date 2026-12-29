// What a shape test asks with: its point, as the sample of a pixel that
// Flash tests, in the root's space (Probe), and for a script's test in the
// picture last drawn as well as in what is there now (Asked); and whether an
// object is where any test meets it (underRoot, standing).
import type { Matrix } from "@swf2es/format";
import type { DisplayObject } from "./display.js";
import { apply, invert, toStage } from "./geometry.js";
import { drawnToStage, NEW, pictures, sincePicture } from "./picture.js";

/** The point a shape test asks of, in the root's space: masks are found from it. */
export interface Probe {
  x: number;
  y: number;
  /** The point whose pixel's sample it is, and the samples a side: a text field's box is asked of them. */
  px: number;
  py: number;
  samples: number;
  root: DisplayObject | null;
  /**
   * The script's test it is of; null for the pointer's own pick, which
   * finds things where they are, and of a blending MorphShape the last
   * blend, as Flash's pointer does.
   */
  asked: Asked | null;
}

/**
 * A script's shape test. Flash asks it of the picture it last drew, not of
 * where things have been put since, and finds of each object only what is
 * in the box around where it is by now, on the stage's axes: one moved by
 * 5 is hit where it was but for its first 5, one moved by its width
 * nowhere, until the next frame is drawn (the `hit-drawn` and
 * `avm1-hit-drawn` cases). What is in no picture is tested where it is.
 */
interface Asked {
  /** The probe into the picture, in the root's space as it was drawn. */
  drawn: Probe;
  /** The same into what is there now, for what is in no picture. */
  now: Probe;
  /** The point's pixel, for the boxes, and how many samples a side it is drawn with. */
  x: number;
  y: number;
  samples: number;
  /** The container a getObjectsUnderPoint is of, above which nothing clips; null for another test. */
  top: DisplayObject | null;
}

/** The one test asked at a time: scripts ask thousands a frame, and none runs within one. */
export const asked: Asked = {
  drawn: { x: 0, y: 0, px: 0, py: 0, samples: 4, root: null, asked: null },
  now: { x: 0, y: 0, px: 0, py: 0, samples: 4, root: null, asked: null },
  x: 0,
  y: 0,
  samples: 4,
  top: null,
};
asked.drawn.asked = asked;
asked.now.asked = asked;

/** A script is to test by its shape what is at the pixel (x, y) of `root`'s space, which answer does. */
export function ask(x: number, y: number, root: DisplayObject | null, quality: string): void {
  const { now, drawn } = asked;
  const inset = insetOf(quality);
  now.x = x - inset - NUDGE;
  now.y = y + inset;
  now.px = x;
  now.py = y;
  now.samples = samplesOf(quality);
  now.root = root;
  drawn.x = now.x;
  drawn.y = now.y;
  drawn.px = x;
  drawn.py = y;
  drawn.samples = now.samples;
  drawn.root = root;
  asked.x = x;
  asked.y = y;
  asked.samples = now.samples;
  asked.top = null;
}

/**
 * How far left of its sample a probe is put, in pixels: a diagonal at 45
 * degrees between whole points passes through the sample itself, and Flash
 * finds the sample left of it (displayobject_hittestpoint_boundary).
 */
const NUDGE = 1 / 1024;

/**
 * The probe of a shape test at (x, y). Flash tests one of the samples it
 * draws a pixel's edges with, 4 a side at high quality and best, 2 at medium
 * and 1 at low: of the pixel left of the point and below it, the sample
 * nearest the point. So a point on a shape's top or right edge hits, one on
 * its left or bottom edge does not (the hit-edges cases, and Flash Player
 * 32's pointer).
 */
export function probeAt(x: number, y: number, root: DisplayObject | null, quality: string): Probe {
  const inset = insetOf(quality);
  return {
    x: x - inset - NUDGE,
    y: y + inset,
    px: x,
    py: y,
    samples: samplesOf(quality),
    root,
    asked: null,
  };
}

/** Half a sample's side at `quality`. */
function insetOf(quality: string): number {
  return 0.5 / samplesOf(quality);
}

/** How many samples a side a pixel has at `quality`. */
function samplesOf(quality: string): number {
  return quality === "LOW" ? 1 : quality === "MEDIUM" ? 2 : 4;
}

/** The probe a script asks `d` with, where it asks of `d`'s place alone: into the picture, or into what is there now. */
export function probeFor(d: DisplayObject, probe: Probe): Probe {
  return probe.asked === null ? probe : sincePicture(d) === NEW ? asked.now : asked.drawn;
}

/** Whether `probe` is a script's into the picture last drawn. */
export function intoPicture(probe: Probe): boolean {
  return probe === asked.drawn;
}

/** `probe` in `d`'s own space, as `d` was drawn for one into the picture; null where there is no way there. */
export function locally(d: DisplayObject, probe: Probe): [number, number] | null {
  const toLocal = invert(toProbed(d, probe));
  return toLocal && apply(toLocal, probe.x, probe.y);
}

/** Where `d` is in the space `probe` is in, as it was drawn for one into the picture. */
export function toProbed(d: DisplayObject, probe: Probe): Matrix {
  return intoPicture(probe) ? drawnToStage(d, probe.root) : toStage(d, probe.root);
}

/** Under no SWF's root, or a mask or in one: no shape test meets it. */
export const NOWHERE = 0;
/** As stoodStill has it. */
export const STILL = 1;
const STIRRED = 2;

/** underRoot, withinMask and stoodStill of `d` in one walk, for the scripts that test thousands a frame. */
export function standing(d: DisplayObject, root: DisplayObject | null): number {
  const { drawnAt, lostAt } = pictures;
  let still = lostAt <= drawnAt;
  let within = root === null;
  let under = false;
  for (let p: DisplayObject | null = d; p; p = p.parent) {
    if (p.maskOf !== null || p.clipDepth > 0) {
      return NOWHERE;
    }

    if (p.movedAt > drawnAt) {
      still = false;
    }

    if (!under && (p.loaderInfo || p.avm1Root)) {
      under = true;
    }

    if (p === root) {
      within = true;
    }
  }

  return under ? (still && within ? STILL : STIRRED) : NOWHERE;
}

/** Whether a SWF's root, the main one's or a loaded one's, is `d` or above it. */
export function underRoot(d: DisplayObject): boolean {
  for (let o: DisplayObject | null = d; o; o = o.parent) {
    if (o.loaderInfo || o.avm1Root) {
      return true;
    }
  }

  return false;
}
