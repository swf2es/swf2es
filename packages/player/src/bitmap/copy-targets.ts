// Which bitmaps' pixels lie in native memory of their own (@swf2es/native's
// CopyTarget), where copyPixels into them needs no copies in and out: those
// that a SWF copies into much and often, as a game drawing its sprites into
// one bitmap does. Few at a time, since a browser lets a page reserve only
// so many wasm memories, and none for long once the copies stop.
import { CopyTarget } from "@swf2es/native/render";

/** A store whose pixels may lie in a target. */
export interface TargetOwner {
  /** Whether nothing was copied into it since this was last asked. */
  copyTargetIdle(): boolean;
  /** Takes its pixels back into an array of its own, and lets the target go. */
  leaveCopyTarget(): void;
}

/**
 * The most targets there may be, those let go of but not yet collected
 * among them: some 128 wasm memories may be reserved in Chrome, which every
 * other module's take from too.
 */
const MOST = 8;
/** The frames a target goes without a copy before its store takes its pixels back. */
const IDLE_FRAMES = 120;

let count = 0;
const collected = new FinalizationRegistry<null>(() => {
  count--;
});

/** The owners of targets, held weakly, so that a BitmapData dropped is collected with its own. */
let owners: { ref: WeakRef<TargetOwner>; idle: number }[] = [];

/** A target of `pixels`, `width` a row, for `owner`; null where there are as many as may be, or it is refused. */
export function copyTargetFor(
  owner: TargetOwner,
  pixels: Uint32Array,
  width: number,
): CopyTarget | null {
  if (count >= MOST) {
    return null;
  }

  const target = CopyTarget.of(pixels, width);
  if (target) {
    count++;
    // The memory lives as long as any view of it does.
    collected.register(target.pixels.buffer, null);
    owners.push({ ref: new WeakRef(owner), idle: 0 });
  }

  return target;
}

/** A player's frame played (kernel.ts): targets idle for IDLE_FRAMES of them are let go of. */
export function copyTargetsFrame(): void {
  if (owners.length > 0) {
    letGo(IDLE_FRAMES);
  }
}

/** The last player ended: every target is let go of. */
export function copyTargetsLetGo(): void {
  letGo(0);
}

function letGo(frames: number): void {
  owners = owners.filter((entry) => {
    const owner = entry.ref.deref();
    if (!owner) {
      return false;
    }

    entry.idle = owner.copyTargetIdle() ? entry.idle + 1 : 0;
    if (entry.idle < frames) {
      return true;
    }

    owner.leaveCopyTarget();
    return false;
  });
}
