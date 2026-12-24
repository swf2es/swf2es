//! Fills any contours by either rule in evenly spaced rows: what neither
//! libtess2 nor the bands (bands.zig) could fill in the memory there is
//! (tessellate.zig), a contour that crosses itself some 200,000 times and
//! more. Both make a vertex or more of each crossing, and so run out for the
//! crossings alone: 2,000 chords of a square take libtess2 all 128 MiB. Here
//! the fill is cut at the rows' sides, not at its crossings, into as many rows
//! as `most_through` edges through them allow, so that what is made has a
//! bound however often the fill crosses itself. Within a row the edges keep
//! the order they have at its middle, each span the rule fills a trapezoid
//! between two of them: exact but where edges cross or end within the row,
//! and off by less than its height there, a third of a pixel for 3,000 chords
//! of a 200-pixel square. No two spans of a row overlap, and rows meet along
//! one line. The output is libtess2's: positions, two a vertex, and
//! triangles, three indices each.
const std = @import("std");
const bands = @import("bands.zig");

const Edge = bands.Edge;

/// The most edges through rows, summed over the rows: at most half as many spans, 22 MiB of them.
/// Twice as many rows look much the same, half as many worse; and a draw on the CPU, which takes
/// 48 MiB (raster-kernel.ts), has room for three such fills of a colour, or two of a paint.
const most_through = 1 << 19;

/// The most rows, 16 MiB of their first edges: contours far apart leave most rows between them
/// empty, which most_through does not bound.
const most_rows = 1 << 22;

/// An edge through a row: where it is at the row's middle, its top and its bottom.
const Through = struct {
    middle: f64,
    top: f64,
    bottom: f64,
    edge: u32,

    fn before(_: void, a: Through, b: Through) bool {
        return a.middle < b.middle;
    }
};

/// The rows' places: the first's top, a row's height, and how many they are.
const Rows = struct {
    top: f64,
    height: f64,
    count: usize,

    /// The rows whose middle lies above `y`: an edge goes through those from its top's to its
    /// bottom's, so that edges that meet leave no row between them and share none, and every
    /// contour goes down through a row as often as up.
    fn above(rows: Rows, y: f64) u32 {
        const at = @ceil((y - rows.top) / rows.height - 0.5);
        return @intFromFloat(@min(@max(at, 0), @as(f64, @floatFromInt(rows.count))));
    }

    fn side(rows: Rows, row: usize) f64 {
        return rows.top + @as(f64, @floatFromInt(row)) * rows.height;
    }
};

/// `coords` filled by the non-zero rule or even-odd, each contour ending at its point in `ends`:
/// null where a coordinate, or what is reckoned with it, is not finite, or memory runs out.
pub fn fill(allocator: std.mem.Allocator, coords: []const f64, ends: []const u32, nonzero: bool) ?bands.Output {
    return build(allocator, coords, ends, nonzero) catch null;
}

