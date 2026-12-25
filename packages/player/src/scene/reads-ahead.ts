// Small bitmaps read back together. A script that draws many small pictures,
// each into a bitmap of its own, and copies them one by one later on, as a
// game does its icons, waits at each first copy for all the GPU has queued,
// a busy frame often, for a few hundred pixels. The wait is the same for one
// bitmap as for all of them, so that the first brings others with it: those
// drawn after it, as a script that draws every frame of every animation while
// it loads wants the frames of one next, among thousands.
//
// Nothing else changes: a bitmap's newest pixels stay in its texture, and a
// script's read takes the bytes fetched only if nothing was drawn since.
import type { BitmapStore } from "../bitmap/bitmap.js";

/** The most pixels of a bitmap read ahead of its script. */
const SMALL = 128 * 128;
/** The most pixels one read brings with it, 4 MiB of them. */
const BATCH = 1024 * 1024;
/**
 * The most bitmaps it brings, about an animation's frames, as each takes the
 * frame some time; twice as many each time all those before were read, so
 * that one read after another gets hundreds in a few waits.
 */
const FEW = 48;
/**
 * What may be fetched and never read, in bitmaps of up to 1,024 pixels. One
 * takes some 10 us to fetch, and one read that finds its pixels fetched
 * saves a wait of 0.15 ms at the least, with nothing queued.
 */
const SPARE = 2048;
const EARNED = 16;
/** What a read that had to wait earns, so that a script whose reads changed is tried again. */
const WAITED = 1;
/** What fetching takes besides, some 70 us for the buffer, however few come of it. */
const FETCH = 8;
/** With less than this left nothing is fetched: earned a read at a time, it is spent on many at once. */
const LEAST = 64;

/** A store's texture, as what it holds is fetched. */
export interface ReadAhead {
  readonly store: BitmapStore;
  /** Its texture's id, null once that is gone. */
  readonly id: number | null;
  /** The one the store is waited for by. */
  readonly ref: WeakRef<ReadAhead>;
  /** The bytes fetched, premultiplied RGBA, and the store's version they are of. */
  ahead: Uint8Array | null;
  aheadOf: number;
  /** Its share of the ms that the read which fetched them took. */
  aheadMs: number;
}

export interface TextureRead {
  id: number;
  width: number;
  height: number;
}

/** One waiting, between those drawn before and after it. */
interface Waiting {
  readonly ref: WeakRef<ReadAhead>;
  before: Waiting | null;
  after: Waiting | null;
}

export class ReadsAhead {
  /** The small stores only a texture holds, whose pixels nobody has fetched, in a list as they were drawn. */
  private readonly waiting = new Map<WeakRef<ReadAhead>, Waiting>();
  private first: Waiting | null = null;
  private last: Waiting | null = null;
  private spare = SPARE;
  /** The most the next read brings, and how many of those the last brought are unread. */
  private most = FEW;
  private unread = 0;
  /** The bitmaps fetched before their scripts read them, and the reads that found theirs fetched. */
  fetched = 0;
  taken = 0;

  constructor(
    private readonly read: (reads: readonly TextureRead[]) => readonly Uint8Array[] | null,
  ) {}

  /** `copy` drawn, filled or copied into: what was fetched of it is old. */
  drawn(copy: ReadAhead): void {
    copy.ahead = null;
    if (copy.store.width * copy.store.height <= SMALL && !this.waiting.has(copy.ref)) {
      const one: Waiting = { ref: copy.ref, before: this.last, after: null };
      if (this.last) {
        this.last.after = one;
      } else {
        this.first = one;
      }

      this.last = one;
      this.waiting.set(copy.ref, one);
    }
  }

  /** The copy of `ref` read back, or its store gone. */
  forget(ref: WeakRef<ReadAhead>): void {
    const one = this.waiting.get(ref);
    if (!one) {
      return;
    }

    if (one.before) {
      one.before.after = one.after;
    } else {
      this.first = one.after;
    }

    if (one.after) {
      one.after.before = one.before;
    } else {
      this.last = one.before;
    }

    this.waiting.delete(ref);
  }

  /**
   * The bytes of `copy`, fetched before or now with the others' waiting, its
   * `aheadMs` what they took; null to read it alone.
   */
  take(copy: ReadAhead): Uint8Array | null {
    const { ahead, store } = copy;
    copy.ahead = null;
    if (ahead && copy.aheadOf === store.version) {
      this.taken++;
      this.unread--;
      this.spare = Math.min(SPARE, this.spare + EARNED);
      return ahead;
    }

    this.spare = Math.min(SPARE, this.spare + WAITED);
    return store.width * store.height <= SMALL ? this.fetch(copy) : null;
  }

  private fetch(copy: ReadAhead): Uint8Array | null {
    if (copy.id === null || this.spare < LEAST) {
      return null;
    }

    if (this.unread > 0) {
      this.most = FEW;
    }

    const { width, height } = copy.store;
    const others: ReadAhead[] = [];
    const reads: TextureRead[] = [{ id: copy.id, width, height }];
    let pixels = width * height;
    // From the one read to the last drawn, then from the first drawn up to it.
    const asked = this.waiting.get(copy.ref) ?? null;
    const tail = asked ? this.last : null;
    let next = asked ?? this.first;
    for (let left = this.waiting.size; next && left > 0; left--) {
      const one: Waiting = next;
      next = one === tail ? this.first : one.after;
      const ref = one.ref;
      const other = ref.deref();
      const id = other?.id ?? null;
      // One gone, filled whole or read by another way has nothing to fetch.
      if (!other || id === null || other.store.disposed || !other.store.needsReadBack) {
        this.forget(ref);
        continue;
      }

      const size = other.store.width * other.store.height;
      const cost = Math.ceil(size / 1024);
      if (cost > this.spare || pixels + size > BATCH || others.length === this.most) {
        break;
      }

      if (other !== copy) {
        this.spare -= cost;
        pixels += size;
        others.push(other);
        reads.push({ id, width: other.store.width, height: other.store.height });
      }

      this.forget(ref);
    }

    if (others.length === 0) {
      return null;
    }

    this.spare = Math.max(0, this.spare - FETCH);

    const start = performance.now();
    const bytes = this.read(reads);
    if (!bytes) {
      return null;
    }

    // One wait for them all, and their copies: the one whose read this is took no more of it.
    const share = (performance.now() - start) / reads.length;
    copy.aheadMs = share;
    for (let i = 0; i < others.length; i++) {
      others[i].ahead = bytes[i + 1];
      others[i].aheadOf = others[i].store.version;
      others[i].aheadMs = share;
    }

    this.fetched += others.length;
    this.unread = others.length;
    this.most = Math.min(SPARE, this.most * 2);
    return bytes[0];
  }
}
