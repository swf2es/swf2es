//! Triangles rasterized on the CPU as the renderer's WebGL backend draws them
//! into a BitmapData (docs/cpu-raster.md): a draw's fills, each a geometry
//! under a row, covered at 1, 2 or 4 samples a side of a pixel, composited
//! source over in draw order, and halved to a sample a pixel. One call a
//! draw, over what raster-kernel.ts copies into the input (bitmap.zig's
//! resetArena).
//!
//! The arithmetic is the GPU path's as measured on SwiftShader, Chrome's
//! software GL, which tests/player/raster-kernel.ts holds it to sample for
//! sample:
//!
//! - A vertex goes through the fill program's vertex shader in f32
//!   (fillVertex in render's webgl/programs.ts): the row's transform, the
//!   quarter-pixel snap, the view. Its place on the target is then rounded,
//!   ties to even, to a 16th of a sample (`bits`: SwiftShader keeps 4
//!   sub-pixel bits, most GPUs 8).
//! - A triangle that leaves the target is clipped to it first, in clip
//!   space and in f32, and the polygon left is what is filled: its new
//!   vertices are rounded as any, so its edges are not quite the
//!   triangle's, by up to a sub-pixel unit.
//! - A sample is covered by the top-left rule, decided in integers: one on
//!   a left or a top edge is inside, one on a right or a bottom edge is
//!   not, so triangles that share an edge cover each sample once. Not so
//!   by a side of the target that cut them: a sliver between two triangles
//!   may turn over as its cut is rounded, and a sample by it is then both
//!   triangles', as it is SwiftShader's twice.
//! - A colour is the vertices' interpolated in f32 by the triangle's plane
//!   equations, set up from the vertex least in clip y, through the row's
//!   colour transform, premultiplied, and blended source over in f32
//!   before it is rounded to a byte: not the rounded source over the
//!   destination. Three equal colours do not interpolate to exactly that
//!   colour, so a fill is drawn as one colour only where the difference
//!   cannot reach a rounding (Transform.window), and sample by sample
//!   elsewhere.
//! - The resolve halves n times a side, each halving the mean of four
//!   bytes rounded to nearest, a half up. SwiftShader rounds a half either
//!   way, by where the pixel lies, which nothing here follows.
//!
//! The clipping (Clip) and the planes' setup and reading (Setup, Exact)
//! are translated from SwiftShader's src/Device/Clipper.cpp,
//! src/Pipeline/SetupRoutine.cpp and src/Device/QuadRasterizer.cpp,
//! operation for operation, as rounding as it does requires. Each of the
//! three carries this notice:
//!
//! Copyright 2016 The SwiftShader Authors. All Rights Reserved.
//!
//! Licensed under the Apache License, Version 2.0 (the "License");
//! you may not use this file except in compliance with the License.
//! You may obtain a copy of the License at
//!
//!    http://www.apache.org/licenses/LICENSE-2.0
//!
//! Unless required by applicable law or agreed to in writing, software
//! distributed under the License is distributed on an "AS IS" BASIS,
//! WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//! See the License for the specific language governing permissions and
//! limitations under the License.
const std = @import("std");
const builtin = @import("builtin");

/// The input the params and blocks must lie in, and the arena a draw allocates from; the
/// host's tests, which take none from memory, have neither.
const input = if (builtin.target.cpu.arch.isWasm()) @import("bitmap.zig") else struct {
    pub fn holds(_: usize, _: usize, _: usize) bool {
        return true;
    }
};
const arena = if (builtin.target.cpu.arch.isWasm()) @import("arena.zig") else struct {
    pub const allocator = std.testing.allocator;
};

/// A fill's flag: its vertices placed on quarters of a pixel (scene.ts, SNAP).
pub const SNAP: u32 = 1;
/// A draw's flag: every sample shaded by the per-sample arithmetic, never as a fill of one colour.
pub const EXACT: u32 = 1;

/// The widest and tallest target in samples: a side of 8192 pixels at 4 samples.
const max_side = 32768;
/// The sub-pixel units no vertex of a polygon on a target is past: a target's side is 2^23 of them at most.
const sane = 1 << 28;
/// Samples a band holds, about 256 KiB of them, so that a band's passes stay in cache.
const band_samples = 65536;

const F4 = @Vector(4, f32);
const I4 = @Vector(4, i32);
const B4 = @Vector(4, u8);

/// Half a unit in the last place of 1: the most one f32 operation on values up to 1 rounds by.
const unit_round: f32 = 1.0 / 16777216.0;
/// The floats SwiftShader takes a normalized byte and a 16-bit channel by.
const inv_255: f32 = 1.0 / 255.0;
const inv_65535: f32 = 1.0 / 65535.0;

const CLIP_RIGHT: u8 = 1;
const CLIP_TOP: u8 = 2;
const CLIP_LEFT: u8 = 4;
const CLIP_BOTTOM: u8 = 8;
const CLIP_FINITE: u8 = 16;

/// What a draw is drawn into, and how the stage lies on it.
pub const Target = struct {
    /// The bitmap's size in pixels.
    width: u32,
    height: u32,
    /// Samples a side of a pixel: 1, 2 or 4.
    samples: u32,
    /// Sub-pixel bits a vertex' place keeps: 4 or 8.
    bits: u32 = 4,
    /// The fill program's uView: clip space from stage pixels, a scale and an offset each way.
    view: [4]f32,
    /// Its uUnit: Flash's pixels a stage pixel, which SNAP rounds in.
    unit: f32 = 1,
    /// What the target is cleared to: premultiplied ARGB.
    clear: u32 = 0,
    flags: u32 = 0,
};

/// A geometry drawn under a row: positions two floats a vertex, colours
/// straight RGBA with red lowest, indices three a triangle, and the row's
/// 16 floats (rows.ts): the transform, then the colour transform.
pub const Fill = struct {
    positions: []const f32,
    colors: []const u32,
    indices: []const u32,
    row: *const [16]f32,
    flags: u32 = 0,
};

/// The target in samples, and the numbers SwiftShader places a vertex on it by.
const Viewport = struct {
    w: i32,
    h: i32,
    bits: u5,
    /// Sub-pixel units a sample, and one less.
    f: i32,
    mask: i32,
    inv_f: f32,
    wxf: f32,
    hxf: f32,
    x0xf: f32,
    y0xf: f32,

    fn of(t: *const Target) Viewport {
        const w = t.width * t.samples;
        const h = t.height * t.samples;
        const f: f32 = @floatFromInt(@as(u32, 1) << @intCast(t.bits));
        // Half the viewport, and its middle less the half sample that puts a sample's centre on a whole number.
        const half_w = 0.5 * @as(f32, @floatFromInt(w));
        const half_h = 0.5 * @as(f32, @floatFromInt(h));
        return .{
            .w = @intCast(w),
            .h = @intCast(h),
            .bits = @intCast(t.bits),
            .f = @as(i32, 1) << @intCast(t.bits),
            .mask = (@as(i32, 1) << @intCast(t.bits)) - 1,
            .inv_f = 1.0 / f,
            .wxf = half_w * f,
            .hxf = half_h * f,
            .x0xf = half_w * f - f / 2,
            .y0xf = half_h * f - f / 2,
        };
    }

    /// A clip-space point on the target, in sub-pixel units from the first sample's centre.
    fn project(v: *const Viewport, x: f32, y: f32, w: f32) [2]i32 {
        const rhw: f32 = if (w != 0) 1.0 / w else 1.0;
        return .{
            roundClamped(v.x0xf + (x * rhw) * v.wxf),
            roundClamped(v.y0xf + (y * rhw) * v.hxf),
        };
    }
};

