// BitmapStore: a BitmapData's pixels, and which of those who hold them has
// the newest: a word for a bitmap of one colour, an array of its own, one
// shared with a clone or a SWF's own bitmap, or a renderer's texture. What
// changed since a texture took them is counted here, and told to the
// Bitmaps that show them. How a pixel is kept is in pixel-format.ts; an
// opaque bitmap can hold lower alphas too (BitmapStore.holdsAlpha).
import { type BitmapSource, CopySheet, type CopyTarget } from "@swf2es/native/render";
import type { BitmapShape } from "../display/timeline.js";
import { copyGaps, copyPixels } from "./copy-pixels.js";
import { copyFrames, copyTargetFor } from "./copy-targets.js";
import { bitmapKernel } from "./kernel.js";
import { premultipliedBits, premultiply, readColor } from "./pixel-format.js";
import type { PixelRect } from "./pixel-rect.js";
import { getBytes, getValues, packedDoubles, setBytes, setValues } from "./pixel-words.js";

/** The pixels of a store that has none yet, shared by every such store. */
const NO_PIXELS = new Uint32Array(0);

// One private buffer for a repeated size, at most 1 MiB. Take it out of
// circulation before any write, and overwrite it completely before use.
let spare: Uint32Array = NO_PIXELS;

function takeSpare(length: number): Uint32Array {
  if (spare.length !== length) {
    return NO_PIXELS;
  }

  const pixels = spare;
  spare = NO_PIXELS;
  return pixels;
}

function copyOf(pixels: Uint32Array): Uint32Array {
  const copy = takeSpare(pixels.length);
  if (!copy.length) {
    return new Uint32Array(pixels);
  }

  copy.set(pixels);
  return copy;
}

/**
 * The most pixels a store made of one colour leaves unmade till they are
 * used: a larger one is allocated as it is made, so that one the browser
 * cannot allocate is refused there, as BitmapData's constructor refuses it.
 * A smaller one that cannot be allocated when first used fails there, with
 * the engine's RangeError rather than ArgumentError 2015: 64 MB at most.
 */
const LAZY_PIXELS = 1 << 24;
/** Past every pixel, where a store with nothing changed begins: the most V8 keeps in a field as a small integer. */
const NOWHERE = (1 << 30) - 1;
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

/**
 * The round of change notices: a store tells the Bitmaps showing it of its
 * first change in a round alone. They stay marked changed till a render
 * reads and clears the marks, and a draw of a display object into a bitmap
 * or a render keeps what it drew by when they were marked (the
 * DisplayObject's `changedAt`): each starts a round and ends one
 * (`noticesRead`), so a change after it marks them again. A setPixel loop
 * over a bitmap shown then marks its Bitmap once, not once a pixel.
 */
let noticeRound = 0;

/** A render or a draw of a display object starts or ends: the next change of each store is told. */
export function noticesRead(): void {
  noticeRound++;
}

/**
 * A store's copy on the GPU, where a renderer keeps one: a texture holding
 * the same premultiplied ARGB, which a draw may render into.
 */
export interface GpuCopy {
  /** The store's version the texture holds. */
  version: number;
  /** The texture's pixels, read back: premultiplied ARGB, row by row. */
  read(): Uint32Array;
  /**
   * `rect` of `source`, within it, put at (dx, dy) in the texture, which it
   * fits, replacing what was there: as a memmove where `source` is this
   * store. False, having done nothing, where `source` can have no texture.
   */
  copy(source: BitmapStore, rect: PixelRect, dx: number, dy: number): boolean;
  /** `rect`, within the store, set to `pixel`, premultiplied ARGB. */
  fill(rect: PixelRect, pixel: number): boolean;
  /** The CPU reconstructed the pixels, so the texture may go idle as after a read. */
  unpin?(): void;
  /** Free the texture. */
  destroy(): void;
}

