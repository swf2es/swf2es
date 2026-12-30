// The registry's textures as native's raster kernel takes them. The CPU backend's fills name a
// texture by its registry's id; `textureOf` tells the kernel its size, its version and where its
// pixels are, of which the kernel keeps a copy in its instance by id, generation and version.
import type { RasterKernel, RasterTexture } from "@swf2es/native/render";
import { RAMP_BYTES, RAMP_COUNT, RAMP_STOPS, rampOf } from "../ramps.js";
import { LINE_TEXELS, LITTLE_ENDIAN, type TextureData, type Textures } from "../textures.js";

/** The widest and tallest texture the kernel reads (raster.zig's max_texture). */
export const TEXTURE_SIDE = 32767;

/** A ramp built from its record (rampOf): its 256 texels, RGBA bytes, as of the texture's version. */
interface BuiltRamp {
  bytes: Uint8Array;
  words: Uint32Array;
  version: number;
}

/**
 * What the kernel is told of each texture of one registry, and the ramps
 * built for it.
 *
 * Alone, a texture's pixels stay its registry's. When a GPU shares the
 * registries it lets them go after upload, and the CPU can ask the owner
 * for them.
 *
 * A gradient's ramp, a line of the lines' texture on the GPU, built there
 * from its record (Textures.addRamp), is built here from the same record
 * by rampOf, the GPU's entries byte for byte, and given to the kernel as a
 * texture of its own, 256 texels by 1, which the row's line reads the one
 * row of; a radial gradient's fill reads it at each sample's own place
 * (the kernel's RASTER_RADIAL).
 */
export class TextureSources {
  /** The registry of the draw under way, which `load` reads. */
  private reading: Textures | null = null;
  private readonly load = (id: number): Uint8Array | null => {
    const bytes = this.reading?.read(id)?.pixels;
    return bytes instanceof Uint8Array ? bytes : null;
  };
  /** Only the registry owns these pixels once the snapshot ends. */
  private readonly borrowed: number[] = [];
  /**
   * Only the registry the copies belong to. A WeakRef would keep each
   * registry alive until a synchronous batch of draws yields.
   */
  private registry: WeakSet<Textures> | null = null;
  /** Each texture as the kernel is told of it, by id: one object a texture, filled as it is named. */
  private readonly told: (RasterTexture | undefined)[] = [];
  /** The ramps built from their records, by their textures' ids. */
  private readonly ramps: (BuiltRamp | undefined)[] = [];

  constructor(
    private readonly kernel: RasterKernel,
    /** Whether no GPU shares the registry (drainsRegistries), and lets pixels go once uploaded. */
    private readonly drains: boolean,
  ) {}

  /** The next draws' registry: another than the last's shares no copy or ramp with it. */
  follow(textures: Textures): void {
    // A host can use the backend with another view. Its first texture
    // can match every field of a cached one from the last view.
    if (!this.registry?.has(textures)) {
      if (this.registry) {
        this.kernel.release();
        this.ramps.length = 0;
        this.told.length = 0;
      }
      this.registry = new WeakSet([textures]);
    }
  }

  /** The draw reads `textures` from here on, till `endDraw`. */
  beginDraw(textures: Textures): void {
    this.reading = textures;
  }

  /** Also run after a refusal or exception, and for a draw that never began. */
  endDraw(textures: Textures): void {
    this.reading = null;
    const borrowed = this.borrowed;
    for (let i = 0; i < borrowed.length; i++) {
      const texture = this.told[borrowed[i]];
      if (texture) {
        texture.pixels = null;
      }
    }

    borrowed.length = 0;
    textures.endReads();
  }

  /** The ramps let go of with the kernel's instance, whose copies of the rest go with it. */
  release(): void {
    this.ramps.length = 0;
  }

  /** Nothing of a registry held on to, as the backend is destroyed. */
  forget(): void {
    this.registry = null;
    this.told.length = 0;
  }

  /** A texture let go of by either a shared registry or the CPU's own. */
  drop(id: number): void {
    this.kernel.dropTexture(id);
    this.told[id] = undefined;
    this.ramps[id] = undefined;
  }