/// To the nearest whole number, a half to the even one, as GLSL's roundEven and SSE's conversion.
fn roundEven(x: f32) f32 {
    const whole: f32 = 8388608.0;
    const a = @abs(x);
    // Whole already, or not a number.
    if (!(a < whole)) return x;

    return std.math.copysign((a + whole) - whole, x);
}

/// roundEven as an int, the floats past an int's range kept within it as SwiftShader keeps them.
fn roundClamped(x: f32) i32 {
    if (!(x > -2147483648.0)) return std.math.minInt(i32);
    if (x >= 2147483520.0) return 2147483520;

    return @intFromFloat(roundEven(x));
}

/// Within 0 to 1, as the shader's clamp and the blend's: not a number is 0.
inline fn clamp01(v: F4) F4 {
    const zero: F4 = @splat(0.0);
    const one: F4 = @splat(1.0);
    const low = @select(f32, v > zero, v, zero);
    return @select(f32, low < one, low, one);
}

/// A premultiplied ARGB pixel's bytes as the floats the blend reads a destination by.
inline fn destination(d: u32) F4 {
    const bytes: B4 = @bitCast(d);
    const wide: I4 = bytes;
    return @as(F4, @floatFromInt(wide * @as(I4, @splat(257)))) * @as(F4, @splat(inv_65535));
}

/// A premultiplied source over a destination, as 255ths not yet rounded: `k` is one less the source's alpha.
inline fn over(s: F4, k: F4, d: u32) F4 {
    return clamp01(s + destination(d) * k) * @as(F4, @splat(255.0));
}

/// 255ths within 0 to 255 rounded, a half to even, into a pixel's bytes.
inline fn pack(t: F4) u32 {
    const whole: F4 = @splat(8388608.0);
    const rounded: @Vector(4, u32) = @intFromFloat((t + whole) - whole);
    const bytes: B4 = @intCast(rounded);
    return @bitCast(bytes);
}

/// Whether any of the 255ths lies within `window` of where its rounding turns.
inline fn nearTie(t: F4, window: f32) bool {
    const part = t - @floor(t);
    return @reduce(.Or, @abs(part - @as(F4, @splat(0.5))) <= @as(F4, @splat(window)));
}

/// A straight RGBA colour, red lowest, as floats in a pixel's byte order: blue, green, red, alpha.
inline fn straight(color: u32) F4 {
    const c = F4{
        @floatFromInt((color >> 16) & 0xff),
        @floatFromInt((color >> 8) & 0xff),
        @floatFromInt(color & 0xff),
        @floatFromInt(color >> 24),
    };
    return c * @as(F4, @splat(inv_255));
}

/// A row's colour transform in a pixel's byte order.
const Transform = struct {
    mul: F4,
    add: F4,

    fn of(row: *const [16]f32) Transform {
        return .{
            .mul = .{ row[10], row[9], row[8], row[11] },
            .add = .{ row[14], row[13], row[12], row[15] },
        };
    }

    /// The fragment shader on a straight colour: transformed, clamped, premultiplied.
    inline fn shade(t: *const Transform, color: F4) F4 {
        const c = clamp01(color * t.mul + t.add);
        const alpha = c[3];
        return c * F4{ alpha, alpha, alpha, 1.0 };
    }

    /// How far a blended channel's 255ths may lie from those of colours no
    /// further than `drift` from the ones shaded, each operation rounding by
    /// 2^-24 of a value that is 1 at most. Through the transform a channel
    /// is off by the drift scaled and three roundings; premultiplied and
    /// blended, by its own error, alpha's twice (in the product, and in what
    /// is left of the destination) and twelve roundings.
    fn window(t: *const Transform, drift: f32) f32 {
        const mul = @reduce(.Max, @abs(t.mul));
        const add = @reduce(.Max, @abs(t.add));
        const channel = mul * drift + 2.0 * unit_round * (2.0 * mul + add);
        return 255.0 * (3.0 * channel + 12.0 * unit_round);
    }
};

/// A triangle's setup as SwiftShader's: its vertices from the first, a
/// sample apart, and the matrix its plane equations are made with.
const Setup = struct {
    x0: f32,
    y0: f32,
    m: [3][2]f32,

    fn of(v: *const Viewport, p: *const [3][2]i32, first: u8) Setup {
        const a = p[first];
        const b = p[(first + 1) % 3];
        const c = p[(first + 2) % 3];
        const x1 = v.inv_f * @as(f32, @floatFromInt(b[0] -% a[0]));
        const y1 = v.inv_f * @as(f32, @floatFromInt(b[1] -% a[1]));
        const x2 = v.inv_f * @as(f32, @floatFromInt(c[0] -% a[0]));
        const y2 = v.inv_f * @as(f32, @floatFromInt(c[1] -% a[1]));
        var s: Setup = .{
            .x0 = @as(f32, @floatFromInt(a[0])) * v.inv_f,
            .y0 = @as(f32, @floatFromInt(a[1])) * v.inv_f,
            .m = @splat(@splat(0)),
        };
        const area = x1 * y2 - x2 * y1;
        if (area != 0) {
            const r = 1.0 / area;
            s.m[0] = .{ (y1 - y2) * r, (x2 - x1) * r };
            s.m[1] = .{ y2 * r, -x2 * r };
            s.m[2] = .{ -y1 * r, x1 * r };
        }

        return s;
    }

    /// How far three equal colours, 1 at most, may interpolate from that
    /// colour over samples no further than `ex` and `ey` from the first
    /// vertex. Each column of the matrix sums to nothing but for its
    /// entries' rounding, 2^-24 of each: a colour's plane then slopes by 9
    /// of those of the largest entry at most, and w's, which the colour is
    /// divided by, by 6; the sums and the division round 6 times more.
    fn drift(s: *const Setup, ex: f32, ey: f32) f32 {
        const mx = @max(@abs(s.m[0][0]), @max(@abs(s.m[1][0]), @abs(s.m[2][0])));
        const my = @max(@abs(s.m[0][1]), @max(@abs(s.m[1][1]), @abs(s.m[2][1])));
        return unit_round * (16.0 * (ex * mx + ey * my) + 8.0);
    }
};

/// A triangle's plane equations, and a sample shaded by them.
const Exact = struct {
    a: F4,
    b: F4,
    c: F4,
    wa: f32,
    wb: f32,
    x0: f32,
    y0: f32,
    transform: Transform,
    /// The row's part of each plane, set for a row of samples.
    dv: F4 = undefined,
    dw: f32 = undefined,

    fn of(v: *const Viewport, p: *const [3][2]i32, first: u8, colors: [3]u32, transform: Transform) Exact {
        const s = Setup.of(v, p, first);
        const c0 = straight(colors[first]);
        const c1 = straight(colors[(first + 1) % 3]);
        const c2 = straight(colors[(first + 2) % 3]);
        return .{
            .a = (c0 * @as(F4, @splat(s.m[0][0])) + c1 * @as(F4, @splat(s.m[1][0]))) + c2 * @as(F4, @splat(s.m[2][0])),
            .b = (c0 * @as(F4, @splat(s.m[0][1])) + c1 * @as(F4, @splat(s.m[1][1]))) + c2 * @as(F4, @splat(s.m[2][1])),
            .c = c0,
            .wa = (s.m[0][0] + s.m[1][0]) + s.m[2][0],
            .wb = (s.m[0][1] + s.m[1][1]) + s.m[2][1],
            .x0 = s.x0,
            .y0 = s.y0,
            .transform = transform,
        };
    }

    fn row(e: *Exact, y: i32) void {
        const yf = @as(f32, @floatFromInt(y)) - e.y0;
        e.dw = 1.0 + yf * e.wb;
        e.dv = e.c + @as(F4, @splat(yf)) * e.b;
    }

    /// Sample x of the row over `d`: the colour interpolated in perspective, w a plane of its own.
    inline fn sample(e: *const Exact, x: i32, d: u32) u32 {
        const xf = @as(f32, @floatFromInt(x)) - e.x0;
        const w = xf * e.wa + e.dw;
        const rhw = 1.0 / w;
        const color = (@as(F4, @splat(xf)) * e.a + e.dv) * @as(F4, @splat(rhw));
        const s = e.transform.shade(color);
        return pack(over(s, @splat(1.0 - s[3]), d));
    }
};

