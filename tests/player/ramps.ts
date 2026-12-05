// Gradient ramps built on the GPU from their records (@swf2es/render's
// webgl/ramps.ts) against rampOf, the CPU's, on random records: byte for
// byte, as both work in the same integers. Random stops, sorted and not,
// some of no width, running back or behind where the ramp has got to, in
// sRGB and linear light, and edges: one stop, sixteen, all at 0 or 255;
// then fixed lines at the extremes of the shader's division.
// The lines are built as runs of random lengths, given in a shuffled order,
// with lines left out between some, which must keep what they held. --gpu
// runs them on the machine's GPU, not software GL.
//
//   node tests/player/ramps.ts [--gpu]
import assert from "node:assert/strict";
import { withPage } from "./chrome.ts";

interface Result {
  lines: number;
  left: number;
  apart: number;
  first: string | null;
}

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result>(`(async () => {
    const { RAMP_BYTES, RAMP_COLORS, RAMP_COUNT, RAMP_LINEAR, RAMP_RATIOS, RAMP_STOPS, TO_SRGB, rampOf } =
      await import("/render/ramps.js");
    const { RAMP_VERTEX, RAMP_FRAGMENT } = await import("/render/webgl/ramps.js");
    let seed = 11;
    const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const byte = () => Math.floor(rand() * 256);

    // Fixed lines after the random ones, none left out, at the integers' extremes, where the
    // shader's float quotient is furthest from a whole number's margin: a span 255 wide whose
    // channels go 0 to 255 and back (every remainder, n = ±255 * 255); spans carried on past
    // their end at a width of 1 to entry 255 (n = ±255 * 255 at w = 1); a step of -1 over 255
    // (a quotient of -1 at j = 1); spans 1 wide side by side; each in sRGB and linear light.
    const FIXED = [
      [[0, 255], [[0, 255, 0, 255], [255, 0, 255, 0]]],
      [[0, 255], [[255, 0, 255, 0], [0, 255, 0, 255]]],
      [[253, 0, 1], [[9, 9, 9, 9], [0, 0, 0, 0], [255, 255, 255, 255]]],
      [[253, 0, 1], [[9, 9, 9, 9], [255, 255, 255, 255], [0, 0, 0, 0]]],
      [[252, 0, 1], [[9, 9, 9, 9], [0, 255, 0, 255], [255, 0, 255, 0]]],
      [[254, 0, 1], [[9, 9, 9, 9], [255, 0, 255, 0], [0, 255, 0, 255]]],
      [[0, 255], [[1, 128, 255, 1], [0, 127, 254, 0]]],
      [Array.from({ length: RAMP_STOPS }, (_, i) => i),
        Array.from({ length: RAMP_STOPS }, (_, i) => (i % 2 ? [0, 255, 0, 255] : [255, 0, 255, 0]))],
      [[0, 0, 1, 2, 3], [[0, 0, 0, 0], [255, 255, 255, 255], [0, 0, 0, 0], [255, 255, 255, 255], [7, 7, 7, 7]]],
    ];
    const RANDOM = 1500;
    const LINES = RANDOM + FIXED.length * 2;
    const records = new Uint8Array(LINES * RAMP_BYTES);
    for (let k = 0; k < FIXED.length * 2; k++) {
      const [ratios, colors] = FIXED[k >> 1];
      const r = records.subarray((RANDOM + k) * RAMP_BYTES, (RANDOM + k + 1) * RAMP_BYTES);
      r[RAMP_COUNT] = ratios.length;
      r[RAMP_LINEAR] = k & 1;
      for (let i = 0; i < ratios.length; i++) {
        r[RAMP_RATIOS + i] = ratios[i];
        r.set(colors[i], RAMP_COLORS + i * 4);
      }
    }

    for (let line = 0; line < RANDOM; line++) {
      const r = records.subarray(line * RAMP_BYTES, (line + 1) * RAMP_BYTES);
      const kind = line % 8;
      const count = kind === 0 ? 1 : kind === 1 ? RAMP_STOPS : 1 + Math.floor(rand() * RAMP_STOPS);
      r[RAMP_COUNT] = count;
      r[RAMP_LINEAR] = rand() < 0.5 ? 1 : 0;
      const ratios = Array.from({ length: count }, byte);
      if (kind === 2) {
        ratios.fill(line % 16 < 8 ? 0 : 255);
      } else if (kind < 6) {
        ratios.sort((a, b) => a - b);
      }

      for (let i = 0; i < count; i++) {
        r[RAMP_RATIOS + i] = ratios[i];
        for (let c = 0; c < 4; c++) {
          r[RAMP_COLORS + i * 4 + c] = byte();
        }
      }
    }

    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    const shader = (type, source) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, shader(gl.VERTEX_SHADER, RAMP_VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, RAMP_FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);

    const texture = (unit, internal, width, height, format, type, data) => {
      const t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    texture(0, gl.RGBA8UI, RAMP_BYTES / 4, LINES, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE, records);
    texture(1, gl.R8UI, 256, 1, gl.RED_INTEGER, gl.UNSIGNED_BYTE, TO_SRGB);
    // Runs [first, past its last), some lines between them left out.
    const runs = [];
    const left = new Uint8Array(LINES);
    for (let line = 0; line < LINES; ) {
      if (line < RANDOM && rand() < 0.2) {
        const gap = Math.min(RANDOM - line, 1 + Math.floor(rand() * 5));
        left.fill(1, line, line + gap);
        line += gap;
        continue;
      }

      const past = Math.min(LINES, line + 1 + Math.floor(rand() * 40));
      runs.push([line, past]);
      line = past;
    }

    for (let i = runs.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [runs[i], runs[j]] = [runs[j], runs[i]];
    }

    texture(2, gl.RG32I, runs.length, 1, gl.RG_INTEGER, gl.INT, Int32Array.from(runs.flat()));
    const LEFT = 0x5a;
    const target = texture(3, gl.RGBA8, 256, LINES, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array(256 * LINES * 4).fill(LEFT));
    gl.uniform1i(gl.getUniformLocation(program, "uRecords"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "uSrgb"), 1);
    gl.uniform1i(gl.getUniformLocation(program, "uRuns"), 2);

    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.viewport(0, 0, 256, LINES);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, runs.length);
    const gpu = new Uint8Array(256 * LINES * 4);
    gl.readPixels(0, 0, 256, LINES, gl.RGBA, gl.UNSIGNED_BYTE, gpu);

    // rampOf swapped is each entry's bytes red, green, blue, alpha on a little-endian machine.
    const cpu = new Uint32Array(256);
    const cpuBytes = new Uint8Array(cpu.buffer);
    let apart = 0;
    let first = null;
    for (let line = 0; line < LINES; line++) {
      if (left[line]) {
        cpuBytes.fill(LEFT);
      } else {
        rampOf(records.subarray(line * RAMP_BYTES, (line + 1) * RAMP_BYTES), cpu, true);
      }

      for (let i = 0; i < 1024; i++) {
        if (cpuBytes[i] !== gpu[line * 1024 + i]) {
          apart++;
          first ??= "line " + line + " entry " + (i >> 2) + ": cpu " +
            [...cpuBytes.subarray(i & ~3, (i & ~3) + 4)] + ", gpu " +
            [...gpu.subarray(line * 1024 + (i & ~3), line * 1024 + (i & ~3) + 4)] + ", record " +
            [...records.subarray(line * RAMP_BYTES, line * RAMP_BYTES + 4 + 16)];
          break;
        }
      }
    }

    return { lines: LINES, left: left.reduce((a, b) => a + b, 0), apart, first };
  })()`),
  process.argv.includes("--gpu"),
);
assert.equal(exception, null, String(exception));
const result = value as Result;
assert.equal(result.apart, 0, `${result.apart} of ${result.lines} lines apart; ${result.first}`);
console.log(
  `ramps: ok, ${result.lines - result.left} lines built as rampOf builds them, ${result.left} left as they were`,
);