fn build(allocator: std.mem.Allocator, coords: []const f64, ends: []const u32, nonzero: bool) !bands.Output {
    const edges = try bands.edgesOf(allocator, coords, ends);
    if (edges.len == 0) {
        return .{ .positions = &.{}, .indices = &.{} };
    }

    var top = std.math.inf(f64);
    var bottom = -std.math.inf(f64);
    var widest: f64 = 0;
    // How far the edges go down, all together.
    var fall: f64 = 0;
    for (edges) |edge| {
        top = @min(top, edge.y0);
        bottom = @max(bottom, edge.y1);
        widest = @max(widest, @abs(edge.x1 - edge.x0));
        fall += edge.y1 - edge.y0;
    }

    // Nor may what places an edge within it (Edge.x) overflow: the output is drawn unchecked.
    if (!std.math.isFinite(fall) or !std.math.isFinite((bottom - top) * widest)) {
        return error.NotFinite;
    }

    const wanted = @floor(most_through * ((bottom - top) / fall));
    const count: usize = @intFromFloat(@min(@max(1, wanted), @as(f64, most_rows)));
    const rows: Rows = .{ .top = top, .height = (bottom - top) / @as(f64, @floatFromInt(count)), .count = count };

    // The edges by the first row they go through, by counting.
    const firsts = try allocator.alloc(u32, count + 2);
    @memset(firsts, 0);
    var crossed: usize = 0;
    for (edges) |edge| {
        const first = rows.above(edge.y0);
        const end = rows.above(edge.y1);
        if (first < end) {
            firsts[first + 2] += 1;
            crossed += end - first;
        }
    }

    // The rows lie too far apart to meet any of it: refused, which is told apart from nothing to fill.
    if (crossed == 0) {
        return error.TooFar;
    }

    for (2..count + 2) |row| {
        firsts[row] += firsts[row - 1];
    }

    const ordered = try allocator.alloc(u32, firsts[count + 1]);
    for (edges, 0..) |edge, i| {
        const first = rows.above(edge.y0);
        if (first < rows.above(edge.y1)) {
            ordered[firsts[first + 1]] = @intCast(i);
            firsts[first + 1] += 1;
        }
    }

    const active = try allocator.alloc(u32, ordered.len);
    const through = try allocator.alloc(Through, ordered.len);
    var spans: Spans = .{
        .positions = try allocator.alloc(f64, crossed * 4),
        .indices = try allocator.alloc(i32, crossed * 3),
        .lowest = try allocator.alloc(u32, edges.len),
    };
    @memset(spans.lowest, 0);
    var actives: usize = 0;
    for (0..count) |row| {
        var kept: usize = 0;
        for (active[0..actives]) |i| {
            if (rows.above(edges[i].y1) > row) {
                active[kept] = i;
                kept += 1;
            }
        }

        const starting = ordered[firsts[row]..firsts[row + 1]];
        @memcpy(active[kept..][0..starting.len], starting);
        actives = kept + starting.len;

        const y0 = rows.side(row);
        const y1 = rows.side(row + 1);
        const line = through[0..actives];
        for (line, active[0..actives]) |*to, i| {
            const edge = edges[i];
            to.* = .{ .middle = edge.x((y0 + y1) / 2), .top = edge.x(y0), .bottom = edge.x(y1), .edge = i };
        }

        // A heap sort, as the bands': the least code.
        std.sort.heap(Through, line, {}, Through.before);

        var winding: i32 = 0;
        var from: ?Through = null;
        for (line, 0..) |*at, k| {
            // Two that cross within the row meet at its side instead, so that no two spans overlap.
            if (k > 0) {
                at.top = @max(at.top, line[k - 1].top);
                at.bottom = @max(at.bottom, line[k - 1].bottom);
            }

            winding += edges[at.edge].winding;
            const inside = if (nonzero) winding != 0 else (winding & 1) != 0;
            if (inside) {
                from = from orelse at.*;
            } else if (from) |left| {
                spans.add(left, at.*, y0, y1);
                from = null;
            }
        }
    }

    return .{ .positions = spans.positions[0 .. spans.vertices * 2], .indices = spans.indices[0..spans.corners] };
}

/// The trapezoids made so far, in room for as many as there can be.
const Spans = struct {
    positions: []f64,
    indices: []i32,
    /// Each edge's last vertex, at the bottom of a row, which the next row's top may start from.
    lowest: []u32,
    vertices: usize = 0,
    corners: usize = 0,

    /// The trapezoid between two edges through the row from `y0` to `y1`: a triangle where a side
    /// has come to a point.
    fn add(spans: *Spans, left: Through, right: Through, y0: f64, y1: f64) void {
        const pointed = left.top == right.top;
        const closed = left.bottom == right.bottom;
        if (pointed and closed) {
            return;
        }

        // Both of the top's first, as what the bottom's leave for the next row takes their place.
        const a = spans.upper(left, y0);
        const b = if (pointed) a else spans.upper(right, y0);
        const c = spans.vertex(right.bottom, y1);
        const d = if (closed) c else spans.vertex(left.bottom, y1);
        spans.lowest[right.edge] = c;
        spans.lowest[left.edge] = d;
        if (!pointed) {
            spans.triangle(a, b, c);
        }

        if (!closed) {
            spans.triangle(a, c, d);
        }
    }

    /// The vertex on the row's top at `at`: the one the row above left there, if it did.
    fn upper(spans: *Spans, at: Through, y: f64) u32 {
        const known = spans.lowest[at.edge];
        if (known < spans.vertices and spans.positions[known * 2] == at.top and spans.positions[known * 2 + 1] == y) {
            return known;
        }

        return spans.vertex(at.top, y);
    }

    fn vertex(spans: *Spans, x: f64, y: f64) u32 {
        const added: u32 = @intCast(spans.vertices);
        spans.positions[added * 2] = x;
        spans.positions[added * 2 + 1] = y;
        spans.vertices += 1;
        return added;
    }

    fn triangle(spans: *Spans, a: u32, b: u32, c: u32) void {
        for ([_]u32{ a, b, c }) |corner| {
            spans.indices[spans.corners] = @intCast(corner);
            spans.corners += 1;
        }
    }
};

const testing = std.testing;