/// What is left of a triangle to fill: a polygon on the target, in sub-pixel units.
const Poly = struct {
    /// The triangle's own vertices, unclipped, which its colours' planes are set up from.
    p0: [3][2]i32,
    /// The sample rows it reaches, within the target.
    y_min: i32,
    y_max: i32,
    /// Where its vertices are among the clipped ones, where it was clipped.
    verts: u32,
    fill: u32,
    /// Its first index among its fill's.
    tri: u32,
    /// How far its colour may drift where its vertices' are one (Setup.drift).
    drift: f32,
    /// Its vertices' count: 3, the triangle's own, unless clipped.
    n: u8,
    clipped: bool,
    /// Whether its vertices run so that edges going down are its left ones.
    forward: bool,
    /// The vertex SwiftShader sets its planes up from: the least in clip y, but for ties.
    first: u8,
    flat: bool,
};

const Error = error{ OutOfMemory, InvalidParams };

/// The triangles' polygons, as the first pass leaves them for the bands.
const Scene = struct {
    gpa: std.mem.Allocator,
    polys: []Poly,
    count: usize = 0,
    clipped: [][2]i32 = &.{},
    clipped_count: usize = 0,

    fn vertices(s: *const Scene, p: *const Poly) []const [2]i32 {
        return if (p.clipped) s.clipped[p.verts..][0..p.n] else &p.p0;
    }

    fn keep(s: *Scene, points: []const [2]i32) Error!u32 {
        if (s.clipped_count + points.len > s.clipped.len) {
            const size = @max(64, s.clipped.len * 2);
            s.clipped = if (s.clipped.len == 0) try s.gpa.alloc([2]i32, size) else try s.gpa.realloc(s.clipped, size);
        }

        const at = s.clipped_count;
        @memcpy(s.clipped[at..][0..points.len], points);
        s.clipped_count += points.len;
        return @intCast(at);
    }
};

/// A fill's vertices through the vertex shader, onto the target.
const Vertices = struct {
    x: []f32,
    y: []f32,
    at: [][2]i32,
    flags: []u8,
};

fn place(v: *const Viewport, t: *const Target, fill: *const Fill, out: *const Vertices) void {
    const m = fill.row;
    const snap = fill.flags & SNAP != 0;
    const quarter = t.unit * 4.0;
    const most = std.math.floatMax(f32);
    for (0..fill.colors.len) |i| {
        const ax = fill.positions[i * 2];
        const ay = fill.positions[i * 2 + 1];
        var px = (m[0] * ax + m[2] * ay) + m[4];
        var py = (m[1] * ax + m[3] * ay) + m[5];
        if (snap) {
            px = roundEven(px * t.unit * 4.0) / quarter;
            py = roundEven(py * t.unit * 4.0) / quarter;
        }

        const x = px * t.view[0] + t.view[2];
        const y = py * t.view[1] + t.view[3];
        var flags: u8 = 0;
        if (1.0 < x) flags |= CLIP_RIGHT;
        if (1.0 < y) flags |= CLIP_TOP;
        if (!(-1.0 <= x)) flags |= CLIP_LEFT;
        if (!(-1.0 <= y)) flags |= CLIP_BOTTOM;
        if (@abs(x) <= most and @abs(y) <= most) flags |= CLIP_FINITE;
        out.x[i] = x;
        out.y[i] = y;
        out.flags[i] = flags;
        out.at[i] = v.project(x, y, 1.0);
    }
}

/// The most vertices a triangle cut by four sides has. A cut keeps the
/// vertices inside and adds two where the polygon leaves, each time past a
/// vertex of its own, so one vertex at most for every two it had: 3, then
/// 4, 6, 9 and 13. A convex polygon leaves once and ends at 7, but one cut
/// in f32 is not held to be convex.
const clip_points = 16;

/// A polygon in clip space, cut by the target's four sides in turn.
const Clip = struct {
    points: [2][clip_points][3]f32 = undefined,
    n: usize = 0,
    side: usize = 0,

    /// What lies where `distance` is not negative: a vertex where an edge
    /// leaves, found from its end inside to its end outside either way
    /// round, so that two triangles sharing the edge find the same one.
    fn cut(c: *Clip, comptime axis: usize, comptime sign: f32) void {
        const from = &c.points[c.side];
        const to = &c.points[1 - c.side];
        var t: usize = 0;
        for (0..c.n) |i| {
            const j = if (i == c.n - 1) 0 else i + 1;
            const di = from[i][2] + sign * from[i][axis];
            const dj = from[j][2] + sign * from[j][axis];
            if (di >= 0) {
                to[t] = from[i];
                t += 1;
                if (dj < 0) {
                    to[t] = crossing(&from[i], &from[j], di, dj);
                    t += 1;
                }
            } else if (dj > 0) {
                to[t] = crossing(&from[j], &from[i], dj, di);
                t += 1;
            }
        }

        c.n = t;
        c.side = 1 - c.side;
    }

    fn crossing(in: *const [3]f32, out: *const [3]f32, di: f32, dj: f32) [3]f32 {
        const r = 1.0 / (dj - di);
        return .{
            (dj * in[0] - di * out[0]) * r,
            (dj * in[1] - di * out[1]) * r,
            (dj * in[2] - di * out[2]) * r,
        };
    }
};