export class BitmapStore {
  /**
   * Told of each fillRect once done: the rect clipped, the pixel as the store
   * keeps it, and the store's version before it. A renderer keeping bitmaps
   * at the display's resolution follows the fills with it (DisplayBitmaps);
   * null otherwise.
   */
  static fillWatch:
    | ((store: BitmapStore, rect: PixelRect, pixel: number, before: number) => void)
    | null = null;
  private cpu: Uint32Array;
  /** A full fill can defer writing the pixels while no caller has their array. */
  private solid: number | null = null;
  /** A caller could keep a view, even a subarray, through the next fill. */
  private exposed = false;
  /** A bulk input can run a getter partway through a write. */
  private writers = 0;
  /**
   * Shared pixels detach on write. Library pixels come from outside and
   * are already exposed. Private clones must detach before a caller sees
   * the array, even for a read, so later writes still reach that view.
   */
  private shared = false;
  /**
   * Where shared pixels come from again, for a library bitmap that makes
   * them at once and the same each time (a lossless one, inflated from its
   * tag): the store lets go of them once a texture holds them (`uploaded`),
   * so a bitmap shown is held by the GPU alone, and takes them again when
   * they are read. For an image decoded at its first use, where they come
   * from once, and are kept from then on (`once`). Null for any other.
   */
  private source: ((keep: boolean) => Uint32Array) | null = null;
  /** Whether the shared pixels are let go of or not made yet, `source` giving them as next read. */
  private released = false;
  /** Whether `source` is asked once alone, as it holds what it makes. */
  private once = false;
  /** The renderers' copies of the store, one each, for `dispose` to free. */
  readonly copies = new Set<GpuCopy>();
  /** The copy a draw wrote last, which reading `pixels` brings back while it is newer; null for none. */
  gpu: GpuCopy | null = null;
  /** Whether the GPU's copy was written last, so the CPU's is behind until read. */
  private gpuNewer = false;
  /** A full GPU fill can be reproduced on the CPU until another write changes the texture. */
  private gpuFill: number | null = null;
  /** The next bitmap mip level, made on demand and released with the first change. */
  private smaller: BitmapStore | null = null;
  private mipWindow: { x: number; y: number; factor: number; bitmap: BitmapStore } | null = null;
  /** Counts each change, so a texture of the store knows to upload again. */
  version = 0;
  /**
   * Where the pixels changed since version `changedFrom`, [changedX0,
   * changedX1) by [changedY0, changedY1): all that a texture as of that
   * version or a later one has to upload (changedSince).
   */
  private changedFrom = 0;
  private changedX0 = NOWHERE;
  private changedY0 = NOWHERE;
  private changedX1 = 0;
  private changedY1 = 0;
  /**
   * Whether where they change is counted at all: not before a texture takes
   * the pixels, nor once so much has changed that they go whole. A script
   * that sets every pixel, one by one, then pays nothing for the count.
   */
  private counting = false;
  /** Whether a texture ever took the pixels. */
  private textured = false;
  /**
   * Version last read on the CPU by a script, or by an operation only the CPU
   * does, apart from texture uploads (DrawChoice): one that would bring back
   * what the GPU holds.
   */
  lastRead = -1;
  /**
   * Version last taken on the CPU by what would not: an operation the GPU
   * does itself where it holds the pixels (onGpu), or a draw as below.
   */
  lastTaken = -1;
  /**
   * Whether the CPU is drawing into the store what WebGL could, as the
   * automatic drawer chose: no script reads what that does.
   */
  drawnByChoice = false;
  /**
   * An opaque store can hold pixels below alpha 255 after erase, alpha,
   * colorTransform and threshold.
   * Its pixels then read two ways (adl): as they are, by what reads their
   * values (getPixel32, getPixels, getVector, clone, histogram, floodFill,
   * Context3D's upload, a ShaderJob's input, unmultiplied), and opaque,
   * alpha 255 over the premultiplied colour, by the screen, compare,
   * encode and hitTest's alpha (`drawable`). A plain copy between opaque
   * stores and some draws also read stored alpha (composite.ts).
   */
  holdsAlpha = false;
  /**
   * The native memory of its own the store's pixels lie in, while `cpu` is
   * its `pixels`: copyPixels blends into them there. Null until copies come
   * often (movesPixels), and once they stop.
   */
  private placed: CopyTarget | null = null;
  /** What copyPixels wrote since the pixels last moved, the less the longer ago (movesPixels). */
  private copied = 0;
  /** The frame (copyFrames) it last wrote in. */
  private copiedIn = -1;
  /** Where copies into other stores keep this one's pixels, made at the first. */
  private sheet: CopySheet | null = null;
  /** `drawable`'s pixels and the version they are of, while the store holds alpha. */
  private opaqueCopy: Uint32Array | null = null;
  private opaqueVersion = -1;
  disposed = false;
  /** The notice round (`noticeRound`) the views were last told of a change in. */
  private noticed = -1;
  /**
   * The Bitmaps showing the store, told of each change so the renderer
   * looks at them; held weakly, so a Bitmap taken off the display list
   * and dropped is collected though the BitmapData lives on.
   */
  readonly views = new Set<WeakRef<{ pixelsChanged(disposed: boolean): void }>>();

