//! BitmapData's displacement map filter, as adl computes it and the
//! player's JS did before this replaced it (bitmap/filters.ts's displace):
//! each pixel reads the source at itself moved by its map's channels there,
//! (c - 128) × scale in 256ths, truncated toward 0 as adl's fixed point has
//! it, between pixels linearly with weights in 256ths, each truncated; past
//! the source rect as the mode says. The arithmetic is the JS's, in the same
//! order in f64: where the read lands is `sx * 256 + trunc((c - 128) *
//! scale)` converted by toInt32, so a scale of NaN or Infinity, or a place
//! past an int, reads where the JS read. bitmap.zig wraps it for Wasm.
const std = @import("std");
const color = @import("color.zig");

/// Past the source rect: wrapped, clamped to its edge, the pixel's own (ignore, its fraction
/// kept, then clamped), or the filter's colour; any other mode the JS clamped.
pub const Mode = enum(u32) { wrap, clamp, ignore, color, _ };

/// The map's channel each way: none reads 128, which moves nothing (but NaN and Infinity).
pub const Channel = enum(u32) { none, red, green, blue, alpha, _ };

/// One call's inputs, written by bitmap-kernel.ts at the start of the input
/// region; coordinates are the source bitmap's pixels.
pub const Params = extern struct {
    scale_x: f64,
    scale_y: f64,
    /// The tile: w × h pixels of output from (x, y), in row order at `out`.
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    /// The source rect, of some size, which may reach far past the bitmap.
    rx: i32,
    ry: i32,
    rw: u32,
    rh: u32,
    /// The source bitmap's width and height, and the block of it copied to
    /// `pixels`: every pixel of the bitmap the tile reads.
    sw: u32,
    sh: u32,
    bx: u32,
    by: u32,
    bw: u32,
    bh: u32,
    pixels: u32,
    /// The map's width and height, 0 for none; where its corner lies (ox,
    /// oy); and the block of it copied to `map`: every pixel the tile reads.
    mw: u32,
    mh: u32,
    ox: i32,
    oy: i32,
    mbx: u32,
    mby: u32,
    mbw: u32,
    mbh: u32,
    map: u32,
    component_x: Channel,
    component_y: Channel,
    mode: Mode,
    /// The colour mode's colour, straight ARGB, premultiplied here as the JS did.
    color: u32,
    out: u32,
    unused: u32,
};

comptime {
    // The offsets bitmap-kernel.ts writes the fields at.
    std.debug.assert(@offsetOf(Params, "x") == 16);
    std.debug.assert(@offsetOf(Params, "component_x") == 112);
    std.debug.assert(@sizeOf(Params) == 136);
}

/// What the kernel takes of a tile's and a block's sides, as blur.zig takes them.
const most_side = 0x100000;
const most_pixels: u64 = 1 << 28;

fn sized(w: u32, h: u32) bool {
    return w > 0 and h > 0 and w <= most_side and h <= most_side and @as(u64, w) * h <= most_pixels;
}

/// Whether `[at, at + size)` lies within `[0, length)`, a block's place within its bitmap.
fn within(at: u32, size: u32, length: u32) bool {
    return @as(u64, at) + size <= length;
}

/// Whether Params are as the wrapper gives them: else the kernel refuses them.
pub fn valid(p: *const Params) bool {
    if (!sized(p.w, p.h)) return false;
    if (p.rw == 0 or p.rh == 0 or p.rw > std.math.maxInt(i32) or p.rh > std.math.maxInt(i32)) return false;
    if (p.sw == 0 or p.sh == 0 or p.sw > most_side or p.sh > most_side) return false;
    if (!within(p.bx, p.bw, p.sw) or !within(p.by, p.bh, p.sh)) return false;
    if (@as(u64, p.bw) * p.bh > most_pixels) return false;
    if ((p.mw == 0) != (p.mh == 0) or p.mw > most_side or p.mh > most_side) return false;
    if (!within(p.mbx, p.mbw, p.mw) or !within(p.mby, p.mbh, p.mh)) return false;
    if (@as(u64, p.mbw) * p.mbh > most_pixels) return false;
    if (@backingInt(p.component_x) > @backingInt(Channel.alpha) or @backingInt(p.component_y) > @backingInt(Channel.alpha)) return false;
    return @backingInt(p.mode) <= @backingInt(Mode.color) and p.unused == 0;
}