/// A fill's triangles set up: rejected, clipped, and their polygons kept.
fn setup(v: *const Viewport, scene: *Scene, fill: *const Fill, index: u32, verts: *const Vertices) Error!void {
    const count = fill.colors.len;
    var i: usize = 0;
    while (i + 3 <= fill.indices.len) : (i += 3) {
        const ia = fill.indices[i];
        const ib = fill.indices[i + 1];
        const ic = fill.indices[i + 2];
        if (ia >= count or ib >= count or ic >= count) continue;

        const all = verts.flags[ia] & verts.flags[ib] & verts.flags[ic];
        const any = verts.flags[ia] | verts.flags[ib] | verts.flags[ic];
        // Past one side with all three, or not finite.
        if (all != CLIP_FINITE) continue;

        var poly: Poly = .{
            .p0 = .{ verts.at[ia], verts.at[ib], verts.at[ic] },
            .y_min = 0,
            .y_max = 0,
            .verts = 0,
            .fill = index,
            .tri = @intCast(i),
            .drift = 0,
            .n = 3,
            .clipped = false,
            .forward = false,
            .first = 0,
            .flat = fill.colors[ia] == fill.colors[ib] and fill.colors[ia] == fill.colors[ic],
        };

        // Which way round, from the triangle's own vertices, in f32 as SwiftShader finds it:
        // it holds them from the last, GL's provoking vertex, on.
        const x0: f32 = @floatFromInt(poly.p0[2][0]);
        const y0: f32 = @floatFromInt(poly.p0[2][1]);
        const x1: f32 = @floatFromInt(poly.p0[0][0]);
        const y1: f32 = @floatFromInt(poly.p0[0][1]);
        const x2: f32 = @floatFromInt(poly.p0[1][0]);
        const y2: f32 = @floatFromInt(poly.p0[1][1]);
        poly.forward = ((y0 - y2) * x1 + (y2 - y1) * x0) + (y1 - y0) * x2 > 0;

        var points: [clip_points][2]i32 = undefined;
        var n: usize = 3;
        if (any != CLIP_FINITE) {
            var clip: Clip = .{ .n = 3 };
            clip.points[0][0] = .{ verts.x[ia], verts.y[ia], 1.0 };
            clip.points[0][1] = .{ verts.x[ib], verts.y[ib], 1.0 };
            clip.points[0][2] = .{ verts.x[ic], verts.y[ic], 1.0 };
            if (any & CLIP_LEFT != 0) clip.cut(0, 1.0);
            if (clip.n >= 3 and any & CLIP_RIGHT != 0) clip.cut(0, -1.0);
            if (clip.n >= 3 and any & CLIP_TOP != 0) clip.cut(1, -1.0);
            if (clip.n >= 3 and any & CLIP_BOTTOM != 0) clip.cut(1, 1.0);
            if (clip.n < 3) continue;

            n = clip.n;
            for (0..n) |k| {
                const p = &clip.points[clip.side][k];
                points[k] = v.project(p[0], p[1], p[2]);
            }

            poly.clipped = true;
            poly.n = @intCast(n);
        } else {
            points[0..3].* = poly.p0;
        }

        var y_min = points[0][1];
        var y_max = points[0][1];
        var x_min = points[0][0];
        var x_max = points[0][0];
        for (points[1..n]) |p| {
            y_min = @min(y_min, p[1]);
            y_max = @max(y_max, p[1]);
            x_min = @min(x_min, p[0]);
            x_max = @max(x_max, p[0]);
        }

        poly.y_min = @max((y_min +% v.mask) >> v.bits, 0);
        poly.y_max = @min((y_max +% v.mask) >> v.bits, v.h);
        if (poly.y_min >= poly.y_max) continue;

        // The planes are set up from the vertex least in clip y. SwiftShader, holding the
        // vertices from the last on, turns them once for each of the other two that is the
        // least, one way and the other: where both are, it stays at the last.
        const least = @min(verts.y[ia], @min(verts.y[ib], verts.y[ic]));
        const one = least == verts.y[ia];
        const two = least == verts.y[ib];
        poly.first = if (one == two) 2 else if (one) 0 else 1;

        if (poly.flat) {
            const s = Setup.of(v, &poly.p0, poly.first);
            const left: f32 = @floatFromInt(x_min >> v.bits);
            const right: f32 = @floatFromInt((x_max +% v.mask) >> v.bits);
            const top: f32 = @floatFromInt(poly.y_min);
            const bottom: f32 = @floatFromInt(poly.y_max);
            const ex = @max(@abs(left - s.x0), @abs(right - s.x0)) + 1.0;
            const ey = @max(@abs(top - s.y0), @abs(bottom - s.y0)) + 1.0;
            // Vertices at the ends of an int's range bound nothing: no window is one of any width.
            const far = x_min < -sane or x_max > sane or y_min < -sane or y_max > sane;
            poly.drift = if (far) std.math.inf(f32) else s.drift(ex, ey);
        }

        if (poly.clipped) poly.verts = try scene.keep(points[0..n]);
        scene.polys[scene.count] = poly;
        scene.count += 1;
    }
}

/// A band of the target: its sample rows, and each row's span of the polygon being filled.
const Band = struct {
    samples: []u32,
    left: []i32,
    right: []i32,
    /// Its first sample row, and the one past its last.
    top: i32,
    bottom: i32,
    width: usize,

    fn row(b: *const Band, y: i32) []u32 {
        return b.samples[@as(usize, @intCast(y - b.top)) * b.width ..][0..b.width];
    }
};

/// An edge's rows within [from, to) of the band given where it crosses
/// each sample row's centres: the first sample at or past it, as an edge on
/// a centre takes it for a left edge and leaves it for a right one.
fn edge(v: *const Viewport, band: *Band, from: i32, to: i32, a: [2]i32, b: [2]i32) void {
    if (a[1] == b[1]) return;

    const down = a[1] < b[1];
    const p = if (down) a else b;
    const q = if (down) b else a;
    const low = @max((p[1] +% v.mask) >> v.bits, from);
    const high = @min((q[1] +% v.mask) >> v.bits, to);
    if (low >= high) return;

    // x at row y is p.x + dx (y f - p.y) / dy sub-pixel units: its ceiling in
    // samples, kept as a quotient and a remainder and stepped a row at a time.
    // The products wrap only for vertices that numbers past any target left
    // at the ends of an int's range, whose spans are then whatever they are.
    const dx: i64 = @as(i64, q[0]) - p[0];
    const dy: i64 = @as(i64, q[1]) - p[1];
    const den = dy * v.f;
    const num = (@as(i64, p[0]) *% dy +% dx *% (@as(i64, low) * v.f - p[1])) +% (den - 1);
    var x = @divFloor(num, den);
    var rest = num - x * den;
    const step = @divFloor(dx * v.f, den);
    const step_rest = dx * v.f - step * den;
    const into = if (down) band.left else band.right;
    var y = low;
    while (y < high) : (y += 1) {
        into[@intCast(y - band.top)] = @intCast(std.math.clamp(x, 0, v.w));
        x += step;
        rest += step_rest;
        if (rest >= den) {
            rest -= den;
            x += 1;
        }
    }
}

/// A fill of one colour, where its triangle's own drift cannot turn a rounding.
const Flat = struct {
    /// The premultiplied source, and one less its alpha.
    s: F4,
    k: F4,
    /// How near a rounding's turn a 255th must lie for the drift to reach it.
    window: f32,
    solid: bool,
    /// The pixel a solid one writes, where no channel is near a turn.
    pixel: u32,
    constant: bool,

    fn of(transform: *const Transform, color: u32, drift: f32) Flat {
        const s = transform.shade(straight(color));
        const window = transform.window(drift);
        const solid = s[3] == 1.0;
        const t = s * @as(F4, @splat(255.0));
        return .{
            .s = s,
            .k = @splat(1.0 - s[3]),
            .window = window,
            .solid = solid,
            .pixel = pack(t),
            // A window not below a quarter is no window: also where it is not a number.
            .constant = solid and window < 0.25 and !nearTie(t, window),
        };
    }
};