  /**
   * `shared`, where given, is the pixels it holds, its own until written,
   * and `source` what makes them again, or for the first time where they
   * are null: see `of`.
   */
  constructor(
    readonly width: number,
    readonly height: number,
    readonly transparent: boolean,
    fill: number,
    shared?: Uint32Array | null,
    source?: (keep: boolean) => Uint32Array,
  ) {
    if (shared !== undefined) {
      this.exposed = true;
      this.cpu = shared ?? NO_PIXELS;
      this.shared = true;
      this.source = source ?? null;
      this.once = this.released = shared === null;
      return;
    }

    this.solid = this.premultiplied(fill);
    this.cpu = NO_PIXELS;
    if (width * height > LAZY_PIXELS) {
      this.made();
    }
  }

  /** The pixels made of the one colour the store is, where they were not. */
  private made(): void {
    if (this.solid !== null) {
      if (!this.cpu.length) {
        this.cpu = takeSpare(this.width * this.height);
      }

      if (!this.cpu.length) {
        this.cpu = new Uint32Array(this.width * this.height);
        if (this.solid !== 0) {
          this.cpu.fill(this.solid);
        }
      } else {
        this.cpu.fill(this.solid);
      }

      this.solid = null;
    }
  }

  /**
   * The premultiplied colour while the whole store is one deferred fill.
   * A newer GPU copy takes precedence over that colour, even for a renderer
   * that has yet to make a texture of its own.
   */
  get solidPixel(): number | null {
    return this.gpuNewer ? null : this.solid;
  }

  /**
   * Premultiplied ARGB, row by row, to read and write. Reading them brings
   * the GPU's copy back first if a draw wrote it last, once: every CPU
   * operation reads them, so each sees the store as the GPU left it. Shared
   * pixels are copied first, as they may be written.
   */
  get pixels(): Uint32Array {
    const pixels = this.writable;
    this.exposed = true;
    // Whatever is written, a texture as of now takes the pixels whole.
    this.countFrom(this.version + 1);
    return pixels;
  }

  /** `pixels` to write within `area` alone, which lies within the store, and then call `changed` with. */
  pixelsIn(area: PixelRect): Uint32Array {
    const pixels = this.writable;
    this.exposed = true;
    // Marked before it is written, as a write that throws may leave some of it.
    this.mark(area.x, area.y, area.width, area.height);
    return pixels;
  }

  /**
   * `pixelsIn` for a fill, a move or a copy of whole pixels, which the GPU
   * does where it holds the newest (onGpu): no sign that a script reads them.
   */
  movedPixelsIn(area: PixelRect): Uint32Array {
    const pixels = this.fillable;
    this.exposed = true;
    this.mark(area.x, area.y, area.width, area.height);
    return pixels;
  }

  /** Where the pixels change counted from `version` on: a texture older than that takes them whole. */
  private countFrom(version: number): void {
    this.changedFrom = version;
    this.changedX0 = NOWHERE;
    this.changedY0 = NOWHERE;
    this.changedX1 = 0;
    this.changedY1 = 0;
    this.counting = this.textured;
  }

  /** A rect within the store counted as changed. */
  private mark(x: number, y: number, width: number, height: number): void {
    if (!this.counting) {
      return;
    }

    let grown = false;
    if (x < this.changedX0) {
      this.changedX0 = x;
      grown = true;
    }

    if (y < this.changedY0) {
      this.changedY0 = y;
      grown = true;
    }

    if (x + width > this.changedX1) {
      this.changedX1 = x + width;
      grown = true;
    }

    if (y + height > this.changedY1) {
      this.changedY1 = y + height;
      grown = true;
    }

    if (grown && this.mostChanged()) {
      this.counting = false;
    }
  }

  /** Whether the changed box is more than two thirds of the store, which converts as fast whole. */
  private mostChanged(): boolean {
    const area = (this.changedX1 - this.changedX0) * (this.changedY1 - this.changedY0);
    return area * 3 > this.width * this.height * 2;
  }

  /**
   * What holds every pixel changed since `version`: null where that is not
   * known, nor worth it (`mostChanged`).
   */
  changedSince(version: number): PixelRect | null {
    const { changedX0: x, changedY0: y, changedX1, changedY1 } = this;
    if (!this.counting || version < this.changedFrom || changedX1 <= x || changedY1 <= y) {
      return null;
    }

    return { x, y, width: changedX1 - x, height: changedY1 - y };
  }

