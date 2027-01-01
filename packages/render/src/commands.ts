import { blendsDirect, NORMAL } from "./scene.js";

/** Clear the target to a colour: params red, green, blue, alpha. */
export const CLEAR = 1;
/**
 * Draw the scene list's entries from `a`, `b` of them: under blend mode `c`, NORMAL or ERASE, or on
 * an opaque target (SceneList.draw) MULTIPLY, SCREEN or ADD, which last may have NORMAL ones among
 * them. A backend that does not draw the last three refuses them.
 */
export const RUN = 2;
/**
 * A mask: entries from `a`, `b` of them, drawn into the stencil, where what
 * follows is drawn; and taken out again, the same entries, once it is.
 */
export const STENCIL_PUSH = 3;
export const STENCIL_POP = 4;
/**
 * The most masks a backend counts within one another on a target, a
 * stencil's eight bits: one pushed past them is left out, and its pop with
 * it, so that what lies in it is drawn within the masks before it alone.
 */
export const STENCIL_MOST = 255;
/**
 * A layer begun, drawn into a target of its own over the rectangle of the
 * target whose x, y, width and height are params from `a`, `b` LAYER_FILTERED
 * where filters will read it past that rectangle, which is then clear too,
 * with LAYER_SOLID where it is the bitmap of its filters (SceneList.solids), 2
 * where it is drawn as a layer whatever it holds (SceneList.groups); and
 * composited onto the one below in blend mode `a`, coloured by row `b`
 * (or -1), its output kept as kept output `c` (Keeps), or not (-1). The
 * push's `c` has 1 where it is drawn for its blend mode alone
 * (SceneList.fresh), and above that bit how it reads what is below it in a
 * layer so drawn (SceneList.below).
 */
export const LAYER_PUSH = 5;
export const LAYER_POP = 6;
/** LAYER_PUSH's `b` for a filtered layer, and the bit added for one that is its filters' bitmap. */
export const LAYER_FILTERED = 1;
export const LAYER_SOLID = 4;
/** The filters of chain `a` of the frame's filter list run over the layer drawn into, in turn. */
export const FILTER = 7;
/**
 * A kept output (Keeps) composited again onto the target drawn into, in
 * blend mode `b` (modeWithBelow), coloured by row `c` (or -1): its rectangle's x, y, width
 * and height, then its id, are params from `a`.
 */
export const COMPOSITE = 8;
/**
 * A filtered layer drawn ahead of the stage (plan), its draws, masks and
 * held layers' composites the operations between: begun over the
 * rectangle of params from `a`, its output held as held output `b`, at
 * level `c`, one past the deepest held layer in it; ended with chain `a`
 * of the frame's filters run over it, held output `b`. Held layers come
 * before the stage's CLEAR, a level's after those it holds, and the
 * backend draws a level's side by side, their passes too.
 */
export const HOLD_PUSH = 9;
export const HOLD_POP = 10;
/**
 * Held output `a` composited onto the target drawn into, in blend mode `b`
 * (modeWithBelow), coloured by row `c` (or -1).
 */
export const HELD = 11;

/**
 * A kept or held output's blend mode (COMPOSITE's `b`, HELD's `b`) carries
 * how it reads what is below it in a layer drawn for its blend mode alone
 * (SceneList.below) from this bit up, where it reads otherwise than stored.
 */
const BELOW_BIT = 24;
/** And this bit where it is the bitmap of its filters (SceneList.solids). */
const SOLID_BIT = 1 << 23;

/**
 * Blend mode `mode` with `below` (SceneList.below) above it, and whether it
 * is the bitmap of its filters (SceneList.solids), as COMPOSITE and HELD
 * carry them.
 */
export function modeWithBelow(mode: number, below: number, solid = false): number {
  return (solid ? mode | SOLID_BIT : mode) | (below << BELOW_BIT);
}

/** The blend mode of an operand modeWithBelow made. */
export function operandMode(operand: number): number {
  return operand & (SOLID_BIT - 1);
}

