// What BitmapData.draw drew on the GPU composited over the store's texture there, to the byte as
// the player composites it on the CPU: nothing is read back.
import { type GlState, linkProgram } from "@swf2es/context3d/device";
import type { Tint } from "../backend.js";
import {
  ADD,
  ALPHA,
  DARKEN,
  DIFFERENCE,
  ERASE,
  INVERT,
  LAYER,
  LIGHTEN,
  MULTIPLY,
  NORMAL,
  OVERLAY,
  SCREEN,
  SUBTRACT,
} from "../scene.js";
import type { GpuTextures } from "./gpu-textures.js";
import type { ProgramQueue } from "./precompile.js";
import { LAYER_UNIT, TEXTURE_UNIT } from "./programs.js";
import type { Layer, TargetPool } from "./targets.js";
import type { TexturePixels } from "./texture-pixels.js";

/** A program compositeOver draws with, and its uniforms (uMode: null in source over's). */
interface OverProgram {
  program: WebGLProgram;
  at: WebGLUniformLocation | null;
  from: WebGLUniformLocation | null;
  opaque: WebGLUniformLocation | null;
  tinted: WebGLUniformLocation | null;
  mul: WebGLUniformLocation | null;
  add: WebGLUniformLocation | null;
  mode: WebGLUniformLocation | null;
}

/** A triangle over the viewport, of no attributes. */
const OVER_VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * A layer composited on whole bytes (StoreCompositor.compositeOver), both textures read at the
 * pixel's own texel, by `composite` of `below`'s functions; tinted first where asked, as
 * draw.zig's tint tints a drawn layer: each channel unpremultiplied, multiplied by mul / 256
 * rounded down, offset, clamped, and premultiplied again by the new alpha. Division rounds
 * toward zero in GLSL, so a negative product is floored by hand.
 */
const overFragment = (below: string, composite: string) => `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSource;
uniform sampler2D uBelow;
uniform ivec2 uAt;
uniform ivec2 uFrom;
uniform bool uOpaque;
uniform bool uTinted;
uniform ivec4 uMul;
uniform ivec4 uAdd;
out vec4 finalColor;
ivec4 floor256(ivec4 v) {
  return ivec4(
    v.x >= 0 ? v.x / 256 : -((255 - v.x) / 256),
    v.y >= 0 ? v.y / 256 : -((255 - v.y) / 256),
    v.z >= 0 ? v.z / 256 : -((255 - v.z) / 256),
    v.w >= 0 ? v.w / 256 : -((255 - v.w) / 256));
}
ivec4 tint(ivec4 s) {
  if (s.a == 0) {
    return ivec4(0);
  }

  ivec4 straight = ivec4(min(ivec3(255), (s.rgb * 255) / s.a), s.a);
  ivec4 v = clamp(floor256(straight * uMul) + uAdd, 0, 255);
  return v.a == 255 ? v : ivec4((v.rgb * (v.a + 1)) >> 8, v.a);
}
${below}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) - uAt;
  ivec4 s = ivec4(round(texelFetch(uSource, p + uFrom, 0) * 255.0));
  if (uTinted) {
    s = tint(s);
  }

  ivec4 d = ivec4(round(texelFetch(uBelow, p, 0) * 255.0));
  ivec4 o = ${composite};
  if (uOpaque) {
    o.a = 255;
  }

  finalColor = vec4(o) / 255.0;
}`;

/** Flash's source over, normal's and layer's. */
const OVER_FRAGMENT = overFragment(
  "",
  "s.a == 255 ? s : s.a == 0 ? d : min(ivec4(255), s + ((d * (256 - s.a)) >> 8))",
);

/**
 * BitmapData.draw's other blend modes, to the byte as the CPU's (blend and blendChannel in the
 * player's bitmap/composite.ts): products kept in 255ths and floored once. What is negative
 * there clamps to 0 whichever way it rounds. A clear source is no exception but for erase and
 * alpha: overlay's high half takes 1 off what is below one, as on the CPU. A program of its
 * own, as in one with source over's SwiftShader took 3 to 6 % longer at that.
 */