  /** A texture took the pixels as they are now: where they change is counted anew. */
  changesTaken(): void {
    this.textured = true;
    this.countFrom(this.version);
  }

  private get writable(): Uint32Array {
    const pixels = this.current;
    return this.shared ? this.detach(pixels) : pixels;
  }

  private get fillable(): Uint32Array {
    this.lastTaken = this.version;
    const pixels = this.onCpu();
    return this.shared ? this.detach(pixels) : pixels;
  }

  private detach(pixels: Uint32Array): Uint32Array {
    this.cpu = copyOf(pixels);
    this.exposed = false;
    this.own();
    return this.cpu;
  }

  private publish(pixels: Uint32Array): Uint32Array {
    const view = this.shared && !this.exposed ? this.detach(pixels) : pixels;
    this.exposed = true;
    return view;
  }

  set pixels(pixels: Uint32Array) {
    this.exposed = true;
    this.cpu = pixels;
    this.solid = null;
    this.gpuFill = null;
    this.own();
    this.gpuNewer = false;
    this.countFrom(this.version + 1);
  }

  /**
   * The pixels the store's own, no longer a library bitmap's: nothing to let
   * go of or make again, and `source`, which holds the bitmap's tag, let go.
   */
  private own(): void {
    this.shared = false;
    this.released = false;
    this.source = null;
  }

  /**
   * A read-only view. Publishing it detaches private clones so that a
   * later write updates the view. A call that writes a store and reads another,
   * which may be the same, takes the one it writes first, so both are one array.
   */
  get readable(): Uint32Array {
    return this.publish(this.current);
  }

  private get current(): Uint32Array {
    if (this.drawnByChoice) {
      this.lastTaken = this.version;
    } else {
      this.lastRead = this.version;
    }

    return this.onCpu();
  }

  private onCpu(): Uint32Array {
    return this.gpuNewer || this.solid !== null || this.released ? this.read(true) : this.cpu;
  }

  /**
   * For a native kernel that only reads its input through `pixels`, a
   * getter that here detaches shared library pixels and takes the store
   * for written. Read once, for the duration of the call.
   */
  get kernelSource(): BitmapSource {
    return {
      width: this.width,
      height: this.height,
      transparent: this.transparent,
      pixels: this.readable,
    };
  }

  /**
   * `readable` as a renderer reads it to make a texture, again after one
   * went idle or with a lost context: shared pixels made again for it are
   * not kept for being wanted again (timeline.ts' losslessPixels), as a
   * read of them, or a store made of them, keeps them.
   */
  get texels(): Uint32Array {
    return this.publish(this.read(false));
  }

  private read(keep: boolean): Uint32Array {
    if (this.gpuNewer && this.gpu) {
      this.readGpu(this.gpu);
    } else if (this.released && this.source !== null) {
      this.cpu = this.source(keep);
      this.released = false;
      if (this.once) {
        this.source = null;
      }
    }

    this.gpuNewer = false;
    this.made();
    return this.cpu;
  }

  private readGpu(copy: GpuCopy): void {
    if (this.gpuFill !== null) {
      if (this.shared || this.cpu.length !== this.width * this.height) {
        this.solid = this.gpuFill;
        this.cpu = NO_PIXELS;
        this.exposed = false;
        this.own();
      } else {
        this.solid = null;
        this.cpu.fill(this.gpuFill);
      }

      copy.unpin?.();
      this.gpuFill = null;
      return;
    }

    // A draw wrote the store last: the pixels let go of are not wanted, but where the copy
    // went with a lost context, whose read gives back the store's pixels as they were, which
    // are the library's still where they were shared.
    const read = copy.read();
    if (!(this.shared && read === this.cpu)) {
      this.exposed = true;
      this.cpu = read;
      this.solid = null;
      this.own();
    }
  }

  /**
   * A renderer made a texture of the pixels as they are now: shared ones
   * that `source` makes again are let go of till they are read.
   */
  uploaded(): void {
    if (this.shared && this.source !== null && !this.gpuNewer) {
      this.cpu = NO_PIXELS;
      this.released = true;
    }
  }

  /** Whether the store holds no pixels now, but `source`, which makes them as they are read. */
  get releasedPixels(): boolean {
    return this.released;
  }

  /** Whether the GPU's copy is newer than the CPU's, which a read of `pixels` would bring back. */
  get newerOnGpu(): boolean {
    return this.gpuNewer;
  }

  /** Whether using the pixels here reads them back from a GPU: one filled whole is known. */
  get needsReadBack(): boolean {
    return this.gpuNewer && this.gpuFill === null;
  }

