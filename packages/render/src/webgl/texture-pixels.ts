// The texels of BitmapData's textures on the GPU, whose newest pixels may be there alone: read back,
// cleared and copied in place. The backend keeps these calls to a live context and uploads what the
// registry holds waiting first.
import type { GlState } from "@swf2es/context3d/device";
import type { GpuTextures } from "./gpu-textures.js";
import type { TargetPool } from "./targets.js";

/** Reads, fills and copies of the registry's textures (GpuTextures), by their ids, through framebuffers onto them. */
export class TexturePixels {
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly state: GlState,
    private readonly gpu: GpuTextures,
    /** Where a copy of a texture into itself goes between. */
    private readonly pool: TargetPool,
  ) {}

  /**
   * Texture `id`'s `width` by `height` texels read back, premultiplied RGBA
   * row by row; null without the texture.
   */
  readTexture(id: number, width: number, height: number): Uint8Array | null {
    const framebuffer = this.gpu.framebuffer(id);
    if (!framebuffer) {
      return null;
    }

    const bytes = new Uint8Array(width * height * 4);
    this.state.bindFramebuffer(framebuffer);
    this.gl.readPixels(0, 0, width, height, this.gl.RGBA, this.gl.UNSIGNED_BYTE, bytes);
    return bytes;
  }

  /**
   * Several textures read back as readTexture does one, into one buffer of
   * the GPU's and from there at once: they wait for its queue once, where
   * each read alone would. Null as well where the GPU has no memory for the
   * buffer, or lost its context on the way.
   */
  readTextures(
    reads: readonly { id: number; width: number; height: number }[],
  ): readonly Uint8Array[] | null {
    const { gl } = this;
    let size = 0;
    for (const { width, height } of reads) {
      size += width * height * 4;
    }

    const all = new Uint8Array(size);
    const buffer = gl.createBuffer();
    let at = 0;
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
      for (const { id, width, height } of reads) {
        const framebuffer = this.gpu.framebuffer(id);
        if (!framebuffer) {
          return null;
        }

        this.state.bindFramebuffer(framebuffer);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, at);
        at += width * height * 4;
      }

      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, all);
    } finally {
      // Left bound, every later read into an array would be refused.
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.deleteBuffer(buffer);
    }

    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) {
      return null;
    }

    // Each its own bytes, so that one kept does not keep them all.
    at = 0;
    return reads.map(({ width, height }) => {
      const start = at;
      at += width * height * 4;
      return all.slice(start, at);
    });
  }

  /**
   * Texture `id`'s `width` by `height` texels at (x, y) cleared to `pixel`,
   * premultiplied ARGB, which comes back exactly; false without the texture.
   */
  fillTexture(
    id: number,
    x: number,
    y: number,
    width: number,
    height: number,
    pixel: number,
  ): boolean {
    const framebuffer = this.gpu.framebuffer(id);
    if (!framebuffer) {
      return false;
    }

    this.clearRect(framebuffer, x, y, width, height, pixel);
    return true;
  }

  /** A texture of one colour, `width` by `height`, made: cleared to it (GpuTextures' uploadTextures). */
  readonly clearTexture = (id: number, width: number, height: number, pixel: number) => {
    const framebuffer = this.gpu.framebuffer(id);
    if (framebuffer) {
      this.clearRect(framebuffer, 0, 0, width, height, pixel);
    }
  };

  /** `width` by `height` texels at (x, y) of `framebuffer` cleared to `pixel`, premultiplied ARGB, exactly. */
  private clearRect(
    framebuffer: WebGLFramebuffer,
    x: number,
    y: number,
    width: number,
    height: number,
    pixel: number,
  ): void {
    const gl = this.gl;
    this.state.bindFramebuffer(framebuffer);
    this.state.colorMask(15);
    this.state.scissor([x, y, width, height]);
    gl.clearColor(
      ((pixel >>> 16) & 0xff) / 255,
      ((pixel >>> 8) & 0xff) / 255,
      (pixel & 0xff) / 255,
      (pixel >>> 24) / 255,
    );
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.state.scissor(null);
  }

  /**
   * Texture `from`'s `width` by `height` texels at (x, y) copied to (dx, dy)
   * of texture `to`, replacing what was there: as a memmove where they are
   * one texture, through a layer of its own, as a texture copied into
   * itself is GL's feedback loop. False without either texture.
   */
  copyTexture(
    from: number,
    x: number,
    y: number,
    width: number,
    height: number,
    to: number,
    dx: number,
    dy: number,
  ): boolean {
    const gl = this.gl;
    const source = this.gpu.framebuffer(from);
    const target = source ? this.gpu.framebuffer(to) : null;
    if (!source || !target) {
      return false;
    }

    this.state.scissor(null);
    if (from !== to) {
      this.blit(source, x, y, target, dx, dy, width, height);
      return true;
    }

    const between = this.pool.takeLayer(width, height);
    this.state.bindFramebuffer(between.framebuffer);
    gl.invalidateSubFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0], 0, 0, width, height);
    this.blit(source, x, y, between.framebuffer, 0, 0, width, height);
    this.blit(between.framebuffer, 0, 0, target, dx, dy, width, height);
    this.pool.giveLayer(between);
    return true;
  }

  /** `width` by `height` texels at (x, y) of `from` blitted to (dx, dy) of `to`, the state cache's binding `to` after. */
  blit(
    from: WebGLFramebuffer,
    x: number,
    y: number,
    to: WebGLFramebuffer,
    dx: number,
    dy: number,
    width: number,
    height: number,
  ): void {
    const gl = this.gl;
    this.state.bindFramebuffer(to);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from);
    gl.blitFramebuffer(
      x,
      y,
      x + width,
      y + height,
      dx,
      dy,
      dx + width,
      dy + height,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST,
    );
    // Bound as the state cache has it.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, to);
  }
}