/// The area `out`'s triangles cover, each counted once.
fn area(out: bands.Output) f64 {
    var sum: f64 = 0;
    var i: usize = 0;
    while (i < out.indices.len) : (i += 3) {
        const a: usize = @intCast(out.indices[i]);
        const b: usize = @intCast(out.indices[i + 1]);
        const c: usize = @intCast(out.indices[i + 2]);
        const p = out.positions;
        sum += @abs((p[b * 2] - p[a * 2]) * (p[c * 2 + 1] - p[a * 2 + 1]) - (p[c * 2] - p[a * 2]) * (p[b * 2 + 1] - p[a * 2 + 1])) / 2;
    }

    return sum;
}

/// `n` chords of a square of 200, one contour.
fn chords(allocator: std.mem.Allocator, n: usize) ![]f64 {
    var random = std.Random.DefaultPrng.init(n);
    const coords = try allocator.alloc(f64, n * 2);
    for (coords) |*value| {
        value.* = random.random().float(f64) * 200;
    }

    return coords;
}

test "straight sides, holes and crossings, by either rule" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const triangle = [_]f64{ 0, 0, 10, 0, 0, 10 };
    try testing.expectApproxEqAbs(@as(f64, 50), area(fill(arena.allocator(), &triangle, &.{3}, false).?), 1e-3);
    const nested = [_]f64{ 0, 0, 30, 0, 30, 30, 0, 30, 10, 10, 20, 10, 20, 20, 10, 20 };
    try testing.expectApproxEqAbs(@as(f64, 900), area(fill(arena.allocator(), &nested, &.{ 4, 8 }, true).?), 1e-2);
    try testing.expectApproxEqAbs(@as(f64, 800), area(fill(arena.allocator(), &nested, &.{ 4, 8 }, false).?), 1e-2);
    const bow = [_]f64{ 0, 0, 10, 10, 10, 0, 0, 10 };
    try testing.expectApproxEqAbs(@as(f64, 50), area(fill(arena.allocator(), &bow, &.{4}, true).?), 1e-3);
    try testing.expectApproxEqAbs(@as(f64, 50), area(fill(arena.allocator(), &bow, &.{4}, false).?), 1e-3);
}

test "contours drawn twice cover nothing by even-odd, however often they cross, and no spans overlap" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const once = try chords(arena.allocator(), 300);
    const coords = try std.mem.concat(arena.allocator(), f64, &.{ &.{ 0, 0, 200, 0, 200, 200, 0, 200 }, once, once });
    const out = fill(arena.allocator(), coords, &.{ 4, 304, 604 }, false).?;
    try testing.expectApproxEqAbs(@as(f64, 40000), area(out), 1e-3);
}

test "as many triangles at most for ten thousand chords as for a hundred" {
    for ([_]usize{ 100, 10000 }) |n| {
        for ([_]bool{ false, true }) |nonzero| {
            var arena = std.heap.ArenaAllocator.init(testing.allocator);
            defer arena.deinit();
            const out = fill(arena.allocator(), try chords(arena.allocator(), n), &.{@intCast(n)}, nonzero).?;
            try testing.expect(out.indices.len > 0 and out.indices.len <= (most_through + n) * 3);
            for (out.indices) |index| {
                try testing.expect(index >= 0 and @as(usize, @intCast(index)) * 2 < out.positions.len);
            }
        }
    }
}

test "contours however far apart" {
    for ([_]f64{ 1e4, 1e9, 1e30 }) |far| {
        var arena = std.heap.ArenaAllocator.init(testing.allocator);
        defer arena.deinit();
        const coords = try std.mem.concat(arena.allocator(), f64, &.{ try chords(arena.allocator(), 300), &.{ 0, far, 1, far, 0, far * 2 } });
        const out = fill(arena.allocator(), coords, &.{ 300, 303 }, true).?;
        try testing.expect(out.indices.len > 0 and out.indices.len <= (most_through + 303) * 3);
    }
}

test "nothing to fill, and what it refuses" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    try testing.expectEqual(0, fill(arena.allocator(), &.{ 0, 5, 10, 5, 20, 5 }, &.{3}, true).?.indices.len);
    try testing.expect(fill(arena.allocator(), &.{ 0, 0, std.math.nan(f64), 0, 0, 10 }, &.{3}, true) == null);
    try testing.expect(fill(arena.allocator(), &.{ 0, -1e308, 10, 1e308, 0, 1e308 }, &.{3}, true) == null);
    try testing.expect(fill(arena.allocator(), &.{ 0, 0, 1e200, 0, 0, 1e200 }, &.{3}, true) == null);
    try testing.expect(fill(arena.allocator(), &.{ 0, 0, 1, 0, 0, 1, 0, 1e12, 1, 1e12, 0, 1e12 + 1 }, &.{ 3, 6 }, true) == null);
    var none = std.testing.FailingAllocator.init(testing.allocator, .{ .fail_index = 0 });
    try testing.expect(fill(none.allocator(), &.{ 0, 0, 10, 0, 0, 10 }, &.{3}, true) == null);
}