  /** A draw wrote `copy`: the store changed, and the CPU's pixels and every other copy are behind it until read. */
  drawnOnGpu(copy: GpuCopy): void {
    this.gpuFill = null;
    this.gpu = copy;
    this.gpuNewer = true;
    this.changed();
    copy.version = this.version;
  }

  /**
   * The pixels for `copy` to upload once its context was lost and given
   * back: the CPU's, a draw only the copy held lost with it, not read back
   * from the texture, which is empty now.
   */
  lostOnGpu(copy: GpuCopy): Uint32Array {
    if (this.gpu === copy) {
      if (this.gpuFill !== null) {
        this.readGpu(copy);
      }

      this.gpu = null;
      this.gpuNewer = false;
      // The pixels are what they were some versions ago.
      this.countFrom(this.version + 1);
    }

    return this.texels;
  }

  /**
   * `op` done on the GPU's copy where that is newer, so the pixels stay
   * there: an operation after a draw would otherwise wait for the GPU and
   * bring the whole store back, on every frame of a SWF that draws and then
   * scrolls, fills or copies. Only an operation the GPU does exactly takes
   * this way: moves of whole pixels and fills, never arithmetic. Whether
   * it was done.
   */
  onGpu(op: (copy: GpuCopy) => boolean, fullFill: number | null = null): boolean {
    const copy = this.gpu;
    if (!this.gpuNewer || !copy || !op(copy)) {
      return false;
    }

    this.gpuFill = fullFill;
    // The op may have read the pixels back, for a texture of this store that
    // was behind: the CPU then holds them as they were before it.
    this.gpuNewer = true;
    this.changed();
    copy.version = this.version;
    return true;
  }

  /**
   * A store of its own holding `pixels`, premultiplied already, which are
   * never written: the store shares them until it is. `source`, where
   * given, makes the same pixels again at once, so the store may let go of
   * them while a texture holds them; where they are null, it makes them the
   * first time they are read.
   */
  static of(
    pixels: BitmapShape & { pixels: Uint32Array | null },
    source?: (keep: boolean) => Uint32Array,
  ): BitmapStore {
    return new BitmapStore(
      pixels.width,
      pixels.height,
      pixels.transparent,
      0,
      pixels.pixels,
      source,
    );
  }

  /** `argb` as this store keeps it: premultiplied, and opaque where the store is. */
  premultiplied(argb: number): number {
    return premultiply(this.transparent ? argb : argb | 0xff000000);
  }

  /** The rect clipped to the store: null where nothing of it lies within. */
  clip(r: PixelRect): PixelRect | null {
    const x0 = Math.max(0, r.x);
    const y0 = Math.max(0, r.y);
    const x1 = Math.min(this.width, r.x + r.width);
    const y1 = Math.min(this.height, r.y + r.height);
    if (x1 <= x0 || y1 <= y0) {
      return null;
    }

    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  getPixel32(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      return 0;
    }

    // Keep an ordinary read to one test of the store and one load.
    // The slow path can still read a solid without materializing it.
    if (!this.gpuNewer && this.solid === null && !this.released) {
      this.lastRead = this.version;
      return this.unmultiplied(this.cpu[y * this.width + x]);
    }

    const solid = this.solidPixel;
    this.lastRead = this.version;
    return this.unmultiplied(solid ?? this.read(true)[y * this.width + x]);
  }

  /** A straight colour for channel operations. Opaque stores keep their alpha here. */
  unmultiplied(p: number): number {
    return this.transparent ? readColor(p) : p;
  }

  /**
   * The pixels as a draw, a copy or the screen reads them, to read only:
   * `readable`, but where an opaque store holds alpha, a copy at alpha 255.
   */
  get drawable(): Uint32Array {
    const pixels = this.readable;
    if (!this.holdsAlpha) {
      return pixels;
    }

    if (this.opaqueCopy === null || this.opaqueVersion !== this.version) {
      const copy =
        this.opaqueCopy?.length === pixels.length
          ? this.opaqueCopy
          : new Uint32Array(pixels.length);
      for (let i = 0; i < pixels.length; i++) {
        copy[i] = (pixels[i] | 0xff000000) >>> 0;
      }

      this.opaqueCopy = copy;
      this.opaqueVersion = this.version;
    }

    return this.opaqueCopy;
  }

  getPixel(x: number, y: number): number {
    return this.getPixel32(x, y) & 0xffffff;
  }

  setPixel32(x: number, y: number, argb: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      return;
    }

