import { BitmapStore } from "../bitmap/bitmap.js";
import { premultiply } from "../bitmap/pixel-format.js";

/** A host-owned frame, valid until the next publish, including after a lost GL context. */
export interface VideoPicture {
  width: number;
  height: number;
  /** A canvas, video element or VideoFrame; ImageBitmaps must already be premultiplied. */
  image: TexImageSource;
  /** Camera frames are opaque; other sources must preserve alpha. */
  opaque?: boolean;
  /** Keep an independent image for detach; without this hook, detach clears the Video. */
  retain?(): VideoPicture;
  /** Straight RGBA, top row first, read on the CPU without a WebGL readback. */
  readPixels(): Uint8Array | Uint8ClampedArray;
}

/** A picture an embedded video's decoder gave: premultiplied RGBA, top row first, valid as a VideoPicture is. */
export interface DecodedPicture {
  width: number;
  height: number;
  pixels: Uint8Array;
}

export interface VideoView {
  pixelsChanged(disposed: boolean): void;
}

/** Shared by every Video attached to a capture; an embedded video's decoder has one of its own. */
export class VideoSource {
  private current: VideoPicture | DecodedPicture | null = null;
  private serial = 0;
  private cpu: BitmapStore | null = null;
  private cpuVersion = -1;
  readonly views = new Set<WeakRef<VideoView>>();
  /** The size its file told, which it has until its first picture; null for none. */
  declared: { width: number; height: number } | null = null;
  /** Whether the picture is of the file before, whose size is told no more. */
  private outdated = false;

  /** Its size as scripts see it, 0 for none yet. */
  get width(): number {
    return this.size?.width ?? 0;
  }

  get height(): number {
    return this.size?.height ?? 0;
  }

  private get size() {
    return (this.outdated ? null : this.current) ?? this.declared;
  }

  get picture(): VideoPicture | DecodedPicture | null {
    return this.current;
  }

  get version(): number {
    return this.serial;
  }

  /** Publish only when the image changes; null clears it when the source ends. */
  publish(picture: VideoPicture | DecodedPicture | null): void {
    if (
      picture &&
      (!Number.isInteger(picture.width) ||
        !Number.isInteger(picture.height) ||
        picture.width <= 0 ||
        picture.height <= 0)
    ) {
      throw new RangeError("Invalid video frame dimensions");
    }

    this.current = picture;
    this.outdated = false;
    this.serial++;
    if (!picture) {
      this.cpu = null;
    }
    for (const ref of this.views) {
      const view = ref.deref();
      if (view) {
        view.pixelsChanged(false);
      } else {
        this.views.delete(ref);
      }
    }
  }

  /** `picture` in the place of the one it has, which is the same: nothing is told, as nothing changes. */
  replace(picture: VideoPicture): void {
    this.current = picture;
  }

  /** Another file plays: its picture stays until that has one, but not its size. */
  outdate(): void {
    this.outdated = true;
    this.declared = null;
  }

  /** A detached Video owns a still image while its former source can be reused. */
  snapshot(): VideoSource | null {
    const picture = this.current;
    if (!picture) {
      return null;
    }

    const still =
      "pixels" in picture
        ? { ...picture, pixels: picture.pixels.slice() }
        : (picture.retain?.() ?? null);
    if (!still) {
      return null;
    }

    const source = new VideoSource();
    source.publish(still);

    return source;
  }

  /** Read at most once per published frame, only when a script asks for pixels. */
  bitmap(): BitmapStore | null {
    const picture = this.current;
    if (!picture) {
      return null;
    }
    if (this.cpuVersion === this.serial) {
      return this.cpu;
    }

    const decoded = "pixels" in picture;
    const bytes = decoded ? picture.pixels : picture.readPixels();
    if (bytes.length !== picture.width * picture.height * 4) {
      throw new RangeError("Invalid video frame pixels");
    }

    if (!this.cpu || this.cpu.width !== picture.width || this.cpu.height !== picture.height) {
      this.cpu = new BitmapStore(picture.width, picture.height, true, 0);
    }

    const store = this.cpu;
    const ready = decoded || picture.opaque;
    const pixels = store.pixels;
    for (let i = 0; i < pixels.length; i++) {
      const at = i * 4;
      const pixel =
        (bytes[at + 3] << 24) | (bytes[at] << 16) | (bytes[at + 1] << 8) | bytes[at + 2];
      pixels[i] = ready ? pixel : premultiply(pixel);
    }

    store.changed();
    this.cpuVersion = this.serial;
    return store;
  }
}
