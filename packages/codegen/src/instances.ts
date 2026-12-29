/**
 * The instance of codegen.wasm the compiler runs in, and the spare that
 * takes its place: wasm memory never shrinks, so a rebuild is made in a new
 * instance where it can be, and an instance that panicked is dead.
 */
import { type CodegenExports, instantiate, recoveryInstance } from "./zig.js";

/** An instance of the compiler, its exports bound. */
export type Bound = CodegenExports & { panicked(): string | null };

/**
 * The instance in use, which every part of the wrapper asks for as it
 * calls in and none keeps: a kept one would hold tens of megabytes once
 * another has taken its place.
 */
export class Instances {
  private readonly module: WebAssembly.Module;
  private readonly replacing: () => void;
  private inUse: Bound;
  private replacements = 0;
  // A second instance of the compiler, made ahead as instantiating is
  // asynchronous, that the next rebuild is done in (see Rebuilds): wasm memory
  // never shrinks, so one done in place keeps, for good, as much as the
  // dead tables and the old and the new took together. Made only once a
  // move will be due before long (WANT_Spare), not for every compiler, and
  // taken by the move.
  private spare: Bound | null = null;
  private making = false;
  private spareFailed = false;

  /** `first`, made from `module`, in use; `replacing` is called as another takes its place. */
  constructor(module: WebAssembly.Module, first: Bound, replacing: () => void) {
    this.module = module;
    this.inUse = first;
    this.replacing = replacing;
  }

  /** The instance in use. */
  get wasm(): Bound {
    return this.inUse;
  }

  /** How many times another instance has taken the place of the one in use. */
  get replaced(): number {
    return this.replacements;
  }

  /** `into` takes the place of the instance in use, whose memory goes with it. */
  replace(into: Bound): void {
    this.replacing();
    this.replacements++;
    this.inUse = into;
  }

  get hasSpare(): boolean {
    return this.spare !== null;
  }

  /** Whether there is a spare, or one is being made. */
  get expectsSpare(): boolean {
    return this.spare !== null || this.making;
  }

  /** Make a spare, unless there is one or one is being made. */
  prepareSpare(): void {
    if (this.spare === null && !this.making) {
      this.making = true;
      instantiate(this.module).then(
        (made) => {
          this.spare = made;
          this.making = false;
          this.spareFailed = false;
        },
        () => {
          this.making = false;
          this.spareFailed = true;
        },
      );
    }
  }

  /** The spare, the caller's from now on; null where there is none. */
  takeSpare(): Bound | null {
    const spare = this.spare;
    this.spare = null;
    return spare;
  }

  /** A spare taken and not used, given back. */
  giveBackSpare(spare: Bound): void {
    this.spare = spare;
  }

  /** Whether the last spare asked for could not be made: told once, the next asked for being tried anew. */
  tellSpareFailed(): boolean {
    if (this.spareFailed && !this.making) {
      this.spareFailed = false;
      return true;
    }

    return false;
  }

  /** The spare, taken, or an instance made now, for one that panicked. */
  takeAnother(): Bound {
    return this.takeSpare() ?? recoveryInstance(this.module);
  }
}
