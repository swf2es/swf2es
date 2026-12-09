import { Context3DError } from "../errors.js";

/** WebGL accepts at most 255 bytes between vertices. Keep the AS3 layout on the
 * CPU and pack each bound attribute into its own part of the existing GPU buffer. */
export class WideVertices {
  readonly bytes: Uint8Array;
  private readonly words: Uint32Array;
  private readonly scratch: Uint32Array;

  constructor(
    private readonly count: number,
    private readonly stride: number,
  ) {
    this.words = new Uint32Array(count * stride);
    this.bytes = new Uint8Array(this.words.buffer);
    this.scratch = new Uint32Array(Math.min(count, 4096) * 4);
  }

  pack(gl: WebGL2RenderingContext, slot: number, offset: number, width: number): number {
    // A uint16 index can only address the first 65536 entries. Sixteen attributes
    // of up to four words fit in the allocation at any supported wide stride.
    const count = Math.min(this.count, 65536);
    const base = slot * count * 16;
    const batch = Math.floor(this.scratch.length / width);
    for (let first = 0; first < count; first += batch) {
      const n = Math.min(batch, count - first);
      let src = first * this.stride + offset;
      let dest = 0;
      if (width === 4) {
        for (let i = 0; i < n; i++, src += this.stride, dest += 4) {
          this.scratch[dest] = this.words[src];
          this.scratch[dest + 1] = this.words[src + 1];
          this.scratch[dest + 2] = this.words[src + 2];
          this.scratch[dest + 3] = this.words[src + 3];
        }
      } else {
        for (let i = 0; i < n; i++, src += this.stride) {
          for (let j = 0; j < width; j++) {
            this.scratch[dest++] = this.words[src + j];
          }
        }
      }

      gl.bufferSubData(gl.ARRAY_BUFFER, base + first * width * 4, this.scratch, 0, dest);
    }

    return base;
  }
}

/** WebGL2 treats 0xffff as primitive restart in a 16-bit index buffer. Stage3D
 * can address that vertex. Stream those draws in complete triangles as uint32. */
export class HighIndices {
  readonly handle: WebGLBuffer;
  private readonly scratch = new Uint32Array(4095);

  constructor(gl: WebGL2RenderingContext) {
    const handle = gl.createBuffer();
    if (!handle) {
      throw new Context3DError("bufferAllocation", "Context3D cannot allocate draw indices");
    }

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, handle);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.scratch.byteLength, gl.STREAM_DRAW);
    if (
      gl.getBufferParameter(gl.ELEMENT_ARRAY_BUFFER, gl.BUFFER_SIZE) !== this.scratch.byteLength
    ) {
      gl.deleteBuffer(handle);
      throw new Context3DError("bufferAllocation", "Context3D cannot allocate draw indices");
    }

    this.handle = handle;
  }

  draw(gl: WebGL2RenderingContext, indices: Uint16Array, first: number, count: number): void {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.handle);
    for (let offset = 0; offset < count; offset += this.scratch.length) {
      const n = Math.min(count - offset, this.scratch.length);
      for (let i = 0; i < n; i++) {
        this.scratch[i] = indices[first + offset + i];
      }

      gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, this.scratch, 0, n);
      gl.drawElements(gl.TRIANGLES, n, gl.UNSIGNED_INT, 0);
    }
  }
}
