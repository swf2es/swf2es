// Which bitmaps' pixels lie in native memory of their own (@swf2es/native's
// CopyTarget), where copyPixels into them needs no copies in and out: those
// that a SWF copies into much and often, as a game drawing its sprites into
// one bitmap does. Few at a time, since a browser lets a page reserve only
// so many wasm memories, and none for long once the copies stop.
import { CopyTarget } from "@swf2es/native/render";

/** A store whose pixels may lie in a target. */
export interface TargetOwner {
  /** Takes its pixels back into an array of its own, and lets the target go. Where it throws, nothing changed. */
  leaveCopyTarget(): void;
}

/**
 * The most targets there may be, those let go of but not yet collected
 * among them: some 128 wasm memories may be reserved in Chrome, which every
 * other module's take from too.
 */
const MOST = 8;
/** The frames counted (copyFrames) that a target goes without a copy before its store takes its pixels back. */
const IDLE_FRAMES = 120;

/**
 * A target's owner, its `use` (CopyTarget) and the frames since its last
 * copy. The owner is held weakly, so that a BitmapData dropped is collected
 * with its own, and asked for only to take its pixels back: V8 collects
 * nothing that a WeakRef gave earlier in the same task, a frame's.
 */
interface Entry {
  readonly owner: WeakRef<TargetOwner>;
  readonly use: { copied: boolean };
  idle: number;
}

let entries: Entry[] = [];
let count = 0;
const collected = new FinalizationRegistry<Entry>((gone) => {
  count--;
  entries = entries.filter((entry) => entry !== gone);
});

/**
 * Whether a memory was refused since the last player ended. None is asked
 * for again till then: V8 collects all garbage before it refuses one, for
 * 100 ms and more, which a store copied into each frame would ask of it
 * each few frames.
 */
let refused = false;

/**
 * The least time between two of copyFrames, in ms: what was copied is
 * weighed the same whatever the display's rate, at each of whose frames a
 * player calls, and however many players a page has.
 */
const FRAME_MS = 30;

/**
 * The frames counted for the realm's players, by which a store tells copies
 * of now from earlier ones. It only moves as a player's frame begins, so
 * that the copies of one never lie in two.
 */
let copyFrames = 0;
/** When the last was counted. */
let countedAt = Number.NEGATIVE_INFINITY;

/**
 * The least that copyPixels wrote into a store in the frames before, in
 * pixels, for its own to move into a native memory (copyTargetFor) at a
 * frame's first copy, and at least twice the store's: the move costs an
 * instance and a copy of the store.
 */
const COPIED_LEAST = 1 << 20;
/**
 * The frames after which what was copied counts for nothing, and less each
 * frame till then: some 30 sprites of 32 by 32 a frame reach COPIED_LEAST.
 */
const COPIED_FRAMES = 32;
/**
 * The least within one frame, and at least COPIED_STORES times the store's.
 * A bitmap made and filled in a frame is often done with then, so its pixels
 * move only where that costs a twentieth of the copies it took, or less.
 */
const COPIED_AT_ONCE = 1 << 22;
const COPIED_STORES = 8;
/** What a call to copyPixels counts as beside its pixels, which cost a small copy less than the call. */
const COPY_CALL = 64;

/** How much copyPixels wrote into a store of late, the less the longer ago: whether its pixels are worth moving into a target. */
export class RecentCopies {
  private copied = 0;
  /** The frame (copyFrames) of the last copy. */
  private frame = -1;

  /**
   * Whether the `size` pixels of the store are to move before a copy that
   * counts for `count`: at a frame's first copy, where the frames before
   * copied more than the move costs, or within a frame that copies far more.
   */
  moves(count: number, size: number): boolean {
    let often = false;
    if (this.frame !== copyFrames) {
      const since = Math.min(copyFrames - this.frame, COPIED_FRAMES);
      this.copied -= Math.ceil((this.copied * since) / COPIED_FRAMES);
      this.frame = copyFrames;
      often = this.copied >= COPIED_LEAST && this.copied >= 2 * size;
    }

    this.copied += count + COPY_CALL;
    return often || (this.copied >= COPIED_AT_ONCE && this.copied >= COPIED_STORES * size);
  }
}

/** A target of `pixels`, `width` a row, for `owner`; null for too many pixels, past MOST targets, or once refused. */
export function copyTargetFor(
  owner: TargetOwner,
  pixels: Uint32Array,
  width: number,
): CopyTarget | null {
  if (refused || count >= MOST || pixels.length > CopyTarget.most) {
    return null;
  }

  const target = CopyTarget.of(pixels, width);
  if (target) {
    const entry = { owner: new WeakRef(owner), use: target.use, idle: 0 };
    entries.push(entry);
    count++;
    // The memory lives as long as any view of it does.
    collected.register(target.pixels.buffer, entry);
  } else {
    refused = true;
  }

  return target;
}

/**
 * A player's frame begins (kernel.ts) at `now` ms, counted unless one just
 * was, and always without a time. Targets idle for IDLE_FRAMES counted are
 * let go of. Never throws, as the frame is yet to play.
 */
export function copyTargetsFrame(now?: number): void {
  if (now !== undefined) {
    if (now - countedAt < FRAME_MS) {
      return;
    }

    countedAt = now;
  }

  copyFrames++;
  if (entries.length > 0) {
    entries = entries.filter(stays);
  }
}

/** Whether a target is looked at again next frame. */
function stays(entry: Entry): boolean {
  entry.idle = entry.use.copied ? 0 : entry.idle + 1;
  entry.use.copied = false;
  if (entry.idle < IDLE_FRAMES) {
    return true;
  }

  try {
    entry.owner.deref()?.leaveCopyTarget();
  } catch {
    // No memory for an array of its own: it keeps the target for good, rather than have
    // V8 collect all garbage for another refusal, frame after frame.
  }

  return false;
}

/**
 * The last player ended, and a memory refused may be asked for again. The
 * targets go as their stores do: one that a page still holds keeps its
 * pixels there, since copying them out could fail and would gain little.
 */
export function copyTargetsLetGo(): void {
  refused = false;
}