const BLEND_FRAGMENT = overFragment(
  `uniform int uMode;
ivec4 blended(ivec4 s, ivec4 d) {
  int a = (s.a * 255 + d.a * (255 - s.a)) / 255;
  ivec3 b = ivec3(0);
  switch (uMode) {
    case ${ERASE}:
      return s.a == 0 ? d : (d * (255 - s.a)) / 255;
    case ${ALPHA}:
      return s.a == 0 ? d : (d * s.a) / 255;
    case ${ADD}:
      return min(ivec4(255), s + d);
    case ${SUBTRACT}:
      return ivec4(max(ivec3(0), d.rgb - s.rgb), min(255, s.a + d.a));
    case ${SCREEN}:
      return ivec4(((s.rgb + d.rgb) * 255 - s.rgb * d.rgb) / 255, a);
    case ${INVERT}:
      return ivec4(((255 - d.rgb) * s.a + d.rgb * (255 - s.a)) / 255, a);
    case ${MULTIPLY}:
      b = s.rgb * d.rgb;
      break;
    case ${LIGHTEN}:
      b = max(s.rgb * d.a, d.rgb * s.a);
      break;
    case ${DARKEN}:
      b = min(s.rgb * d.a, d.rgb * s.a);
      break;
    case ${DIFFERENCE}:
      b = abs(s.rgb * d.a - d.rgb * s.a);
      break;
    default: {
      ivec3 low = uMode == ${OVERLAY}
        ? ivec3(lessThanEqual(2 * d.rgb, ivec3(d.a)))
        : ivec3(lessThanEqual(2 * s.rgb, ivec3(s.a)));
      b = low * (2 * s.rgb * d.rgb) +
        (1 - low) * (s.a * d.a - 2 * (d.a - d.rgb) * (s.a - s.rgb) - 1);
      break;
    }
  }

  return ivec4(clamp((b + s.rgb * (255 - d.a) + d.rgb * (255 - s.a)) / 255, 0, 255), a);
}`,
  "blended(s, d)",
);

/**
 * A drawn layer composited over a texture of the registry's, as Flash's
 * store composites it: source over, or in BitmapData.draw's other blend
 * modes, each by a program of whole numbers.
 */