/// The polygon's part within the band filled, source over what is there.
fn fillPoly(v: *const Viewport, scene: *const Scene, fills: []const Fill, band: *Band, poly: *const Poly, exact_only: bool) void {
    const from = @max(poly.y_min, band.top);
    const to = @min(poly.y_max, band.bottom);
    if (from >= to) return;

    const first: usize = @intCast(from - band.top);
    const rows: usize = @intCast(to - from);
    @memset(band.left[first..][0..rows], 0);
    @memset(band.right[first..][0..rows], 0);
    const points = scene.vertices(poly);
    const n = points.len;
    for (0..n) |i| {
        const next = if (i + 1 == n) 0 else i + 1;
        if (poly.forward) edge(v, band, from, to, points[i], points[next]) else edge(v, band, from, to, points[next], points[i]);
    }

    const fill = &fills[poly.fill];
    const transform = Transform.of(fill.row);
    const colors = [3]u32{
        fill.colors[fill.indices[poly.tri]],
        fill.colors[fill.indices[poly.tri + 1]],
        fill.colors[fill.indices[poly.tri + 2]],
    };
    const flat: ?Flat = if (poly.flat and !exact_only) Flat.of(&transform, colors[0], poly.drift) else null;
    var exact: ?Exact = null;
    var y = from;
    while (y < to) : (y += 1) {
        const at: usize = @intCast(y - band.top);
        const l = band.left[at];
        const r = band.right[at];
        if (l >= r) continue;

        const span = band.row(y)[@intCast(l)..@intCast(r)];
        if (flat) |f| {
            if (f.constant) {
                @memset(span, f.pixel);
                continue;
            }

            if (f.window < 0.25 and !f.solid) {
                // The destination is often one pixel along a span: its answer is kept.
                var last: u32 = 0;
                var last_out: u32 = 0;
                var have = false;
                var rowed = false;
                for (span, 0..) |*d, k| {
                    if (have and d.* == last) {
                        d.* = last_out;
                        continue;
                    }

                    const t = over(f.s, f.k, d.*);
                    if (nearTie(t, f.window)) {
                        if (exact == null) exact = Exact.of(v, &poly.p0, poly.first, colors, transform);
                        if (!rowed) {
                            exact.?.row(y);
                            rowed = true;
                        }

                        d.* = exact.?.sample(l + @as(i32, @intCast(k)), d.*);
                        continue;
                    }

                    last = d.*;
                    last_out = pack(t);
                    have = true;
                    d.* = last_out;
                }

                continue;
            }
        }

        if (exact == null) exact = Exact.of(v, &poly.p0, poly.first, colors, transform);
        exact.?.row(y);
        for (span, 0..) |*d, k| d.* = exact.?.sample(l + @as(i32, @intCast(k)), d.*);
    }
}

/// `rows` rows of `width` samples halved in place: each 2 by 2 the mean of
/// its four, a channel at a time, a half up; the rows keep their stride.
fn halve(samples: []u32, stride: usize, width: usize, rows: usize) void {
    const W8 = @Vector(8, u16);
    const half = width / 2;
    for (0..rows / 2) |y| {
        const upper = samples[2 * y * stride ..][0..width];
        const lower = samples[(2 * y + 1) * stride ..][0..width];
        const out = samples[y * stride ..][0..half];
        var x: usize = 0;
        // Four samples of each row, two pixels, at a time.
        while (x + 2 <= half) : (x += 2) {
            const a: @Vector(16, u8) = @bitCast(@as(@Vector(4, u32), upper[2 * x ..][0..4].*));
            const b: @Vector(16, u8) = @bitCast(@as(@Vector(4, u32), lower[2 * x ..][0..4].*));
            const sums = @as(@Vector(16, u16), a) + @as(@Vector(16, u16), b);
            const even: W8 = @shuffle(u16, sums, undefined, [8]i32{ 0, 1, 2, 3, 8, 9, 10, 11 });
            const odd: W8 = @shuffle(u16, sums, undefined, [8]i32{ 4, 5, 6, 7, 12, 13, 14, 15 });
            const mean: @Vector(8, u8) = @intCast((even + odd + @as(W8, @splat(2))) >> @as(@Vector(8, u4), @splat(2)));
            out[x..][0..2].* = @bitCast(mean);
        }

        while (x < half) : (x += 1) {
            var pixel: u32 = 0;
            inline for (.{ 0, 8, 16, 24 }) |shift| {
                const sum = ((upper[2 * x] >> shift) & 0xff) + ((upper[2 * x + 1] >> shift) & 0xff) +
                    ((lower[2 * x] >> shift) & 0xff) + ((lower[2 * x + 1] >> shift) & 0xff);
                pixel |= ((sum + 2) >> 2) << shift;
            }

            out[x] = pixel;
        }
    }
}

/// The fills drawn into `out`, the target's pixels as premultiplied ARGB,
/// a band of at most `budget` samples at a time.
pub fn draw(gpa: std.mem.Allocator, t: *const Target, fills: []const Fill, out: []u32, budget: usize) Error!void {
    if (t.width == 0 or t.height == 0) return error.InvalidParams;
    if (t.samples != 1 and t.samples != 2 and t.samples != 4) return error.InvalidParams;
    if (t.bits != 4 and t.bits != 8) return error.InvalidParams;
    if (t.width > max_side / t.samples or t.height > max_side / t.samples) return error.InvalidParams;
    if (t.flags & ~EXACT != 0) return error.InvalidParams;
    if (out.len != @as(usize, t.width) * t.height) return error.InvalidParams;

    var triangles: usize = 0;
    var most: usize = 0;
    for (fills) |*fill| {
        if (fill.positions.len != fill.colors.len * 2 or fill.flags & ~SNAP != 0) return error.InvalidParams;
        triangles += fill.indices.len / 3;
        most = @max(most, fill.colors.len);
    }

    const v = Viewport.of(t);
    const n: usize = t.samples;
    const width: usize = @intCast(v.w);

    var scene: Scene = .{ .gpa = gpa, .polys = try gpa.alloc(Poly, triangles) };
    defer gpa.free(scene.polys);
    defer if (scene.clipped.len != 0) gpa.free(scene.clipped);
    {
        const verts: Vertices = .{
            .x = try gpa.alloc(f32, most),
            .y = try gpa.alloc(f32, most),
            .at = try gpa.alloc([2]i32, most),
            .flags = try gpa.alloc(u8, most),
        };
        defer gpa.free(verts.x);
        defer gpa.free(verts.y);
        defer gpa.free(verts.at);
        defer gpa.free(verts.flags);
        for (fills, 0..) |*fill, index| {
            place(&v, t, fill, &verts);
            try setup(&v, &scene, fill, @intCast(index), &verts);
        }
    }

    // Each band's polygons, in draw order: counted, then placed. Counted as changes, one more
    // from a polygon's first band and one fewer past its last, so that many polygons over many
    // bands are counted before any of them is placed; what a band starts at is a u32, and a draw
    // of more places than that holds is refused before any is allocated.
    const band_px: usize = @max(1, @min(t.height, budget / (width * n)));
    const band_rows = band_px * n;
    const bands = (t.height + band_px - 1) / band_px;
    const starts = try gpa.alloc(u32, bands + 2);
    defer gpa.free(starts);
    @memset(starts, 0);
    const polys = scene.polys[0..scene.count];
    for (polys) |*p| {
        const from = @as(usize, @intCast(p.y_min)) / band_rows;
        const last = @as(usize, @intCast(p.y_max - 1)) / band_rows;
        starts[from + 1] +%= 1;
        starts[last + 2] -%= 1;
    }

    var within: u32 = 0;
    var total: u64 = 0;
    for (0..bands) |b| {
        within +%= starts[b + 1];
        total += within;
        starts[b + 1] = @truncate(total);
    }

    if (total > std.math.maxInt(u32)) return error.OutOfMemory;
    const refs = try gpa.alloc(u32, starts[bands]);
    defer gpa.free(refs);
    const next = try gpa.alloc(u32, bands);
    defer gpa.free(next);
    @memcpy(next, starts[0..bands]);
    for (polys, 0..) |*p, index| {
        const from = @as(usize, @intCast(p.y_min)) / band_rows;
        const last = @as(usize, @intCast(p.y_max - 1)) / band_rows;
        for (from..last + 1) |b| {
            refs[next[b]] = @intCast(index);
            next[b] += 1;
        }
    }

    var band: Band = .{
        .samples = try gpa.alloc(u32, band_rows * width),
        .left = try gpa.alloc(i32, band_rows),
        .right = try gpa.alloc(i32, band_rows),
        .top = 0,
        .bottom = 0,
        .width = width,
    };
    defer gpa.free(band.samples);
    defer gpa.free(band.left);
    defer gpa.free(band.right);
    const exact_only = t.flags & EXACT != 0;
    for (0..bands) |b| {
        const first = b * band_px;
        const count = @min(band_px, t.height - first);
        band.top = @intCast(first * n);
        band.bottom = @intCast((first + count) * n);
        const samples = band.samples[0 .. count * n * width];
        @memset(samples, t.clear);
        for (refs[starts[b]..starts[b + 1]]) |index| fillPoly(&v, &scene, fills, &band, &polys[index], exact_only);

        // Halved till a sample a pixel, then the pixels out.
        var side = n;
        while (side > 1) : (side /= 2) halve(samples, width, width * side / n, count * side);
        for (0..count) |y| @memcpy(out[(first + y) * t.width ..][0..t.width], samples[y * width ..][0..t.width]);
    }
}

