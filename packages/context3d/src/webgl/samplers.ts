// GL's sampler objects for what AGAL's samplers ask: one for each wrap, filter and mip filter
// together, made at its first use and kept for the context's life.

import { Context3DError } from "../errors.js";

import type { WebGLContext3D } from "./context.js";

/**
 * The sampler for a slot's packed `state`: from its lowest bit, two of wrap, three of filter and
 * two of mip filter, each an index of SAMPLER_WRAPS, SAMPLER_FILTERS and SAMPLER_MIPS.
 */
export function samplerOf(ctx: WebGLContext3D, state: number): WebGLSampler {
  const made = ctx.samplers[state];
  if (made) {
    return made;
  }

  const gl = ctx.gl;
  const sampler = gl.createSampler();
  if (!sampler) {
    throw new Context3DError("operation", "Context3D experiment: cannot create sampler");
  }

  const mode = (state >>> 2) & 7;
  const linear = mode !== 0;
  const filter = linear ? gl.LINEAR : gl.NEAREST;
  let minFilter: number = filter;
  switch (state >>> 5) {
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
    ctx.gpu.setAnisotropy(sampler, 1 << (mode - 1));
  }
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, state & 1 ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, state & 2 ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  gl.samplerParameteri(
    sampler,
    gl.TEXTURE_WRAP_R,
    (state & 3) === 3 ? gl.REPEAT : gl.CLAMP_TO_EDGE,
  );
  ctx.samplers[state] = sampler;

  return sampler;
}
