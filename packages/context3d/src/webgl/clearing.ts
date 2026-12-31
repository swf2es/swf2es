// clear(): a target's colour, depth and stencil filled, whatever the draws' masks and scissor
// rectangle keep them from, which are put aside for it.

import type { WebGLContext3D } from "./context.js";

/**
 * A clear colour's channel as Direct3D's 8-bit clear colour holds it, which AIR fills by
 * truncation (0.5 clears to 127): within 0 to 1 and cut to its byte, NaN kept.
 */
function clearChannel(value: number): number {
  if (!(value > 0)) {
    return value < 0 ? 0 : value;
  }

  return value >= 1 ? 1 : Math.floor(value * 255 + 1e-3) / 255;
}

export function clearBuffers(
  ctx: WebGLContext3D,
  red: number,
  green: number,
  blue: number,
  alpha: number,
  depth: number,
  mask: number,
  stencil: number,
  hasDepth: boolean,
): void {
  const gl = ctx.gl;
  let bits = 0;
  if (mask & 1) {
    // A float target too: AIR clears through Direct3D's 8-bit colour.
    gl.clearColor(clearChannel(red), clearChannel(green), clearChannel(blue), clearChannel(alpha));
    bits |= gl.COLOR_BUFFER_BIT;
  }
  if (mask & 2) {
    gl.clearDepth(depth);
    bits |= gl.DEPTH_BUFFER_BIT;
  }
  if (mask & 4) {
    gl.clearStencil(Math.min(stencil >>> 0, 255));
    bits |= gl.STENCIL_BUFFER_BIT;
  }
  if (bits === 0) {
    // Chrome warns of each clear of nothing, and stops reporting anything after 256.
    return;
  }

  // Flash clear writes depth even while draw-time depth writes are masked.
  const overrideDepth = hasDepth && (mask & 2) !== 0 && !ctx.depthWrite;
  if (overrideDepth) {
    gl.depthMask(true);
  }

  const overrideStencil = hasDepth && (mask & 4) !== 0 && ctx.stencilWrite !== 255;
  if (overrideStencil) {
    gl.stencilMask(255);
  }

  // AIR clears every color channel regardless of the draw-time mask.
  const overrideColor = (mask & 1) !== 0 && ctx.colorWrite !== 15;
  if (overrideColor) {
    gl.colorMask(true, true, true, true);
  }

  if (ctx.scissor) {
    gl.disable(gl.SCISSOR_TEST);
  }
  gl.clear(bits);
  if (ctx.scissor) {
    gl.enable(gl.SCISSOR_TEST);
  }
  if (overrideDepth) {
    gl.depthMask(false);
  }
  if (overrideColor) {
    ctx.applyColorMask();
  }
  if (overrideStencil) {
    gl.stencilMask(ctx.stencilWrite);
  }
}