/// The bytes the pixels, the map's and the output take, of params `valid` passed.
pub fn bytes(p: *const Params) struct { pixels: usize, map: usize, out: usize } {
    return .{
        .pixels = @as(usize, p.bw) * p.bh * 4,
        .map = @as(usize, p.mbw) * p.mbh * 4,
        .out = @as(usize, p.w) * p.h * 4,
    };
}

/// A block of a bitmap: its pixels, where it lies, and the bitmap's size.
const Block = struct {
    pixels: []const u32,
    x: i64,
    y: i64,
    w: i64,
    h: i64,
    width: i64,
    height: i64,

    /// The pixel at (x, y) of the bitmap: 0 past it, as the JS read. The
    /// wrapper's block holds every pixel the tile reads within it, so a
    /// read past the block is never made.
    inline fn at(b: Block, x: i64, y: i64) u32 {
        if (x < 0 or y < 0 or x >= b.width or y >= b.height) return 0;
        const bx = x - b.x;
        const by = y - b.y;
        if (bx < 0 or by < 0 or bx >= b.w or by >= b.h) return 0;
        return b.pixels[@intCast(by * b.w + bx)];
    }

    /// Whether (x, y) lies within the bitmap.
    inline fn holds(b: Block, x: i64, y: i64) bool {
        return x >= 0 and y >= 0 and x < b.width and y < b.height;
    }
};

/// The channel `channel` reads of a premultiplied pixel unmultiplied, as
/// color.unmultiply would give it, or 128 for none: the one channel alone.
inline fn channelOf(pixel: u32, channel: Channel) u32 {
    const a = pixel >> 24;
    const shift: u5 = switch (channel) {
        .red => 16,
        .green => 8,
        .blue => 0,
        .alpha => return a,
        else => return 128,
    };
    const c = (pixel >> shift) & 0xff;
    if (a == 255) return c;
    return @min(255, (c * color.reciprocal[a] + 127) >> 8);
}

/// A channel's moves as ints, where the places of a tile's pixels moved by them stay within one.
const Moves = struct {
    fn of(moves: *const [256]f64, at: i32, size: u32) ?[256]i32 {
        @setFloatMode(.strict);
        const far = @max(@abs(@as(i64, at)), @abs(@as(i64, at) + size)) * 256;
        var ints: [256]i32 = undefined;
        for (moves, &ints) |m, *i| {
            if (!(@abs(m) < 1 << 30)) return null;
            i.* = @intFromFloat(m);
            if (far + @abs(@as(i64, i.*)) >= 1 << 31) return null;
        }

        return ints;
    }
};

/// The source rect and the mode, which say what a read past the rect gives.
const Rect = struct {
    x: i64,
    y: i64,
    w: i64,
    h: i64,
    mode: Mode,
    colour: u32,

    /// The source at (cx, cy), the rect's mode past it.
    inline fn read(r: Rect, source: Block, cx: i64, cy: i64) u32 {
        var ix = cx - r.x;
        var iy = cy - r.y;
        if (ix >= 0 and iy >= 0 and ix < r.w and iy < r.h) return source.at(cx, cy);
        switch (r.mode) {
            .wrap => {
                ix = @mod(ix, r.w);
                iy = @mod(iy, r.h);
            },
            .color => return r.colour,
            else => {
                ix = @max(0, @min(r.w - 1, ix));
                iy = @max(0, @min(r.h - 1, iy));
            },
        }

        return source.at(r.x + ix, r.y + iy);
    }
};