    const i = y * this.width + x;
    this.writable[i] = this.transparent ? premultipliedBits(argb, argb >>> 24) : argb | 0xff000000;
    if (this.counting) {
      this.mark(x, y, 1, 1);
    }

    this.counted();
  }

  /** The colour set, the alpha kept as it was. */
  setPixel(x: number, y: number, rgb: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      return;
    }

    // An opaque store's pixel is the colour at alpha 255; a transparent one's keeps its alpha,
    // which a premultiplied pixel holds as it is.
    const pixels = this.writable;
    const i = y * this.width + x;
    pixels[i] = this.transparent ? premultipliedBits(rgb, pixels[i] >>> 24) : rgb | 0xff000000;
    if (this.counting) {
      this.mark(x, y, 1, 1);
    }

    this.counted();
  }

  fillRect(r: PixelRect, argb: number): void {
    const c = this.clip(r);
    if (!c) {
      return;
    }

    const pixel = this.premultiplied(argb);
    const before = this.version;
    const fullFill = c.width === this.width && c.height === this.height ? pixel : null;
    if (fullFill !== null && !this.gpuNewer && ((!this.exposed && !this.writers) || this.shared)) {
      if (this.shared) {
        // A full overwrite needs none of the library's pixels, even if released.
        this.cpu = NO_PIXELS;
        this.exposed = false;
        this.own();
      }

      this.solid = pixel;
      this.changed();
    } else if (!this.gpuNewer || !this.onGpu((copy) => copy.fill(c, pixel), fullFill)) {
      const pixels = this.fillable;
      const width = this.width;
      if (c.width === width) {
        // Rows as wide as the store follow one another: one range.
        pixels.fill(pixel, c.y * width, (c.y + c.height) * width);
      } else if (c.width <= 64) {
        // On short rows the call to fill costs more than writing the pixels.
        for (let y = c.y; y < c.y + c.height; y++) {
          const start = y * width + c.x;
          const end = Math.trunc(start + c.width);
          for (let i = Math.trunc(start); i < end; i++) {
            pixels[i] = pixel;
          }
        }
      } else {
        for (let y = c.y; y < c.y + c.height; y++) {
          pixels.fill(pixel, y * width + c.x, y * width + c.x + c.width);
        }
      }

      this.changed(c);
    }

    BitmapStore.fillWatch?.(this, c, pixel, before);
  }

  /**
   * `rect` of `source` copied to (dx, dy), blended where `mergeAlpha` asks
   * for it or the store is opaque, through `alpha`'s from (ax, ay) where
   * given: Flash's copyPixels (copy-pixels.ts).
   */
  copyPixels(
    source: BitmapStore,
    rect: PixelRect,
    dx: number,
    dy: number,
    mergeAlpha: boolean,
    alpha: BitmapStore | null = null,
    ax = 0,
    ay = 0,
  ): void {
    copyPixels(this, source, rect, dx, dy, mergeAlpha, alpha, ax, ay);
  }

  /**
   * Whether the pixels, `into`, moved into a native memory of their own
   * before a copy that counts for `count` of them: at a frame's first copy,
   * where the frames before copied more than the move costs, or within a
   * frame that copies far more; and again where they were replaced since,
   * as by those read back from the GPU. Where not, `into` stays the store's.
   */
  movesPixels(into: Uint32Array, count: number): boolean {
    if (this.placed !== null && this.placed.pixels === into) {
      return false;
    }

    let often = false;
    if (this.copiedIn !== copyFrames) {
      const since = Math.min(copyFrames - this.copiedIn, COPIED_FRAMES);
      this.copied -= Math.ceil((this.copied * since) / COPIED_FRAMES);
      this.copiedIn = copyFrames;
      often = this.copied >= COPIED_LEAST && this.copied >= 2 * into.length;
    }

    this.copied += count + COPY_CALL;
    if (!often && (this.copied < COPIED_AT_ONCE || this.copied < COPIED_STORES * into.length)) {
      return false;
    }

    return this.movePixels(into);
  }

  private movePixels(into: Uint32Array): boolean {
    // An input in the middle of a write writes into the array it was given.
    if (this.writers) {
      return false;
    }

    this.copied = 0;
    if (this.placed !== null) {
      this.placed.pixels.set(into);
    } else if (bitmapKernel()) {
      this.placed = copyTargetFor(this, into, this.width);
    }

    if (this.placed === null) {
      return false;
    }

    this.cpu = this.placed.pixels;
    return true;
  }

  /**
   * The native memory the pixels lie in now, where copyPixels blends into
   * them; null where they lie elsewhere. Pixels that do were taken to be
   * written, so that they are neither shared with a clone nor behind a fill
   * of the whole.
   */
  get copyTarget(): CopyTarget | null {
    const target = this.placed;
    return target !== null && this.cpu === target.pixels && !this.gpuNewer ? target : null;
  }

  /** The store's sheet as it is now, for a copy from it; null where its pixels are not to be kept. */
  copySheet(): CopySheet | null {
    // Read two ways, or half written, a version does not name them.
    if (this.holdsAlpha || this.writers) {
      return null;
    }

    this.sheet ??= new CopySheet();
    this.sheet.version = this.version;
    return this.sheet;
  }

  /**
   * The pixels back in an array of the engine's, and their target let go
   * of. Throws, with nothing changed, where it has no memory for one.
   */
  leaveCopyTarget(): void {
    // An input in the middle of a write has the array: it stays the store's.
    if (this.placed !== null && this.cpu === this.placed.pixels && !this.writers) {
      this.cpu = this.cpu.slice();
    }

    this.placed = null;
    this.copied = 0;
  }

  /** The parts of a copy of the store's `rect` in place, to (dx, dy), that Flash leaves empty. */
  copyGaps(rect: PixelRect, dx: number, dy: number): readonly PixelRect[] {
    return copyGaps(this, rect, dx, dy);
  }

  /**
   * The rect's pixels, unmultiplied ARGB, row by row, as a Vector.<uint>'s
   * elements; the rect clipped to the store.
   */
  getVector(r: PixelRect): number[] {
    const c = this.clip(r);
    return c ? getValues(this.current, this.width, c, this.transparent) : packedDoubles(0);
  }

  /**
   * The rect's pixels, within the store, as unmultiplied ARGB words in the
   * byte order given, row by row, into `bytes` from `at`, which has room
   * for them: getPixels' and copyPixelsToByteArray's write of a ByteArray.
   */
  getWords(r: PixelRect, bytes: Uint8Array, at: number, littleEndian: boolean): void {
    getBytes(this.readable, this.width, r, this.transparent, bytes, at, littleEndian);
  }

  /** The rect's pixels set from `values`, unmultiplied ARGB, row by row, as far as they go; how many it took. */
  setVector(r: PixelRect, values: ArrayLike<number>): number {
    const c = this.clip(r);
    if (!c) {
      return 0;
    }

    // As many as there are values, row by row; the rest stay.
    this.writers++;
    this.mark(c.x, c.y, c.width, c.height);
    try {
      return setValues(this.writable, this.width, c, this.transparent, values);
    } finally {
      this.writers--;
      // Also where a value throws, as those before it are written; and marked again, as a
      // texture may have been made of them partway through (writers).
      this.changed(c);
    }
  }

  /**
   * The rect's first `count` pixels, row by row, set from unmultiplied ARGB
   * words in `bytes` from `at`, in the byte order given: setPixels' read of
   * a ByteArray, with no array of the values between.
   */
  setWords(
    r: PixelRect,
    bytes: Uint8Array,
    at: number,
    count: number,
    littleEndian: boolean,
  ): void {
    const c = this.clip(r);
    if (!c || count === 0) {
      return;
    }

    this.writers++;
    this.mark(c.x, c.y, c.width, c.height);
    try {
      const { width, transparent } = this;
      const asCame = setBytes(this.writable, width, c, transparent, bytes, at, count, littleEndian);
      // Words of any alpha.
      if (asCame !== 0 && !transparent) {
        this.holdsAlpha = true;
      }
    } finally {
      this.writers--;
      this.changed(c);
    }
  }

  clone(): BitmapStore {
    const copy = new BitmapStore(this.width, this.height, this.transparent, 0);
    copy.holdsAlpha = this.holdsAlpha;
    if (this.solidPixel !== null) {
      copy.solid = this.solid;
      return copy;
    }

    const pixels = this.current;
    if (copy.solid === null) {
      // The constructor already reserved a large clone's backing store.
      copy.cpu.set(pixels);
    } else if (this.exposed || this.writers) {
      // A caller or an in-progress write can still change this array.
      copy.cpu = copyOf(pixels);
    } else {
      this.shared = true;
      copy.shared = true;
      copy.cpu = pixels;
    }

    copy.solid = null;
    return copy;
  }

  dispose(): void {
    if (
      !this.shared &&
      !this.exposed &&
      !this.writers &&
      this.cpu.length &&
      this.cpu.byteLength <= 1 << 20
    ) {
      spare = this.cpu;
    }

    this.pixels = new Uint32Array(0);
    this.placed = null;
    this.sheet = null;
    this.opaqueCopy = null;
    for (const copy of this.copies) {
      copy.destroy();
    }

    this.copies.clear();
    this.gpu = null;
    this.disposed = true;
    this.changed();
  }

  /** A full level already available to a clipped draw. */
  get cachedHalf(): BitmapStore | null {
    return this.smaller;
  }

  halfSize(): BitmapStore {
    if (!this.smaller) {
      this.mipWindow = null;
      this.smaller = this.halve(0, 0, this.width / 2, this.height / 2);
    }

    return this.smaller;
  }

  /** Larger clips benefit from the full native draw on reuse. A write resets the choice. */
  prefersClippedMip(destinationPixels: number): boolean {
    return destinationPixels <= 1024 || this.mipWindow === null;
  }

  /** Only the requested texels of a mip, still rounding at every halving. Keep the last
   * window for repeated draws, releasing it with the same writes as the full levels. */
  clippedMip(factor: number, rect: PixelRect): BitmapStore {
    const kept = this.mipWindow;
    const { x, y, width, height } = rect;
    if (
      kept?.factor === factor &&
      kept.x === x &&
      kept.y === y &&
      kept.bitmap.width === width &&
      kept.bitmap.height === height
    ) {
      return kept.bitmap;
    }

    const half = factor / 2;
    let bitmap = this.halve(x * factor, y * factor, width * half, height * half);
    while (bitmap.width > width) {
      bitmap = bitmap.halfSize();
    }

    this.mipWindow = { x, y, factor, bitmap };
    return bitmap;
  }

  /** Reduce the region starting at (x, y) to width × height premultiplied samples. */
  private halve(x: number, y: number, width: number, height: number): BitmapStore {
    const solid = this.solidPixel;
    if (solid !== null) {
      const bitmap = new BitmapStore(width, height, this.transparent, 0);
      bitmap.solid = this.holdsAlpha ? (solid | 0xff000000) >>> 0 : solid;
      return bitmap;
    }

    // Erase can leave alpha in an opaque source. For drawing, forcing alpha after the
    // average is equivalent to making every input opaque and avoids a whole-source copy.
    const from = this.readable;
    const opaque = this.holdsAlpha ? 0xff000000 : 0;
    const pixels = new Uint32Array(width * height);
    for (let row = 0; row < height; row++) {
      let i = (y + row * 2) * this.width + x;
      const end = (row + 1) * width;
      for (let j = row * width; j < end; j++, i += 2) {
        const a = from[i];
        const b = from[i + 1];
        const c = from[i + this.width];
        const d = from[i + this.width + 1];
        const rb = (a & 0xff00ff) + (b & 0xff00ff) + (c & 0xff00ff) + (d & 0xff00ff);
        const ag =
          ((a >>> 8) & 0xff00ff) +
          ((b >>> 8) & 0xff00ff) +
          ((c >>> 8) & 0xff00ff) +
          ((d >>> 8) & 0xff00ff);
        pixels[j] = opaque | ((rb >>> 2) & 0xff00ff) | (((ag >>> 2) & 0xff00ff) << 8);
      }
    }

    return new BitmapStore(width, height, this.transparent, 0, pixels);
  }

  /**
   * A change, counted and told: anywhere in the store, or within `area`
   * alone, which lies in it, so that a texture uploads no more (changedSince).
   */
  changed(area: PixelRect | null = null): void {
    if (area) {
      this.mark(area.x, area.y, area.width, area.height);
    } else {
      this.countFrom(this.version + 1);
    }

    this.counted();
  }

  /** `changed` within a rect given by its numbers, as a copy of a few pixels makes none. */
  changedIn(x: number, y: number, width: number, height: number): void {
    this.mark(x, y, width, height);
    this.counted();
  }

  /** A change marked: counted, and told to each Bitmap showing the store, but once a round (`noticeRound`). */
  private counted(): void {
    this.smaller = null;
    this.mipWindow = null;
    this.version++;
    // Disposed, they are told whatever they were told: what they show is gone.
    if (this.noticed === noticeRound && !this.disposed) {
      return;
    }

    this.noticed = noticeRound;
    for (const ref of this.views) {
      const view = ref.deref();
      if (view) {
        view.pixelsChanged(this.disposed);
      } else {
        this.views.delete(ref);
      }
    }
  }
}