/// A draw, as raster-kernel.ts writes it.
const Params = extern struct {
    width: u32,
    height: u32,
    samples: u32,
    bits: u32,
    view: [4]f32,
    unit: f32,
    clear: u32,
    flags: u32,
    /// Its FillParams, `fill_count` of them.
    fills: u32,
    fill_count: u32,
};

/// A fill's blocks: positions, colours, indices and the row's 16 floats.
const FillParams = extern struct {
    positions: u32,
    colors: u32,
    indices: u32,
    row: u32,
    vertex_count: u32,
    index_count: u32,
    flags: u32,
};

/// The draw the Params at `address` in the input describe: its pixels'
/// address, `width * height` premultiplied ARGB words, or 0 where the
/// params or the blocks they name are invalid or memory runs out.
fn rasterDraw(address: usize) callconv(.c) usize {
    if (!input.holds(address, @sizeOf(Params), @alignOf(Params))) return 0;
    const p = @as(*const Params, @ptrFromInt(address)).*;
    // Checked before anything is allocated by them: draw checks them again, with the rest.
    if (p.width == 0 or p.height == 0 or p.width > max_side or p.height > max_side) return 0;
    if (p.fill_count > std.math.maxInt(u32) / @sizeOf(FillParams)) return 0;
    if (!input.holds(p.fills, p.fill_count * @sizeOf(FillParams), @alignOf(FillParams))) return 0;

    const fills = arena.allocator.alloc(Fill, p.fill_count) catch return 0;
    for (fills, 0..) |*fill, k| {
        const r = @as(*const FillParams, @ptrFromInt(p.fills + k * @sizeOf(FillParams))).*;
        if (r.vertex_count > std.math.maxInt(u32) / 8 or r.index_count > std.math.maxInt(u32) / 4) return 0;
        if (!input.holds(r.positions, r.vertex_count * 8, 4) or !input.holds(r.colors, r.vertex_count * 4, 4)) return 0;
        if (!input.holds(r.indices, r.index_count * 4, 4) or !input.holds(r.row, 64, 4)) return 0;
        // No pointer is made of an address that may be 0, as an empty block's may.
        fill.* = .{
            .positions = if (r.vertex_count == 0) &.{} else @as([*]const f32, @ptrFromInt(r.positions))[0 .. r.vertex_count * 2],
            .colors = if (r.vertex_count == 0) &.{} else @as([*]const u32, @ptrFromInt(r.colors))[0..r.vertex_count],
            .indices = if (r.index_count == 0) &.{} else @as([*]const u32, @ptrFromInt(r.indices))[0..r.index_count],
            .row = @ptrFromInt(r.row),
            .flags = r.flags,
        };
    }

    const t: Target = .{
        .width = p.width,
        .height = p.height,
        .samples = p.samples,
        .bits = p.bits,
        .view = p.view,
        .unit = p.unit,
        .clear = p.clear,
        .flags = p.flags,
    };
    const out = arena.allocator.alloc(u32, @as(usize, p.width) * p.height) catch return 0;
    draw(arena.allocator, &t, fills, out, band_samples) catch return 0;
    return @intFromPtr(out.ptr);
}

comptime {
    if (builtin.target.cpu.arch.isWasm()) {
        @export(&rasterDraw, .{ .name = "rasterDraw" });
    }
}

const testing = std.testing;
const identity = [16]f32{ 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0 };
const white: u32 = 0xffffffff;

/// The view of a `width` by `height` bitmap's draw, as the WebGL backend sets it for a layer.
fn viewOf(width: u32, height: u32) [4]f32 {
    return .{ 2.0 / @as(f32, @floatFromInt(width)), 2.0 / @as(f32, @floatFromInt(height)), -1, -1 };
}

fn target(width: u32, height: u32, samples: u32) Target {
    return .{ .width = width, .height = height, .samples = samples, .view = viewOf(width, height) };
}

/// A rectangle's two triangles, which share its diagonal.
fn rectangle(x0: f32, y0: f32, x1: f32, y1: f32) [8]f32 {
    return .{ x0, y0, x1, y0, x1, y1, x0, y1 };
}

const quad = [6]u32{ 0, 1, 2, 0, 2, 3 };

fn drawOne(t: *const Target, positions: []const f32, colors: []const u32, indices: []const u32, row: *const [16]f32, flags: u32, out: []u32) !void {
    const fill: Fill = .{ .positions = positions, .colors = colors, .indices = indices, .row = row, .flags = flags };
    try draw(testing.allocator, t, &.{fill}, out, band_samples);
}

test "a sample on a left or top edge is covered, on a right or bottom edge not" {
    // Edges through the samples' centres: the left and top ones take theirs.
    var out: [16]u32 = undefined;
    const t = target(4, 4, 1);
    const positions = rectangle(0.5, 0.5, 2.5, 2.5);
    try drawOne(&t, &positions, &@as([4]u32, @splat(white)), &quad, &identity, 0, &out);
    const o: u32 = 0xffffffff;
    try testing.expectEqualSlices(u32, &.{ o, o, 0, 0, o, o, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 }, &out);
}

test "triangles that share an edge cover each sample once" {
    // Translucent, so that a sample covered twice would show: every sample of the square is one pixel.
    var out: [64]u32 = undefined;
    const t = target(8, 8, 1);
    const positions = [_]f32{ 0.3, 0.2, 7.6, 0.9, 6.8, 7.7, 0.7, 6.4, 3.9, 3.1 };
    const indices = [_]u32{ 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4 };
    try drawOne(&t, &positions, &@as([5]u32, @splat(0x80ffffff)), &indices, &identity, 0, &out);
    var covered: usize = 0;
    for (out) |p| {
        try testing.expect(p == 0 or p == 0x80808080);
        if (p != 0) covered += 1;
    }

    try testing.expect(covered > 30);
}

test "samples lie at (i + 0.5) / n of a pixel, and are halved a half up" {
    // A pixel's left 0.3: none of 1 sample, the first of 2 a side, the first of 4.
    const positions = rectangle(0, 0, 0.3, 1);
    const colors: [4]u32 = @splat(white);
    var out: [1]u32 = undefined;
    try drawOne(&target(1, 1, 1), &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqual(@as(u32, 0), out[0]);
    // Two of four at 255: 127.5, up.
    try drawOne(&target(1, 1, 2), &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqual(@as(u32, 0x80808080), out[0]);
    // Four of sixteen: 128 in the two left halves, then 64.
    try drawOne(&target(1, 1, 4), &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqual(@as(u32, 0x40404040), out[0]);
}

test "a vertex is placed on a 16th of a sample, or a 256th" {
    // 0.53 is a 16th's 8.48: on the sample's centre, which a left edge takes. At 256ths it is past it.
    const positions = rectangle(0.53, 0, 2, 1);
    const colors: [4]u32 = @splat(white);
    var out: [2]u32 = undefined;
    var t = target(2, 1, 1);
    try drawOne(&t, &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ white, white }, &out);
    t.bits = 8;
    try drawOne(&t, &positions, &colors, &quad, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, white }, &out);
}

test "a snapped vertex lies on a quarter of a pixel, a half to the even one" {
    // 0.625 is two and a half quarters: 0.5 snapped, the sample's centre; 0.875, three and a half, is 1.
    var out: [2]u32 = undefined;
    const t = target(2, 1, 1);
    const colors: [4]u32 = @splat(white);
    try drawOne(&t, &rectangle(0.625, 0, 2, 1), &colors, &quad, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, white }, &out);
    try drawOne(&t, &rectangle(0.625, 0, 2, 1), &colors, &quad, &identity, SNAP, &out);
    try testing.expectEqualSlices(u32, &.{ white, white }, &out);
    try drawOne(&t, &rectangle(0.375, 0, 2, 1), &colors, &quad, &identity, SNAP, &out);
    try testing.expectEqualSlices(u32, &.{ white, white }, &out);
    try drawOne(&t, &rectangle(0.875, 0, 2, 1), &colors, &quad, &identity, SNAP, &out);
    try testing.expectEqualSlices(u32, &.{ 0, white }, &out);
}