/// The tile of the displaced source into `out`, from the blocks of the
/// source and the map the params name.
pub fn displace(p: *const Params, pixels: []const u32, map: []const u32, out: []u32) void {
    @setFloatMode(.strict);
    // The offset each channel's value makes, in 256ths, as the JS truncated
    // (c - 128) × scale: the same product for every pixel, none's at 128.
    var moves_x: [256]f64 = undefined;
    var moves_y: [256]f64 = undefined;
    for (0..256) |c| {
        const v: f64 = @floatFromInt(@as(i32, @intCast(c)) - 128);
        moves_x[c] = @trunc(v * p.scale_x);
        moves_y[c] = @trunc(v * p.scale_y);
    }

    // Where every place the tile reads lies within an int, the f64's sum is
    // the ints' exactly, and the conversion leaves it be: summed as ints.
    const ints_x = Moves.of(&moves_x, p.x, p.w);
    const ints_y = Moves.of(&moves_y, p.y, p.h);

    const source: Block = .{ .pixels = pixels, .x = p.bx, .y = p.by, .w = p.bw, .h = p.bh, .width = p.sw, .height = p.sh };
    const mapped: Block = .{ .pixels = map, .x = p.mbx, .y = p.mby, .w = p.mbw, .h = p.mbh, .width = p.mw, .height = p.mh };
    const rect: Rect = .{ .x = p.rx, .y = p.ry, .w = p.rw, .h = p.rh, .mode = p.mode, .colour = color.premultiply(p.color) };
    const left = rect.x;
    const top = rect.y;
    const right = rect.x + rect.w - 1;
    const bottom = rect.y + rect.h - 1;
    const w: usize = p.w;
    // Where all four corners lie within the rect and the block, which holds
    // only the bitmap's pixels, they are read from the block as they are.
    const inner_x0 = @max(source.x, left);
    const inner_y0 = @max(source.y, top);
    const inner_x1 = @min(source.x + source.w, right + 1) - 1;
    const inner_y1 = @min(source.y + source.h, bottom + 1) - 1;

    for (0..p.h) |row| {
        const sy: i64 = @as(i64, p.y) + @as(i64, @intCast(row));
        const my = sy - p.oy;
        const line = out[row * w ..][0..w];
        for (line, 0..) |*o, column| {
            const sx: i64 = @as(i64, p.x) + @as(i64, @intCast(column));
            const mx = sx - p.ox;
            // Where the map is not, the pixel keeps its own.
            if (!mapped.holds(mx, my)) {
                o.* = source.at(sx, sy);
                continue;
            }

            const m = mapped.at(mx, my);
            // Where to read, in 256ths, converted to an int as the JS's shifts converted it.
            const cx = channelOf(m, p.component_x);
            const cy = channelOf(m, p.component_y);
            const px: i32 = if (ints_x) |*t| @as(i32, @intCast(sx * 256)) + t[cx] else color.toInt32(@as(f64, @floatFromInt(sx)) * 256 + moves_x[cx]);
            const py: i32 = if (ints_y) |*t| @as(i32, @intCast(sy * 256)) + t[cy] else color.toInt32(@as(f64, @floatFromInt(sy)) * 256 + moves_y[cy]);
            var x0: i64 = px >> 8;
            var y0: i64 = py >> 8;
            const fx: u32 = @as(u32, @bitCast(px)) & 255;
            const fy: u32 = @as(u32, @bitCast(py)) & 255;
            // Ignoring, a place past the rect takes the pixel's own, its fraction kept.
            if (p.mode == .ignore) {
                if (x0 < left or x0 > right) x0 = sx;
                if (y0 < top or y0 > bottom) y0 = sy;
            }

            // The corners' weights in 256ths, each truncated, as adl's fixed point has them.
            const w00 = ((256 - fx) * (256 - fy)) >> 8;
            const w10 = (fx * (256 - fy)) >> 8;
            const w01 = ((256 - fx) * fy) >> 8;
            const w11 = (fx * fy) >> 8;
            if (x0 >= inner_x0 and x0 < inner_x1 and y0 >= inner_y0 and y0 < inner_y1) {
                const at: usize = @intCast((y0 - source.y) * source.w + (x0 - source.x));
                const stride: usize = @intCast(source.w);
                o.* = mix(pixels[at], pixels[at + 1], pixels[at + stride], pixels[at + stride + 1], w00, w10, w01, w11);
                continue;
            }

            o.* = mix(
                rect.read(source, x0, y0),
                rect.read(source, x0 + 1, y0),
                rect.read(source, x0, y0 + 1),
                rect.read(source, x0 + 1, y0 + 1),
                w00,
                w10,
                w01,
                w11,
            );
        }
    }
}