/** Whether an operand modeWithBelow made is the bitmap of its filters. */
export function operandSolid(operand: number): boolean {
  return (operand & SOLID_BIT) !== 0;
}

/** The below (SceneList.below) of an operand modeWithBelow made. */
export function operandBelow(operand: number): number {
  return operand >= 1 << BELOW_BIT ? operand >> BELOW_BIT : 0;
}

/**
 * What a frame asks of the backend, in order: each operation an opcode and
 * three integers, with the floats some take apart.
 */
export class Commands {
  ops = new Int32Array(256);
  params = new Float32Array(64);
  length = 0;
  paramLength = 0;
  /**
   * Whether a layer is composited onto the target itself in erase or alpha,
   * which leaves it less than opaque where it covers, as adl clears the
   * stage, for the blends after it to read.
   */
  clearsTarget = false;
  /**
   * Whether the stage stays opaque throughout: cleared to an opaque colour,
   * and nothing composited onto it that leaves less, erase, alpha or a
   * blend shader. GL's blending computes more of Flash's blends over it.
   */
  opaqueStage = false;

  reset(): void {
    this.length = 0;
    this.paramLength = 0;
    this.clearsTarget = false;
    this.opaqueStage = false;
  }

  push(op: number, a = 0, b = 0, c = 0): void {
    if ((this.length + 1) * 4 > this.ops.length) {
      const grown = new Int32Array(this.ops.length * 2);
      grown.set(this.ops);
      this.ops = grown;
    }

    const at = this.length++ * 4;
    this.ops[at] = op;
    this.ops[at + 1] = a;
    this.ops[at + 2] = b;
    this.ops[at + 3] = c;
  }

  /**
   * Four floats for the operation pushed next, where it reads them from: of
   * fixed counts, as a rest parameter would make an array each call.
   */
  param4(a: number, b: number, c: number, d: number): number {
    const at = this.paramRoom(4);
    const params = this.params;
    params[at] = a;
    params[at + 1] = b;
    params[at + 2] = c;
    params[at + 3] = d;
    return at;
  }

  /** Five floats for the operation pushed next (param4). */
  param5(a: number, b: number, c: number, d: number, e: number): number {
    // Room taken before the store is read: it may be a new one after.
    const at = this.paramRoom(5);
    const params = this.params;
    params[at] = a;
    params[at + 1] = b;
    params[at + 2] = c;
    params[at + 3] = d;
    params[at + 4] = e;
    return at;
  }

  /** Eight floats for the operation pushed next (param4). */
  param8(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
    g: number,
    h: number,
  ): number {
    const at = this.param4(a, b, c, d);
    this.param4(e, f, g, h);
    return at;
  }

  /** Where `count` more floats go, taken. */
  private paramRoom(count: number): number {
    const at = this.paramLength;
    if (at + count > this.params.length) {
      const grown = new Float32Array(Math.max(this.params.length * 2, at + count));
      grown.set(this.params);
      this.params = grown;
    }

    this.paramLength = at + count;
    return at;
  }
}

/**
 * Whether the operation at `k` begins a layer of one entry alone, which a
 * backend may draw straight onto what is below in the layer's blend mode,
 * with no layer made: unfiltered, not grouped (SceneList.groups), not kept,
 * its RUN of the one entry in NORMAL and its LAYER_POP right after it, in a
 * mode that blendsDirect. Whether the entry is one that may be drawn so is
 * the backend's to say, of what it holds of it.
 */
export function holdsOneEntry(commands: Commands, k: number): boolean {
  const ops = commands.ops;
  const at = k * 4;
  const run = at + 4;
  const pop = at + 8;
  return (
    k + 2 < commands.length &&
    ops[at] === LAYER_PUSH &&
    ops[at + 2] === 0 &&
    ops[run] === RUN &&
    ops[run + 2] === 1 &&
    ops[run + 3] === NORMAL &&
    ops[pop] === LAYER_POP &&
    ops[pop + 3] < 0 &&
    blendsDirect(ops[pop + 1])
  );
}
