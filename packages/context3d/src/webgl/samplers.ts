// GL's sampler objects for what AGAL's samplers ask: one for each wrap, filter and mip filter
// together, made at its first use and kept for the context's life.

import { Context3DError } from "../errors.js";

import type { WebGLContext3D } from "./context.js";

export function samplerOf(ctx: WebGLContext3D, index: number): WebGLSampler {
  let sampler = ctx.samplers[index];
  if (!sampler) {
    const gl = ctx.gl;
    sampler = gl.createSampler();
    if (!sampler) {
      throw new Context3DError("operation", "Context3D experiment: cannot create sampler");
    }

    const mode = (index >>> 2) & 7;
    const linear = mode !== 0;
    const filter = linear ? gl.LINEAR : gl.NEAREST;
    let minFilter: number = filter;
    switch (index >>> 5) {
      case 1:
        minFilter = linear ? gl.LINEAR_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_NEAREST;
        break;
      case 2:
        minFilter = linear ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR;
        break;
    }
    gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, filter);
    if (mode > 1) {
      if (ctx.anisotropy === undefined) {
        ctx.anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
        if (ctx.anisotropy) {
          ctx.maxAnisotropy = gl.getParameter(ctx.anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
        }
      }

      if (ctx.anisotropy) {
        gl.samplerParameterf(
          sampler,
          ctx.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(1 << (mode - 1), ctx.maxAnisotropy),
        );
      }
    }
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, index & 1 ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, index & 2 ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(
      sampler,
      gl.TEXTURE_WRAP_R,
      (index & 3) === 3 ? gl.REPEAT : gl.CLAMP_TO_EDGE,
    );
    ctx.samplers[index] = sampler;
  }

  return sampler;
}
