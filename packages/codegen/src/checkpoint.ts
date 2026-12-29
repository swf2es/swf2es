/**
 * The domain saved out of one instance of the compiler and loaded into
 * another: a rebuild's inputs, from which it is made again, in a spare that
 * takes the instance's place or in the one that follows a panic.
 */
import type { Bound } from "./instances.js";

/**
 * Snapshot the inputs of a successful Zig rebuild. Recovery then repeats that same generation
 * and can release older findings, compiles and bytes of evicted ABCs.
 */
export interface Checkpoint {
  state: Uint8Array;
  abcs: Map<number, Uint8Array>;
  /**
   * Evicted domains the load revives before it rebuilds, a move's
   * revivals (see Revival), and their ABCs' bytes: the rebuild then
   * links them in their places, as a revival's rebuild here would.
   */
  revive?: { domains: number[]; abcs: Map<number, Uint8Array> };
}

/** What `wasm` saves of its domain, and the live ones' bytes of the `added` ABCs it was given. */
export function saveCheckpoint(wasm: Bound, added: number): Checkpoint {
  const at = wasm.domainSaveBytes();
  const state = wasm.view(at, wasm.outputLength()).slice();
  const abcs = new Map<number, Uint8Array>();
  for (let i = 0; i < added; i++) {
    const at = wasm.domainSavedAbcBytes(i);
    if (at) {
      abcs.set(i, wasm.view(at, wasm.outputLength()).slice());
    }
  }
  return { state, abcs };
}

/** Load `saved` into `into` and start its rebuild there, which finishRebuild ends: false where it is refused. */
export function loadCheckpoint(into: Bound, saved: Checkpoint, recovery: boolean): boolean {
  const loaded = recovery ? into.loadCheckpointState(saved.state) : into.domainLoad(saved.state);
  if (!loaded) {
    return false;
  }
  for (const domain of saved.revive?.domains ?? []) {
    if (into.domainLoadRevive(domain) !== 0) {
      return false;
    }
  }
  for (const abcs of [saved.abcs, saved.revive?.abcs ?? []]) {
    for (const [index, abc] of abcs) {
      if (into.domainLoadAbc(index, abc) !== 0) {
        return false;
      }
    }
  }
  return into.domainLoadRebuild();
}

/**
 * The rebuild domainCompact, domainRevive or domainLoadRebuild started in
 * `into`, a part a call, each part's arena given back as the next starts
 * (see domainRebuildStep): whether it was done.
 */
export function finishRebuild(into: Bound): boolean {
  let step = into.domainRebuildStep();
  while (step === 0) {
    step = into.domainRebuildStep();
  }

  return step > 0;
}

/** The bytes `saved` holds. */
export function checkpointBytes(saved: Checkpoint): number {
  let bytes = saved.state.byteLength;
  for (const abcs of [saved.abcs, saved.revive?.abcs ?? new Map<number, Uint8Array>()]) {
    for (const abc of abcs.values()) {
      bytes += abc.byteLength;
    }
  }

  return bytes;
}