test "a row transforms and colours its fill" {
    // Twice as large and moved; red doubled past 1, alpha halved, blue's offset below 0.
    var row = identity;
    row[0] = 2;
    row[3] = 2;
    row[4] = 1;
    row[8] = 2;
    row[11] = 0.25;
    row[14] = -1;
    var out: [4]u32 = undefined;
    const t = target(4, 1, 1);
    // Straight red 200, green 100, blue 50, opaque.
    try drawOne(&t, &rectangle(0, 0, 1, 1), &@as([4]u32, @splat(0xff3264c8)), &quad, &row, 0, &out);
    // Alpha 63.75 is 64, and so red, 1 times it; green 100 of 255 times it is 25.
    try testing.expectEqualSlices(u32, &.{ 0, 0x40401900, 0x40401900, 0 }, &out);
}

test "source over blends the unrounded source" {
    // Red 78 at alpha 128 over opaque red 1: 78 * 128 / 255 + 1 * 127 / 255 is 39.15 + 0.50,
    // 40 together, where the rounded source, 39, over it would stay 39.
    var out: [1]u32 = undefined;
    const t = target(1, 1, 1);
    const positions = rectangle(0, 0, 1, 1) ++ rectangle(0, 0, 1, 1);
    const colors = @as([4]u32, @splat(0xff000001)) ++ @as([4]u32, @splat(0x8000004e));
    const indices = [_]u32{ 0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7 };
    try drawOne(&t, &positions, &colors, &indices, &identity, 0, &out);
    try testing.expectEqual(@as(u32, 0xff280000), out[0]);
}

