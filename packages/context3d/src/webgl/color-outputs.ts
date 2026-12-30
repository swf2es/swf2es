// The colour outputs beside a target's own, 1 to 3: the textures they draw into, attached to the
// target's framebuffer as it is next drawn into.

import { compressedFormat, type Texture3D } from "../backend.js";
import { Context3DError } from "../errors.js";

import type { WebGLContext3D } from "./context.js";
import { range } from "./state.js";
import { finishTexture, renderFormat, restoreTargetFramebuffer } from "./targets.js";
import type { TextureState } from "./textures.js";

export function selectColorOutput(
  ctx: WebGLContext3D,
  index: number,
  texture: Texture3D | null,
  face: number,
): void {
  ctx.alive();
  range(index - 1, 1, ctx.outputs.length);
  if (texture) {
    ctx.textureState(texture);
    range(face, 1, texture.cube ? 6 : 1);
    if (compressedFormat(texture.format)) {
      throw new Context3DError(
        "operation",
        "Context3D experiment: compressed textures are no render targets",
      );
    }
    renderFormat(ctx, texture.format);
  }
  if (ctx.outputs[index - 1] === texture && ctx.outputFaces[index - 1] === face) {
    return;
  }

  const previous = ctx.outputs[index - 1];
  if (previous) {
    finishTexture(ctx, previous, ctx.outputFaces[index - 1]);
  }
  ctx.outputs[index - 1] = texture;
  ctx.outputFaces[index - 1] = texture ? face : 0;
  ctx.outputsChanged = true;
  ctx.outputsBound = outputMask(ctx) !== 0;
}

/**
 * The current target's framebuffer with the extra colour outputs attached, or without
 * them: its draws write every output bound, and a program's unwritten ones are refused
 * before they draw.
 */
export function attachOutputs(ctx: WebGLContext3D, state: TextureState | null): void {
  const want = state ? outputMask(ctx) : 0;
  if (!state || (!ctx.outputsChanged && state.outputs === want)) {
    return;
  }
  if (want && state.samples) {
    throw new Context3DError("unsupported", "Context3D: antialiased colour outputs");
  }

  const gl = ctx.gl;
  const buffers: number[] = [gl.COLOR_ATTACHMENT0];
  for (let i = 0; i < ctx.outputs.length; i++) {
    const output = ctx.outputs[i];
    const attached = output ? ctx.textureState(output) : null;
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT1 + i,
      output?.cube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + ctx.outputFaces[i] : gl.TEXTURE_2D,
      attached?.handle ?? null,
      0,
    );
    if (attached) {
      attached.output = true;
    }

    buffers.push(output ? gl.COLOR_ATTACHMENT1 + i : gl.NONE);
  }
  gl.drawBuffers(buffers);
  state.outputs = want;
  ctx.outputsChanged = false;
}

/** A disposed texture no longer a colour output, of the target or of one drawn into before. */
export function releaseOutput(ctx: WebGLContext3D, texture: Texture3D, state: TextureState): void {
  for (let i = 0; i < ctx.outputs.length; i++) {
    if (ctx.outputs[i] === texture) {
      ctx.outputs[i] = null;
      ctx.outputsChanged = true;
      ctx.outputsBound = outputMask(ctx) !== 0;
    }
  }
  if (state.output) {
    detachOutputs(ctx);
  }
}

/**
 * The extra colour outputs taken off every target drawn into with some, as one of them is
 * disposed: a target not drawn into since would keep its storage, as WebGL does a deleted
 * texture's while a framebuffer has it.
 */
function detachOutputs(ctx: WebGLContext3D): void {
  const gl = ctx.gl;
  for (const state of ctx.textures.values()) {
    if (state.outputs > 0 && state.framebuffer) {
      ctx.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);
      for (let i = 0; i < ctx.outputs.length; i++) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1 + i, gl.TEXTURE_2D, null, 0);
      }

      state.outputs = -1;
    }
  }

  restoreTargetFramebuffer(ctx);
}

/** The extra colour outputs bound, a bit each from output 1. */
function outputMask(ctx: WebGLContext3D): number {
  let mask = 0;
  for (let i = 0; i < ctx.outputs.length; i++) {
    if (ctx.outputs[i]) {
      mask |= 1 << i;
    }
  }

  return mask;
}