export class StoreCompositor {
  private programs!: ProgramQueue;
  /**
   * The programs `compositeOver` draws with, linked ahead (programs), but for a
   * software WebGL's second; null till then and after a lost context.
   */
  private overProgram: OverProgram | null = null;
  private blendProgram: OverProgram | null = null;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly state: GlState,
    private readonly gpu: GpuTextures,
    private readonly pool: TargetPool,
    private readonly pixels: TexturePixels,
  ) {}

  /**
   * Its programs queued on `programs` to be linked ahead, as the context
   * comes or comes back; `software` where WebGL draws on the CPU.
   */
  setUp(programs: ProgramQueue, software: boolean): void {
    this.programs = programs;
    this.overProgram = null;
    this.blendProgram = null;
    const units = [TEXTURE_UNIT, LAYER_UNIT];
    programs.add("over", OVER_VERTEX, OVER_FRAGMENT, units, (program) => {
      this.overProgram = this.overMade(program);
    });
    // Where WebGL draws on the CPU, the automatic drawer composites no blends with it, and a
    // link costs it some 60 ms: left to the first draw that needs it.
    if (!software) {
      programs.add("blend", OVER_VERTEX, BLEND_FRAGMENT, units, (program) => {
        this.blendProgram = this.overMade(program);
      });
    }
  }

  /**
   * `layer`'s `width` by `height` texels from (from, from) over those of `into` at
   * (x, y), as Flash's store composites source over, a channel at a time
   * on whole bytes: s + ((d * (256 - sa)) >> 8), at most 255, a source of
   * alpha 255 put as it is and one of 0 leaving what was there; an opaque
   * store's alpha 255 after. GL's own blending rounds where Flash floors,
   * a level apart: the destination's rectangle is copied into a layer of
   * its own first, and both read exactly. A `tint` tints the layer's
   * texels first, as draw.zig tints a drawn layer in the CPU's draw. Any
   * other `mode` blends as BitmapData.draw does on the CPU (BLEND_FRAGMENT).
   */
  compositeOver(
    layer: Layer,
    into: WebGLFramebuffer,
    x: number,
    y: number,
    width: number,
    height: number,
    opaque: boolean,
    from = 0,
    tint: Tint | null = null,
    mode = NORMAL,
  ): void {
    const gl = this.gl;
    const state = this.state;
    state.scissor(null);
    const below = this.pool.takeLayer(width, height);
    this.pixels.blit(into, x, y, below.framebuffer, 0, 0, width, height);
    const over = this.overProgramFor(mode);
    state.bindFramebuffer(into);
    state.viewport(x, y, width, height);
    state.colorMask(15);
    state.stencil(null);
    state.setBlend(null);
    state.useProgram(over.program);
    state.bindVertexArray(null);
    const nearest = this.gpu.sampler(0);
    state.bindTexture(TEXTURE_UNIT, layer.texture);
    state.bindSampler(TEXTURE_UNIT, nearest);
    state.bindTexture(LAYER_UNIT, below.texture);
    state.bindSampler(LAYER_UNIT, nearest);
    gl.uniform2i(over.at, x, y);
    gl.uniform2i(over.from, from, from);
    gl.uniform1i(over.opaque, opaque ? 1 : 0);
    gl.uniform1i(over.tinted, tint ? 1 : 0);
    if (mode > LAYER) {
      gl.uniform1i(over.mode, mode);
    }

    if (tint) {
      gl.uniform4i(over.mul, tint[0], tint[1], tint[2], tint[3]);
      gl.uniform4i(over.add, tint[4], tint[5], tint[6], tint[7]);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.pool.giveLayer(below);
  }

  /**
   * compositeOver's program for `mode`: linked ahead, its link finished now
   * if not yet, or linked now.
   */
  private overProgramFor(mode: number): OverProgram {
    if (mode > LAYER) {
      if (!this.blendProgram && !this.programs.take("blend")) {
        this.blendProgram = this.overLinked(BLEND_FRAGMENT);
      }

      return this.blendProgram as OverProgram;
    }

    if (!this.overProgram && !this.programs.take("over")) {
      this.overProgram = this.overLinked(OVER_FRAGMENT);
    }

    return this.overProgram as OverProgram;
  }

  private overLinked(fragment: string): OverProgram {
    const program = linkProgram(this.gl, OVER_VERTEX, fragment);
    this.state.useProgram(program);
    return this.overMade(program);
  }

  /** compositeOver's program of `program`, linked and in use, its samplers told their units. */
  private overMade(program: WebGLProgram): OverProgram {
    const gl = this.gl;
    gl.uniform1i(gl.getUniformLocation(program, "uSource"), TEXTURE_UNIT);
    gl.uniform1i(gl.getUniformLocation(program, "uBelow"), LAYER_UNIT);
    return {
      program,
      at: gl.getUniformLocation(program, "uAt"),
      from: gl.getUniformLocation(program, "uFrom"),
      opaque: gl.getUniformLocation(program, "uOpaque"),
      tinted: gl.getUniformLocation(program, "uTinted"),
      mul: gl.getUniformLocation(program, "uMul"),
      add: gl.getUniformLocation(program, "uAdd"),
      mode: gl.getUniformLocation(program, "uMode"),
    };
  }

  /** The programs made on the context, deleted. */
  destroy(): void {
    for (const made of [this.overProgram, this.blendProgram]) {
      if (made) {
        this.gl.deleteProgram(made.program);
      }
    }

    this.overProgram = null;
    this.blendProgram = null;
  }
}
