// A radial gradient's place found on the GPU, as the fill program finds it
// for each fragment (webgl/programs.ts, radialPlace), against the CPU's
// (display/gradients.ts, radialPlace), taken to the ramp's entry as each
// takes it (radialIndex): points across and past the circle about focal
// points from -0.99 to 0.99, the focus and the centre themselves, and
// points far enough out that their square overflows a float, read back
// from a float target. The GPU works in single floats, so an entry may
// round the other way where a place lies within a float's error of the
// edge between two, which few do; none may lie further apart, and a point
// past a float's square must still land past the circle. --gpu runs them
// on the machine's GPU, not software GL.
//
//   node tests/player/radial-place.ts [--gpu]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  points: number;
  apart: number;
  most: number;
  far: number;
  first: string | null;
}

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const { radialPlace: glsl } = await import("/render/webgl/programs.js");
    const { radialIndex, radialPlace } = await import("/player/display/gradients.js");
    let seed = 5;
    const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);

    const W = 256, H = 64;
    const points = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      const kind = i % 16;
      const focal = Math.fround(kind === 0 ? 0 : (rand() * 2 - 1) * 0.99);
      let x = Math.fround(rand() * 3 - 1.5);
      let y = Math.fround(rand() * 3 - 1.5);
      if (kind === 1) {
        x = focal;
        y = 0;
      } else if (kind === 2) {
        x = Math.fround((rand() < 0.5 ? -1 : 1) * 4e19);
        y = Math.fround(rand() * 1e19);
      }

      points.set([x, y, focal, 0], i * 4);
    }

    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    gl.getExtension("EXT_color_buffer_float");
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, "#version 300 es\\nvoid main(void) {\\n" +
      "  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\\n" +
      "  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\\n}\\n"));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, "#version 300 es\\nprecision highp float;\\n" +
      "uniform highp sampler2D uPoints;\\nout vec4 finalColor;\\n" + glsl + "\\n" +
      "void main(void) {\\n  vec4 p = texelFetch(uPoints, ivec2(gl_FragCoord.xy), 0);\\n" +
      "  finalColor = vec4(radialPlace(p.xy, p.z), 0.0, 0.0, 1.0);\\n}\\n"));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);

    const texture = (data) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    gl.activeTexture(gl.TEXTURE1);
    const target = texture(null);
    gl.activeTexture(gl.TEXTURE0);
    texture(points);
    gl.uniform1i(gl.getUniformLocation(program, "uPoints"), 0);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.viewport(0, 0, W, H);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const out = new Float32Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, out);

    // As the fill program takes the place to an entry, padded: rounded, the least entry below.
    let apart = 0, most = 0, far = 0, first = null;
    for (let i = 0; i < W * H; i++) {
      const [x, y, focal] = points.subarray(i * 4, i * 4 + 3);
      const gpu = Math.max(i % 16 === 0 ? 8 : 0, Math.min(255, Math.floor(out[i * 4] * 256 + 0.5)));
      const cpu = radialIndex(radialPlace(x, y, focal), 0, focal);
      if (i % 16 === 2) {
        far += gpu === 255 && cpu === 255 ? 0 : 1;
      }

      const d = Math.abs(gpu - cpu);
      apart += d ? 1 : 0;
      most = Math.max(most, d);
      if (d > 1 && first === null) {
        first = "point " + x + ", " + y + " about " + focal + ": gpu " + gpu + " (" + out[i * 4] +
          "), cpu " + cpu;
      }
    }

    return { points: W * H, apart, most, far, first };
  })()`),
  process.argv.includes("--gpu"),
);
assert.equal(exception, null, String(exception));
const r = value as Result;
console.log(`radial-place: ${r.apart} of ${r.points} entries a level apart, most ${r.most}`);
assert.equal(r.far, 0, "points whose square overflows a float read short of the circle");
assert.ok(r.most <= 1, `entries more than a level apart: ${r.first}`);
// A place within a float's error of an entry's edge: a few in a thousand.
assert.ok(r.apart <= r.points / 200, `${r.apart} entries apart`);
console.log("radial-place: ok");
