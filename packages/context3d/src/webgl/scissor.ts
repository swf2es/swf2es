// The scissor rectangle: its edges as AIR rounds them, scaled and cut to what is drawn into.

import { screenPixels } from "../backend.js";
import { Context3DError } from "../errors.js";

import type { WebGLContext3D } from "./context.js";

export function placeScissor(
  ctx: WebGLContext3D,
  x: number | null,
  y: number,
  width: number,
  height: number,
): void {
  ctx.alive();
  if (
    x !== null &&
    (!Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height))
  ) {
    throw new Context3DError("operation", "Context3D experiment: non-finite scissor rectangle");
  }

  ctx.scissor = x !== null;
  if (x !== null) {
    // AIR rounds the edges, not the width/height, and copies the rectangle.
    ctx.scissorLeft = Math.floor(x + 0.5);
    ctx.scissorTop = Math.floor(y + 0.5);
    ctx.scissorRight = Math.floor(x + width + 0.5);
    ctx.scissorBottom = Math.floor(y + height + 0.5);
    ctx.scissor = ctx.scissorRight > ctx.scissorLeft && ctx.scissorBottom > ctx.scissorTop;
  }

  applyScissor(ctx);
}

export function applyScissor(ctx: WebGLContext3D): void {
  const gl = ctx.gl;
  if (!ctx.scissor) {
    ctx.scissorOutside = false;
    gl.disable(gl.SCISSOR_TEST);
    return;
  }

  const width = ctx.renderTexture?.width ?? ctx.width;
  const height = ctx.renderTexture?.height ?? ctx.height;
  let left = Math.max(0, Math.min(width, ctx.scissorLeft));
  let top = Math.max(0, Math.min(height, ctx.scissorTop));
  let right = Math.max(0, Math.min(width, ctx.scissorRight));
  let bottom = Math.max(0, Math.min(height, ctx.scissorBottom));
  // AIR tells a rectangle outside from its own unit, then scales it to a back buffer
  // configured for best resolution, whose pixels are the screen's.
  ctx.scissorOutside = right <= left || bottom <= top;
  if (!ctx.renderTexture && ctx.scale !== 1) {
    const scale = ctx.scale;
    left = Math.max(0, Math.min(width, screenPixels(ctx.scissorLeft, scale)));
    top = Math.max(0, Math.min(height, screenPixels(ctx.scissorTop, scale)));
    right = Math.max(0, Math.min(width, screenPixels(ctx.scissorRight, scale)));
    bottom = Math.max(0, Math.min(height, screenPixels(ctx.scissorBottom, scale)));
  }
  let drawnHeight = height;
  if (!ctx.renderTexture && (ctx.drawnWidth !== width || ctx.drawnHeight !== height)) {
    // The back buffer's storage is smaller than its size: the rectangle shrinks with it.
    const x = ctx.drawnWidth / width;
    const y = ctx.drawnHeight / height;
    left = Math.round(left * x);
    right = Math.round(right * x);
    top = Math.round(top * y);
    bottom = Math.round(bottom * y);
    drawnHeight = ctx.drawnHeight;
  }

  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(
    left,
    ctx.renderTexture ? top : drawnHeight - bottom,
    Math.max(0, right - left),
    Math.max(0, bottom - top),
  );
}