/// Four pixels weighed in 256ths, each channel's sum truncated: a channel a lane.
inline fn mix(c00: u32, c10: u32, c01: u32, c11: u32, w00: u32, w10: u32, w01: u32, w11: u32) u32 {
    const V = @Vector(4, u32);
    const lanes = struct {
        inline fn of(c: u32) V {
            return @as(@Vector(4, u8), @bitCast(c));
        }
    }.of;
    const v = lanes(c00) * @as(V, @splat(w00)) + lanes(c10) * @as(V, @splat(w10)) +
        lanes(c01) * @as(V, @splat(w01)) + lanes(c11) * @as(V, @splat(w11));
    // Weights that sum to 256 at most keep each sum under 256 × 256.
    return @bitCast(@as(@Vector(4, u8), @truncate(v >> @splat(8))));
}

/// Params over a whole source and map, both copied whole, the tile the rect.
fn whole(sw: u32, sh: u32, mw: u32, mh: u32) Params {
    return .{
        .scale_x = 0,
        .scale_y = 0,
        .x = 0,
        .y = 0,
        .w = sw,
        .h = sh,
        .rx = 0,
        .ry = 0,
        .rw = sw,
        .rh = sh,
        .sw = sw,
        .sh = sh,
        .bx = 0,
        .by = 0,
        .bw = sw,
        .bh = sh,
        .pixels = 0,
        .mw = mw,
        .mh = mh,
        .ox = 0,
        .oy = 0,
        .mbx = 0,
        .mby = 0,
        .mbw = mw,
        .mbh = mh,
        .map = 0,
        .component_x = .red,
        .component_y = .green,
        .mode = .wrap,
        .color = 0,
        .out = 0,
        .unused = 0,
    };
}

test "a map of 128 everywhere, or none, leaves the source as it was" {
    const source = [_]u32{ 0xff102030, 0x80402010, 0, 0xffffffff, 0x01010101, 0x7f000000 };
    const grey: [6]u32 = @splat(0xff808080);
    var out: [6]u32 = undefined;
    var p = whole(3, 2, 3, 2);
    p.scale_x = 50;
    p.scale_y = -7;
    displace(&p, &source, &grey, &out);
    try std.testing.expectEqualSlices(u32, &source, &out);

    p.mw = 0;
    p.mh = 0;
    p.mbw = 0;
    p.mbh = 0;
    displace(&p, &source, &.{}, &out);
    try std.testing.expectEqualSlices(u32, &source, &out);
}

test "a whole pixel's move reads its neighbour, wrapped, clamped or the colour past the rect" {
    const source = [_]u32{ 0xff000001, 0xff000002, 0xff000003 };
    // Red 0 at a scale of -2: (0 - 128) × -2 is 256, a whole pixel right.
    const map: [3]u32 = @splat(0xff008080);
    var out: [3]u32 = undefined;
    var p = whole(3, 1, 3, 1);
    p.scale_x = -2;
    displace(&p, &source, &map, &out);
    try std.testing.expectEqualSlices(u32, &.{ 0xff000002, 0xff000003, 0xff000001 }, &out);

    p.mode = .clamp;
    displace(&p, &source, &map, &out);
    try std.testing.expectEqualSlices(u32, &.{ 0xff000002, 0xff000003, 0xff000003 }, &out);

    p.mode = .color;
    p.color = 0x80ff0000;
    displace(&p, &source, &map, &out);
    try std.testing.expectEqualSlices(u32, &.{ 0xff000002, 0xff000003, color.premultiply(0x80ff0000) }, &out);

    p.mode = .ignore;
    displace(&p, &source, &map, &out);
    try std.testing.expectEqualSlices(u32, &.{ 0xff000002, 0xff000003, 0xff000003 }, &out);
}

test "half a pixel's move averages two neighbours, each weight truncated" {
    const source = [_]u32{ 0xff0000ff, 0xff000000 };
    // Red 192: (192 - 128) × 2 = 128, half a pixel.
    const map: [2]u32 = @splat(0xffc08080);
    var out: [2]u32 = undefined;
    var p = whole(2, 1, 2, 1);
    p.scale_x = 2;
    p.mode = .clamp;
    displace(&p, &source, &map, &out);
    try std.testing.expectEqual(@as(u32, 0xff00007f), out[0]);
}

