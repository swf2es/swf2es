// The texture draws go to: chosen, with the framebuffers and depth it needs, and made whole again as
// drawing into it ends, resolved and its smaller levels made.

import { compressedFormat, type Texture3D, type TextureFormat } from "../backend.js";
import { Context3DError } from "../errors.js";

import type { WebGLContext3D } from "./context.js";
import {
  prepareMultisample,
  releaseMultisample,
  resolveTarget,
  targetFramebuffer,
} from "./multisample.js";
import { applyScissor } from "./scissor.js";
import { range } from "./state.js";
import type { TextureState } from "./textures.js";

export function selectRenderTarget(
  ctx: WebGLContext3D,
  texture: Texture3D | null,
  depth: boolean,
  face: number,
  antiAlias: number,
): void {
  ctx.alive();
  if (texture) {
    range(face, 1, texture.cube ? 6 : 1);
  }
  if (
    texture === ctx.renderTexture &&
    (!texture ||
      (depth === ctx.renderDepth &&
        face === ctx.renderFace &&
        antiAlias === ctx.textureState(texture).antiAlias))
  ) {
    return;
  }

  const gl = ctx.gl;
  if (texture) {
    ctx.textureState(texture);
    if (compressedFormat(texture.format)) {
      throw new Context3DError(
        "operation",
        "Context3D experiment: compressed textures are no render targets",
      );
    }
    renderFormat(ctx, texture.format);
  }
  const samples = texture ? ctx.gpu.samples(antiAlias, depth) : 0;
  finishTarget(ctx);
  if (texture) {
    const state = ctx.textureState(texture);
    const singleDepth = depth && samples === 0;

    let framebuffer = state.framebuffer;
    let mipFramebuffer = state.mipFramebuffer;
    let depthBuffer = state.depthBuffer;
    try {
      framebuffer ??= gl.createFramebuffer();
      if (!framebuffer) {
        throw new Context3DError(
          "operation",
          "Context3D experiment: cannot create texture framebuffer",
        );
      }
      if (texture.cube && !mipFramebuffer) {
        mipFramebuffer = gl.createFramebuffer();
        if (!mipFramebuffer) {
          throw new Context3DError(
            "operation",
            "Context3D experiment: cannot create cube mip framebuffer",
          );
        }
      }
      ctx.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        texture.cube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + face : gl.TEXTURE_2D,
        state.handle,
        0,
      );
      if (singleDepth && !depthBuffer) {
        if (
          ctx.allocated.targetDepthBytes + texture.width * texture.height * 4 >
          ctx.limits.maxTargetDepthBytes
        ) {
          throw new Context3DError("limit", "Context3D experiment: target depth memory limit");
        }
        depthBuffer = gl.createRenderbuffer();
        if (!depthBuffer) {
          throw new Context3DError(
            "operation",
            "Context3D experiment: cannot create texture depth buffer",
          );
        }
        gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, texture.width, texture.height);
      }
      gl.framebufferRenderbuffer(
        gl.FRAMEBUFFER,
        gl.DEPTH_STENCIL_ATTACHMENT,
        gl.RENDERBUFFER,
        singleDepth ? depthBuffer : null,
      );
      if (
        (!state.framebuffer || (singleDepth && !state.depthBuffer)) &&
        gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE
      ) {
        throw new Context3DError(
          "operation",
          "Context3D experiment: incomplete texture framebuffer",
        );
      }
      if (samples) {
        prepareMultisample(ctx, texture, state, samples, depth);
      }
    } catch (error) {
      if (framebuffer !== state.framebuffer) {
        gl.deleteFramebuffer(framebuffer);
      } else if (framebuffer) {
        ctx.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          texture.cube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + state.face : gl.TEXTURE_2D,
          state.handle,
          0,
        );
        // Restore the attachment if this was the currently selected target.
        gl.framebufferRenderbuffer(
          gl.FRAMEBUFFER,
          gl.DEPTH_STENCIL_ATTACHMENT,
          gl.RENDERBUFFER,
          state.depthAttached ? state.depthBuffer : null,
        );
      }
      if (mipFramebuffer !== state.mipFramebuffer) {
        gl.deleteFramebuffer(mipFramebuffer);
      }
      if (depthBuffer !== state.depthBuffer) {
        gl.deleteRenderbuffer(depthBuffer);
      }
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      restoreTargetFramebuffer(ctx);
      applyScissor(ctx);
      throw error;
    }

    if (depthBuffer && !state.depthBuffer) {
      ctx.allocated.targetDepthBytes += texture.width * texture.height * 4;
      gl.disable(gl.SCISSOR_TEST);
      gl.depthMask(true);
      gl.clearDepth(1);
      gl.clearStencil(0);
      gl.stencilMask(255);
      gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.depthMask(ctx.depthWrite);
      gl.stencilMask(ctx.stencilWrite);
    }
    state.framebuffer = framebuffer;
    state.mipFramebuffer = mipFramebuffer;
    state.face = face;
    state.depthAttached = singleDepth;
    state.depthBuffer = depthBuffer;
    state.samples = samples;
    state.antiAlias = antiAlias;
    if (samples && state.multisample && state.multisample.face !== face) {
      state.multisample.face = face;
      state.multisample.valid = false;
    }
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  }

  ctx.renderTexture = texture;
  ctx.renderFace = texture ? face : 0;
  ctx.renderDepth = texture !== null && depth;
  gl.frontFace(texture ? gl.CCW : gl.CW);
  applyScissor(ctx);
}