test "a triangle past the target is clipped to it, and one wholly past a side is not drawn" {
    var out: [12]u32 = undefined;
    const t = target(4, 3, 1);
    const colors: [3]u32 = @splat(white);
    try drawOne(&t, &.{ -100, -100, 300, -100, -100, 300 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    for (out) |p| try testing.expectEqual(white, p);
    try drawOne(&t, &.{ 4.5, 0, 9, 0, 9, 3 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    for (out) |p| try testing.expectEqual(@as(u32, 0), p);
}

test "vertices that are no numbers, indices past the vertices and invalid targets draw nothing" {
    var out: [4]u32 = undefined;
    var t = target(2, 2, 1);
    const colors: [3]u32 = @splat(white);
    const nan = std.math.nan(f32);
    const inf = std.math.inf(f32);
    try drawOne(&t, &.{ 0, 0, nan, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0 }, &out);
    try drawOne(&t, &.{ 0, 0, inf, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0 }, &out);
    try drawOne(&t, &.{ -3e38, -3e38, 3e38, -3e38, 0, 3e38 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out);
    try drawOne(&t, &.{ 0, 0, 2, 0, 0, 2 }, &colors, &.{ 0, 1, 7, 0, 1 }, &identity, 0, &out);
    try testing.expectEqualSlices(u32, &.{ 0, 0, 0, 0 }, &out);

    t.samples = 3;
    try testing.expectError(error.InvalidParams, drawOne(&t, &.{ 0, 0, 2, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out));
    t.samples = 1;
    t.bits = 5;
    try testing.expectError(error.InvalidParams, drawOne(&t, &.{ 0, 0, 2, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out));
    t.bits = 4;
    try testing.expectError(error.InvalidParams, drawOne(&t, &.{ 0, 0, 2, 0 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out));
    t.width = 0;
    try testing.expectError(error.InvalidParams, drawOne(&t, &.{ 0, 0, 2, 0, 0, 2 }, &colors, &.{ 0, 1, 2 }, &identity, 0, &out));
}

test "colours interpolate between a triangle's vertices" {
    // Red from 0 on the left to 255 on the right: rising along a row, the same down a column.
    var out: [64]u32 = undefined;
    const t = target(8, 8, 1);
    const colors = [4]u32{ 0xff000000, 0xff0000ff, 0xff0000ff, 0xff000000 };
    try drawOne(&t, &rectangle(0, 0, 8, 8), &colors, &quad, &identity, 0, &out);
    for (0..8) |y| {
        for (0..8) |x| {
            const red = (out[y * 8 + x] >> 16) & 0xff;
            // The sample's centre, (x + 0.5) / 8 of the way: within a level of it.
            const expected: f32 = (@as(f32, @floatFromInt(x)) + 0.5) / 8.0 * 255.0;
            try testing.expect(@abs(@as(f32, @floatFromInt(red)) - expected) <= 1.0);
            try testing.expectEqual(@as(u32, 0xff), out[y * 8 + x] >> 24);
        }
    }
}

/// Random fills over a target: triangles inside and across it, slivers, on and off the
/// sub-pixel grid; opaque, translucent and of three colours; plain rows and coloured ones.
fn randomFills(random: std.Random, w: f32, h: f32, positions: []f32, colors: []u32, row: *[16]f32) void {
    const sliver = random.uintLessThan(u32, 4) == 0;
    const spread: f32 = if (random.boolean()) 1.0 else 3.0;
    for (0..positions.len / 2) |i| {
        positions[i * 2] = (random.float(f32) * spread - (spread - 1) / 2) * w;
        positions[i * 2 + 1] = (random.float(f32) * spread - (spread - 1) / 2) * h;
        if (random.uintLessThan(u32, 4) == 0) {
            positions[i * 2] = @round(positions[i * 2] * 4) / 4;
            positions[i * 2 + 1] = @round(positions[i * 2 + 1] * 4) / 4;
        }

        if (sliver and i % 3 == 2) {
            const k = random.float(f32);
            positions[i * 2] = positions[i * 2 - 4] + (positions[i * 2 - 2] - positions[i * 2 - 4]) * k + random.float(f32) * 0.2;
            positions[i * 2 + 1] = positions[i * 2 - 3] + (positions[i * 2 - 1] - positions[i * 2 - 3]) * k + random.float(f32) * 0.2;
        }
    }

    const kind = random.uintLessThan(u32, 4);
    var i: usize = 0;
    while (i < colors.len) : (i += 3) {
        const alpha: u32 = switch (kind) {
            0 => 255,
            1 => 128,
            else => random.uintLessThan(u32, 256),
        };
        const color = (alpha << 24) | random.uintLessThan(u32, 0x1000000);
        colors[i] = color;
        colors[i + 1] = if (kind == 3) random.int(u32) else color;
        colors[i + 2] = if (kind == 3) random.int(u32) else color;
    }

    row.* = identity;
    switch (random.uintLessThan(u32, 4)) {
        0 => {},
        // Half alpha, where a blend's 255ths lie on a rounding's turn again and again.
        1 => row[11] = 0.5,
        else => {
            for (8..12) |k| row[k] = random.float(f32) * 2;
            for (12..16) |k| row[k] = (random.float(f32) - 0.5) * 0.6;
        },
    }
}

test "a fill of one colour is drawn as its samples would be one by one" {
    var prng: std.Random.DefaultPrng = .init(41);
    const random = prng.random();
    var plain: [48 * 40]u32 = undefined;
    var exact: [48 * 40]u32 = undefined;
    var differing: usize = 0;
    for (0..600) |round| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        const width: u32 = 4 + random.uintLessThan(u32, 44 / samples);
        const height: u32 = 4 + random.uintLessThan(u32, 36 / samples);
        var t = target(width, height, samples);
        t.clear = if (random.boolean()) 0 else 0xff336699;
        t.bits = if (round % 5 == 0) 8 else 4;
        var positions: [36]f32 = undefined;
        var colors: [18]u32 = undefined;
        var row: [16]f32 = undefined;
        randomFills(random, @floatFromInt(width), @floatFromInt(height), &positions, &colors, &row);
        var indices: [18]u32 = undefined;
        for (&indices, 0..) |*index, k| index.* = @intCast(k);
        const count = width * height;
        try drawOne(&t, &positions, &colors, &indices, &row, 0, plain[0..count]);
        t.flags = EXACT;
        try drawOne(&t, &positions, &colors, &indices, &row, 0, exact[0..count]);
        try testing.expectEqualSlices(u32, exact[0..count], plain[0..count]);
        for (plain[0..count]) |p| differing += @intFromBool(p != t.clear);
    }

    try testing.expect(differing > 20_000);
}

test "bands of any height draw the same" {
    var prng: std.Random.DefaultPrng = .init(43);
    const random = prng.random();
    var whole: [40 * 40]u32 = undefined;
    var banded: [40 * 40]u32 = undefined;
    for (0..60) |_| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        const t = target(40, 40, samples);
        var positions: [36]f32 = undefined;
        var colors: [18]u32 = undefined;
        var row: [16]f32 = undefined;
        randomFills(random, 40, 40, &positions, &colors, &row);
        var indices: [18]u32 = undefined;
        for (&indices, 0..) |*index, k| index.* = @intCast(k);
        const fill: Fill = .{ .positions = &positions, .colors = &colors, .indices = &indices, .row = &row };
        try draw(testing.allocator, &t, &.{fill}, &whole, 1 << 24);
        // A row of pixels a band, then three.
        try draw(testing.allocator, &t, &.{fill}, &banded, 1);
        try testing.expectEqualSlices(u32, &whole, &banded);
        try draw(testing.allocator, &t, &.{fill}, &banded, 3 * 40 * samples * samples);
        try testing.expectEqualSlices(u32, &whole, &banded);
    }
}

test "a mesh's triangles cover its samples once each, wherever it lies" {
    // A fan about a point, its rim wherever: translucent, so that a sample covered twice, or one
    // within the rim left out, would show. Its triangles are wide: a sliver that a side of the
    // target cuts may turn over and leave a sample to its neighbours both, which the fuzz meets.
    var prng: std.Random.DefaultPrng = .init(47);
    const random = prng.random();
    var out: [32 * 32]u32 = undefined;
    for (0..300) |round| {
        const samples: u32 = @as(u32, 1) << random.uintLessThan(u2, 3);
        var t = target(32 / samples, 32 / samples, samples);
        // Unresolved: the samples themselves, as a target that many times the size.
        t.width *= samples;
        t.height *= samples;
        t.samples = 1;
        t.bits = if (round % 3 == 0) 8 else 4;
        // Four at least, a quarter turn and a half between two at most, so that the hub lies within.
        const rim = 4 + random.uintLessThan(usize, 9);
        const colors: [13]u32 = @splat(0x55ffffff);
        var positions: [26]f32 = undefined;
        const far: f32 = if (round % 2 == 0) 1 else 4;
        const size: f32 = @floatFromInt(t.width);
        const scale = @as(f32, @floatFromInt(samples));
        positions[0] = (random.float(f32) * 0.4 + 0.3) * size / scale;
        positions[1] = (random.float(f32) * 0.4 + 0.3) * size / scale;
        for (0..rim) |k| {
            const turn = (@as(f32, @floatFromInt(k)) + random.float(f32) * 0.5) * 2 * std.math.pi / @as(f32, @floatFromInt(rim));
            const reach = (0.15 + random.float(f32) * 0.3) * far * size / scale;
            positions[2 + k * 2] = positions[0] + @cos(turn) * reach;
            positions[3 + k * 2] = positions[1] + @sin(turn) * reach;
        }

        var indices: [36]u32 = undefined;
        for (0..rim) |k| {
            indices[k * 3] = 0;
            indices[k * 3 + 1] = @intCast(1 + k);
            indices[k * 3 + 2] = @intCast(1 + (k + 1) % rim);
        }

        const count = t.width * t.height;
        try drawOne(&t, positions[0 .. 2 + rim * 2], colors[0 .. 1 + rim], indices[0 .. rim * 3], &identity, 0, out[0..count]);
        var covered: usize = 0;
        for (out[0..count]) |p| {
            try testing.expect(p == 0 or p == 0x55555555);
            covered += @intFromBool(p != 0);
        }

        // The hub's sample, well within every rim, is covered.
        const hub = @as(usize, @intFromFloat(positions[1] * scale)) * t.width + @as(usize, @intFromFloat(positions[0] * scale));
        try testing.expectEqual(@as(u32, 0x55555555), out[hub]);
        try testing.expect(covered > 0);
    }
}

test "a draw of more places in its bands than a u32 counts is refused" {
    // 131,073 triangles down the whole of a target of 32,768 rows, a row a band: 2^32 and
    // 32,768 places, which wrapped would be 32,768.
    const triangles = 131073;
    const indices = try testing.allocator.alloc(u32, triangles * 3);
    defer testing.allocator.free(indices);
    for (indices, 0..) |*index, i| index.* = @intCast(i % 3);
    const t = target(2, max_side, 1);
    const out = try testing.allocator.alloc(u32, 2 * max_side);
    defer testing.allocator.free(out);
    const positions = [6]f32{ 0, 0, 2, 0, 0, max_side };
    const colors: [3]u32 = @splat(0xffffffff);
    const fill: Fill = .{ .positions = &positions, .colors = &colors, .indices = indices, .row = &identity, .flags = 0 };
    try testing.expectError(error.OutOfMemory, draw(testing.allocator, &t, &.{fill}, out, 1));
    // One alone is drawn.
    const one: Fill = .{ .positions = &positions, .colors = &colors, .indices = indices[0..3], .row = &identity, .flags = 0 };
    try draw(testing.allocator, &t, &.{one}, out, 1);
    try testing.expectEqual(@as(u32, 0xffffffff), out[0]);
}

test "the halving rounds each channel's mean to nearest, a half up" {
    var samples = [_]u32{
        0x01020304, 0x01020304, 0xff000001, 0x00000000,
        0x01020304, 0x01020305, 0x00000001, 0x00000001,
    };
    halve(&samples, 4, 4, 2);
    // 4, 4, 4, 5 is 4.25: 4. 255 of four is 63.75: 64. 1, 0, 1, 1 is 0.75: 1.
    try testing.expectEqual(@as(u32, 0x01020304), samples[0]);
    try testing.expectEqual(@as(u32, 0x40000001), samples[1]);
    var two = [_]u32{ 0x00000003, 0x00000004, 0x00000003, 0x00000004 };
    halve(&two, 2, 2, 2);
    // 3.5: 4.
    try testing.expectEqual(@as(u32, 4), two[0]);
}