test "a scale of NaN or Infinity reads at the bitmap's corner, as toInt32 takes the place" {
    const source = [_]u32{ 0xff000001, 0xff000002, 0xff000003, 0xff000004 };
    const map: [4]u32 = @splat(0xffff0080);
    var out: [4]u32 = undefined;
    var p = whole(2, 2, 2, 2);
    for ([_]f64{ std.math.nan(f64), std.math.inf(f64), -std.math.inf(f64) }) |scale| {
        p.scale_x = scale;
        p.scale_y = scale;
        p.component_y = .none;
        displace(&p, &source, &map, &out);
        // y reads 128, and 0 × NaN or Infinity is NaN: the corner both ways.
        try std.testing.expectEqualSlices(u32, &.{ 0xff000001, 0xff000001, 0xff000001, 0xff000001 }, &out);
    }
}

test "a place past an int wraps as the JS's shift wrapped it" {
    // At x 2^23, 256 × x is 2^31, which wraps to the int's least: the read lands at -2^23.
    const source = [_]u32{0xff00ff00};
    const map = [_]u32{0xff808080};
    var out: [1]u32 = undefined;
    var p = whole(1, 1, 1, 1);
    p.x = 1 << 23;
    p.rx = 1 << 23;
    p.ox = 1 << 23;
    p.mode = .color;
    p.color = 0xffabcdef;
    displace(&p, &source, &map, &out);
    try std.testing.expectEqual(@as(u32, 0xffabcdef), out[0]);
}

test "a channel read alone is the channel of the pixel unmultiplied" {
    for (0..256) |a| for (0..256) |c| {
        const pixel: u32 = @intCast((a << 24) | (c << 16) | ((255 - c) << 8) | ((c * 7) & 255));
        const straight = color.unmultiply(pixel);
        try std.testing.expectEqual((straight >> 16) & 0xff, channelOf(pixel, .red));
        try std.testing.expectEqual((straight >> 8) & 0xff, channelOf(pixel, .green));
        try std.testing.expectEqual(straight & 0xff, channelOf(pixel, .blue));
        try std.testing.expectEqual(straight >> 24, channelOf(pixel, .alpha));
        try std.testing.expectEqual(@as(u32, 128), channelOf(pixel, .none));
    };
}

test "params the wrapper never gives are refused" {
    const ok = whole(4, 4, 2, 2);
    try std.testing.expect(valid(&ok));
    var bad = ok;
    bad.w = 0;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.rw = 0x80000000;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.rh = 0;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.bx = 1;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.bw = std.math.maxInt(u32);
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.mh = 0;
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.mby = std.math.maxInt(u32);
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.component_x = @fromBackingInt(@intCast(5));
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.mode = @fromBackingInt(@intCast(4));
    try std.testing.expect(!valid(&bad));
    bad = ok;
    bad.unused = 1;
    try std.testing.expect(!valid(&bad));
}

test "every place and value at the ends of their ranges reads within the blocks" {
    var source: [3 * 2]u32 = undefined;
    for (&source, 0..) |*v, i| v.* = @truncate(i *% 0x9e3779b9);
    const map = [_]u32{ 0xffff00ff, 0x00000000, 0x80ff0040, 0xff00ff00, 0x01020304, 0xffffffff };
    var out: [3 * 2]u32 = undefined;
    const scales = [_]f64{ 0, -0.0, 1, -1, 0.5, 65535, -65535, 1e300, -1e300, std.math.nan(f64), std.math.inf(f64), -std.math.inf(f64), 5e-324 };
    const places = [_]i32{ 0, -1, 1 << 23, -(1 << 23), (1 << 30) - 4, -(1 << 30), std.math.maxInt(i32) - 3, std.math.minInt(i32) };
    for (scales) |sx| for (scales) |sy| for (places) |at| for (0..4) |mode| {
        var p = whole(3, 2, 3, 2);
        p.scale_x = sx;
        p.scale_y = sy;
        p.x = at;
        p.y = at;
        p.rx = at;
        p.ry = at;
        p.ox = at;
        p.oy = at;
        p.component_x = @fromBackingInt(@intCast(mode));
        p.component_y = @fromBackingInt(@intCast(4 - mode));
        p.mode = @fromBackingInt(@intCast(mode));
        displace(&p, &source, &map, &out);
    };
}