/** Half floats are drawn into where the GPU's WebGL renders float colour, as every desktop one does. */
export function renderFormat(ctx: WebGLContext3D, format: TextureFormat): void {
  if (format !== "rgbaHalfFloat") {
    return;
  }

  if (!ctx.gpu.drawsFloats()) {
    throw new Context3DError("unsupported", "Context3D: this GPU draws into no half floats");
  }
}

/** Restore the selected target after an allocation failed. */
export function restoreTargetFramebuffer(ctx: WebGLContext3D): void {
  const framebuffer = ctx.renderTexture
    ? targetFramebuffer(ctx.textureState(ctx.renderTexture))
    : ctx.framebuffer;
  ctx.bindFramebuffer(ctx.gl.FRAMEBUFFER, framebuffer);
}

export function changedTarget(ctx: WebGLContext3D): void {
  for (let i = 0; ctx.outputsBound && i < ctx.outputs.length; i++) {
    const output = ctx.outputs[i];
    if (output) {
      ctx.textureState(output).dirty = true;
    }
  }
  if (ctx.renderTexture) {
    const state = ctx.textureState(ctx.renderTexture);
    state.dirty = true;
    if (state.multisample) {
      if (state.samples) {
        state.multisample.dirty = true;
      } else {
        state.multisample.valid = false;
      }
    }
  } else {
    ctx.resolveDirty = true;
  }
}

export function finishTarget(ctx: WebGLContext3D): void {
  if (ctx.renderTexture) {
    finishTexture(ctx, ctx.renderTexture, ctx.renderFace);
  }
  for (let i = 0; i < ctx.outputs.length; i++) {
    const output = ctx.outputs[i];
    if (output) {
      finishTexture(ctx, output, ctx.outputFaces[i]);
    }
  }
}