  /**
   * A fill can reuse its descriptor after WebGL releases the upload.
   * Keep the loader even if a filtered layer evicts the instance between
   * the probe and the fill. The kernel can then reload or refuse the draw.
   * Filter maps still need JS bytes in chainRuns.
   */
  deferred(textures: Textures, id: number): boolean {
    const texture = this.told[id];
    if (!texture?.load) {
      return false;
    }

    const data = textures.get(id);
    return (
      !!data?.recover &&
      !data.ramp &&
      data.fill === null &&
      texture.width === data.width &&
      texture.height === data.height &&
      texture.version === textures.version(id) &&
      texture.generation === textures.generation(id)
    );
  }

  /**
   * Texture `id` as the kernel takes it, its pixels where the registry holds
   * them now, or for a ramp's record the ramp built from it; null for one
   * that is gone.
   */
  textureOf(textures: Textures, id: number): RasterTexture | null {
    let texture = this.told[id];
    if (texture && this.deferred(textures, id)) {
      return texture;
    }

    const data = textures.read(id);
    if (!data) {
      return null;
    }

    if (!texture) {
      texture = { id, generation: 0, version: 0, width: 0, height: 0, pixels: null, fill: 0 };
      this.told[id] = texture;
    }

    texture.generation = textures.generation(id);
    texture.version = textures.version(id);
    if (!texture.pixels && data.pixels) {
      this.borrowed.push(id);
    }
    texture.width = data.width;
    texture.height = data.height;
    texture.pixels = data.ramp
      ? this.builtRamp(id, data.pixels as Uint8Array, texture.version)
      : (data.pixels as Uint8Array | null);
    // Retain no owner or upload bytes. After the draw, load can get
    // the same version back should an instance be discarded mid-draw.
    texture.load =
      !this.drains && data.recover && !data.ramp && data.pixels ? this.load : undefined;
    texture.fill = data.fill ?? 0;
    return texture;
  }

  /**
   * The ramp `record` holds, texture `id`'s as of `version`, as the 256
   * texels the GPU builds of it: built by rampOf once a version, straight
   * into the bytes as words where the machine is little-endian.
   */
  private builtRamp(id: number, record: Uint8Array, version: number): Uint8Array {
    let ramp = this.ramps[id];
    if (!ramp) {
      const bytes = new Uint8Array(LINE_TEXELS * 4);
      ramp = { bytes, words: new Uint32Array(bytes.buffer), version: -1 };
      this.ramps[id] = ramp;
    }

    if (ramp.version !== version) {
      ramp.version = version;
      const { bytes, words } = ramp;
      rampOf(record, words, LITTLE_ENDIAN);
      if (!LITTLE_ENDIAN) {
        // ARGB words there: each read before its bytes are written over it.
        for (let i = 0; i < LINE_TEXELS; i++) {
          const pixel = words[i];
          bytes[i * 4] = pixel >>> 16;
          bytes[i * 4 + 1] = pixel >>> 8;
          bytes[i * 4 + 2] = pixel;
          bytes[i * 4 + 3] = pixel >>> 24;
        }
      }
    }

    return ramp.bytes;
  }
}

/** Check before recovering any pixels, since a source may require a GPU readback. */
export function fits(texture: TextureData): boolean {
  const { width, height } = texture;
  return (
    !texture.source &&
    width >= 1 &&
    height >= 1 &&
    width <= TEXTURE_SIDE &&
    height <= TEXTURE_SIDE &&
    (texture.line === undefined || (width === LINE_TEXELS && height === 1))
  );
}

/**
 * Whether the kernel reads `texture` from what its registry holds: bytes
 * for its size or one colour, within the kernel's limit, or a ramp's
 * record of 1 to RAMP_STOPS stops, which the backend builds the texels of.
 * A line is one of the lines' texture's only at its size, as it is added.
 */
export function readable(texture: TextureData): boolean {
  const { width, height, pixels } = texture;
  if (texture.ramp) {
    return (
      pixels instanceof Uint8Array &&
      pixels.length >= RAMP_BYTES &&
      pixels[RAMP_COUNT] >= 1 &&
      pixels[RAMP_COUNT] <= RAMP_STOPS
    );
  }

  return pixels
    ? pixels instanceof Uint8Array && pixels.length >= width * height * 4
    : texture.fill !== null;
}
