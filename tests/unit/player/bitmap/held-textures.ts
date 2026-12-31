// The textures of stores as a GPU holds them, for tests that hold them to
// the stores' pixels: the player's Paints and the renderer's uploads over a
// GL that keeps each texture's bytes, refusing an upload GL would.
import assert from "node:assert/strict";
import type { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { rgbaInto } from "../../../../packages/player/dist/bitmap/pixel-format.js";
import { Paints } from "../../../../packages/player/dist/scene/paints.js";
import { Textures } from "../../../../packages/render/dist/index.js";
import { GpuTextures } from "../../../../packages/render/dist/webgl/gpu-textures.js";

/** `store`'s pixels as the bytes a texture of it holds. */
export function bytesOf(store: BitmapStore): Uint8Array {
  const bytes = new Uint8Array(store.width * store.height * 4);
  rgbaInto(store.readable, bytes, store.holdsAlpha);
  return bytes;
}

/** Not deepEqual, which takes minutes to tell how two that differ do. */
export function alike(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.compare(a, b) === 0;
}

interface Texture {
  width: number;
  height: number;
  bytes: Uint8Array;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class HeldTextures {
  readonly textures = new Textures();
  readonly paints: Paints;
  /** Texels uploaded so far. */
  sent = 0;
  /** Whether what was drawn cannot be read back, as with a lost context. */
  unreadable = false;
  private readonly gpu: GpuTextures;
  private bound: Texture = { width: 0, height: 0, bytes: new Uint8Array(0) };
  private rowLength = 0;

  constructor() {
    const UNPACK_ROW_LENGTH = 0x0cf2;
    const gl = {
      UNPACK_ROW_LENGTH,
      createTexture: () => ({ width: 0, height: 0, bytes: new Uint8Array(0) }),
      deleteTexture() {},
      deleteFramebuffer() {},
      texParameteri() {},
      pixelStorei: (name: number, value: number) => {
        if (name === UNPACK_ROW_LENGTH) {
          this.rowLength = value;
        }
      },
      texImage2D: (...args: unknown[]) => {
        const texture = this.bound;
        texture.width = args[3] as number;
        texture.height = args[4] as number;
        texture.bytes = new Uint8Array(texture.width * texture.height * 4);
        if (args[8] instanceof Uint8Array) {
          this.write(0, 0, texture.width, texture.height, args[8], 0);
        }
      },
      texSubImage2D: (...args: unknown[]) => {
        const [x, y, width, height] = args.slice(2, 6) as number[];
        this.write(x, y, width, height, args[8] as Uint8Array, (args[9] as number) ?? 0);
      },
    } as unknown as ConstructorParameters<typeof GpuTextures>[0];
    const state = {
      bindTexture: (_unit: number, texture: Texture) => {
        this.bound = texture;
      },
      activeTexture() {},
      dropTexture() {},
      dropFramebuffer() {},
    } as unknown as ConstructorParameters<typeof GpuTextures>[1];
    this.gpu = new GpuTextures(gl, state);
    this.paints = new Paints(this.textures, {
      read: (id) => (this.unreadable ? null : this.held(id).bytes.slice()),
      readAll: (reads) =>
        this.unreadable ? null : reads.map(({ id }) => this.held(id).bytes.slice()),
      fill: (id, rect, pixel) => {
        this.flush();
        this.fill(this.held(id), rect, pixel);
        return true;
      },
      copy: (from, rect, to, dx, dy) => {
        this.flush();
        const { bytes, width } = this.held(from);
        const source = bytes.slice();
        const into = this.held(to);
        for (let row = 0; row < rect.height; row++) {
          const start = ((rect.y + row) * width + rect.x) * 4;
          const line = source.subarray(start, start + rect.width * 4);
          into.bytes.set(line, ((dy + row) * into.width + dx) * 4);
        }

        return true;
      },
    });
    this.paints.checked = true;
  }

  private held(id: number): Texture {
    return this.gpu.textures[id] as unknown as Texture;
  }

  private write(
    x: number,
    y: number,
    width: number,
    height: number,
    data: Uint8Array,
    offset: number,
  ): void {
    const texture = this.bound;
    const stride = (this.rowLength || width) * 4;
    assert.ok(x >= 0 && y >= 0 && width > 0 && height > 0, "an upload of nothing");
    assert.ok(x + width <= texture.width && y + height <= texture.height, "past the texture");
    assert.ok(stride >= width * 4, "rows closer than they are long");
    assert.ok(offset + (height - 1) * stride + width * 4 <= data.length, "past the pixels");
    for (let row = 0; row < height; row++) {
      const from = offset + row * stride;
      const line = data.subarray(from, from + width * 4);
      texture.bytes.set(line, ((y + row) * texture.width + x) * 4);
    }

    this.sent += width * height;
  }

  private fill(texture: Texture, rect: Rect, pixel: number): void {
    const texel = [(pixel >>> 16) & 255, (pixel >>> 8) & 255, pixel & 255, pixel >>> 24];
    for (let y = rect.y; y < rect.y + rect.height; y++) {
      for (let x = rect.x; x < rect.x + rect.width; x++) {
        texture.bytes.set(texel, (y * texture.width + x) * 4);
      }
    }
  }

  private flush(): void {
    this.gpu.uploadTextures(this.textures, (id, width, height, pixel) =>
      this.fill(this.held(id), { x: 0, y: 0, width, height }, pixel),
    );
  }

  /** `store`'s texture as a frame that shows it leaves it, its bytes. */
  shown(store: BitmapStore): Uint8Array {
    const { id } = this.paints.storeTexture(store);
    this.textures.use(id);
    this.flush();
    return this.held(id).bytes;
  }

  /** `store` shown by a frame still being made, which uploads nothing yet. */
  named(store: BitmapStore): void {
    this.textures.use(this.paints.storeTexture(store).id);
  }

  /** `rect` of `store` drawn on the GPU, of one premultiplied pixel. */
  draw(store: BitmapStore, rect: Rect, pixel: number): void {
    const { id } = this.paints.storeTexture(store);
    this.flush();
    this.fill(this.held(id), rect, pixel);
    this.paints.drawn(store);
  }

  /** `frames` ended, none of which draws anything. */
  frames(frames: number): void {
    for (let i = 0; i < frames; i++) {
      this.flush();
      this.textures.endFrame();
    }
  }

  /** The context lost, and given back empty. */
  lose(): void {
    this.textures.lost();
    this.gpu.setUp();
  }
}
