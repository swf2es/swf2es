/**
 * The SWFs whose AVM1 action blocks and units are compiled alone, which
 * codegen's memory holds a copy of each (Codegen.compileActionBlocks,
 * compileActionUnit, releaseActions).
 */
import type { ActionBlocks } from "./api.js";
import type { Instances } from "./instances.js";
import { CodegenPanic } from "./zig.js";

/** How many SWFs whose blocks or units are compiled codegen holds a copy of at most. */
const HELD_SWFS = 4;

/** The offsets and the lengths of `actions`' blocks, as the compiler takes them. */
export function ranges(actions: ActionBlocks): readonly [Int32Array, Int32Array] {
  return [
    Int32Array.from(actions.blocks, (b) => b.offset),
    Int32Array.from(actions.blocks, (b) => b.length),
  ] as const;
}

/**
 * The SWFs whose blocks or units compileActionBlocks and compileActionUnit
 * compile, which wasm holds by a handle each: the few used last, so that
 * blocks and units of SWFs that alternate do not copy them in again, each
 * let go as its bytes are collected.
 */
export class HeldSwfs {
  private readonly instances: Instances;
  private readonly holding = new WeakMap<Uint8Array, { handle: number; actions: ActionBlocks }>();
  private readonly holds: number[] = [];
  private handles = 0;
  private copied = 0;
  private readonly collectedSwfs = new FinalizationRegistry<number>((handle) =>
    this.release(handle),
  );

  constructor(instances: Instances) {
    this.instances = instances;
  }

  /** How many times a SWF has been copied in. */
  get copies(): number {
    return this.copied;
  }

  /** The handle `bytes`, a SWF's, are held by, copied in unless they are held for `actions` already. */
  hold(bytes: Uint8Array, actions: ActionBlocks): number {
    const { holding, holds, collectedSwfs } = this;
    const known = holding.get(bytes);
    if (known !== undefined && known.actions === actions && holds.includes(known.handle)) {
      holds.splice(holds.indexOf(known.handle), 1);
      holds.push(known.handle);
      return known.handle;
    }

    if (known !== undefined) {
      this.release(known.handle);
      collectedSwfs.unregister(known);
    }

    const handle = ++this.handles;
    const [offsets, lengths] = ranges(actions);
    this.instances.wasm.actionsHold(handle, bytes, offsets, lengths);
    this.copied++;
    const record = { handle, actions };
    holding.set(bytes, record);
    collectedSwfs.register(bytes, handle, record);
    holds.push(handle);
    while (holds.length > HELD_SWFS) {
      this.release(holds[0]);
    }

    return handle;
  }

  /** Let go of `bytes`' copy, as the host lets the SWF go. */
  letGo(bytes: Uint8Array): void {
    const known = this.holding.get(bytes);
    if (known !== undefined) {
      this.release(known.handle);
      this.holding.delete(bytes);
      this.collectedSwfs.unregister(known);
    }
  }

  /** The copies went with the instance they were in. */
  forget(): void {
    this.holds.length = 0;
  }

  private release(handle: number): void {
    const at = this.holds.indexOf(handle);
    if (at >= 0) {
      this.holds.splice(at, 1);
      // Also called from the finalization registry, which must not throw:
      // a dead instance's holds went with it.
      try {
        this.instances.wasm.actionsRelease(handle);
      } catch (error) {
        if (!(error instanceof CodegenPanic)) {
          throw error;
        }
      }
    }
  }
}