/** A texture drawn into made whole again: resolved, and its smaller levels made or due. */
export function finishTexture(ctx: WebGLContext3D, texture: Texture3D, renderFace: number): void {
  const state = ctx.textureState(texture);
  if (state.dirty) {
    const gl = ctx.gl;
    ctx.drawState.forget();
    ctx.texturesApplied[0] = 0;
    resolveTarget(ctx.gl, texture, state, renderFace, ctx.scissor);
    gl.activeTexture(gl.TEXTURE0);
    if (texture.cube) {
      // An extra colour output may never have been a target of its own.
      state.framebuffer ??= gl.createFramebuffer();
      state.mipFramebuffer ??= gl.createFramebuffer();
      // generateMipmap(CUBE_MAP) would overwrite manually uploaded mips on
      // untouched faces. AIR regenerates only the face just rendered.
      gl.disable(gl.SCISSOR_TEST);
      const face = gl.TEXTURE_CUBE_MAP_POSITIVE_X + renderFace;
      // The base-size depth attachment cannot accompany smaller mip images.
      ctx.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);
      if (state.depthAttached) {
        gl.framebufferRenderbuffer(
          gl.FRAMEBUFFER,
          gl.DEPTH_STENCIL_ATTACHMENT,
          gl.RENDERBUFFER,
          null,
        );
      }
      for (let level = 1; level < texture.levels; level++) {
        ctx.bindFramebuffer(gl.READ_FRAMEBUFFER, state.framebuffer);
        gl.framebufferTexture2D(
          gl.READ_FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          face,
          state.handle,
          level - 1,
        );
        ctx.bindFramebuffer(gl.DRAW_FRAMEBUFFER, state.mipFramebuffer);
        gl.framebufferTexture2D(
          gl.DRAW_FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          face,
          state.handle,
          level,
        );
        const size = texture.width >> level;
        gl.blitFramebuffer(
          0,
          0,
          size * 2,
          size * 2,
          0,
          0,
          size,
          size,
          gl.COLOR_BUFFER_BIT,
          gl.LINEAR,
        );
      }
      ctx.bindFramebuffer(gl.FRAMEBUFFER, state.framebuffer);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_CUBE_MAP_POSITIVE_X + state.face,
        state.handle,
        0,
      );
      if (state.depthAttached) {
        gl.framebufferRenderbuffer(
          gl.FRAMEBUFFER,
          gl.DEPTH_STENCIL_ATTACHMENT,
          gl.RENDERBUFFER,
          state.depthBuffer,
        );
      }
    } else if (!texture.rectangle) {
      state.halvingDue = true;
      if (state.mipsRead) {
        halveDrawn(ctx, state, 0);
      }
    }
    state.uploaded[renderFace] = (1 << texture.levels) - 1;
    state.dirty = false;
  }
}

/**
 * The smaller levels of a texture drawn into, which AIR makes as the drawing ends. They are
 * put off until a draw reads them or an upload may replace one, as most such textures are
 * read at their full size alone; it leaves the texture bound to `unit`.
 */
export function halveDrawn(ctx: WebGLContext3D, state: TextureState, unit: number): void {
  if (!state.halvingDue) {
    return;
  }

  const gl = ctx.gl;
  state.halvingDue = false;
  ctx.texturesApplied[unit] = 0;
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, state.handle);
  // GL halves from the base level down, and what was drawn is level 0.
  if (state.base !== 0) {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, 0);
    state.base = 0;
  }
  gl.generateMipmap(gl.TEXTURE_2D);
}

/** A disposed texture no longer drawn into, and what was made to draw into it given back. */
export function releaseTarget(ctx: WebGLContext3D, texture: Texture3D, state: TextureState): void {
  const gl = ctx.gl;
  if (ctx.renderTexture === texture) {
    ctx.renderTexture = null;
    ctx.renderDepth = false;
    ctx.bindFramebuffer(gl.FRAMEBUFFER, ctx.framebuffer);
    gl.frontFace(gl.CW);
    applyScissor(ctx);
  }

  gl.deleteFramebuffer(state.framebuffer);
  gl.deleteFramebuffer(state.mipFramebuffer);
  gl.deleteRenderbuffer(state.depthBuffer);
  if (state.multisample) {
    releaseMultisample(ctx, texture, state.multisample);
    state.multisample = null;
  }
  if (state.depthBuffer) {
    ctx.allocated.targetDepthBytes -= texture.width * texture.height * 4;
  }
  state.framebuffer = null;
  state.mipFramebuffer = null;
  state.depthBuffer = null;
}
