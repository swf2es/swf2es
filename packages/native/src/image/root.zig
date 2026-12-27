//! PNG, JPEG and GIF decoding for hosts with no image decoder of their own:
//! Wuffs, compiled unchanged beside wuffs.c, behind the few calls index.ts
//! makes. Each call works in a bump arena that the host resets first;
//! wuffs.c takes the decoder, its work buffer and the pixels from it, and
//! Wuffs itself allocates nothing.
const std = @import("std");

pub const panic = std.debug.no_panic;

const page = 65536;

// Statuses, as wuffs.c's; a call returns one.
const DONE = 0;

var base: usize = 0;
var top: usize = 0;

var result: usize = 0;
var result_width: u32 = 0;
var result_height: u32 = 0;

extern fn swf2es_image_size(data: [*]u8, size: usize, format: c_int, limit: u64, width: *u32, height: *u32) c_int;
extern fn swf2es_image_decode(data: [*]u8, size: usize, format: c_int, limit: u64, out: *[*]u8, width: *u32, height: *u32) c_int;

/// Memory up to `end`, grown if need be.
fn reserve(end: u64) bool {
    const have: u64 = @as(u64, @wasmMemorySize(0)) * page;
    if (end <= have) {
        return true;
    }

    if (end > 0xffff_0000) {
        return false;
    }

    return @wasmMemoryGrow(0, @intCast((end - have + page - 1) / page)) >= 0;
}

/// Forget everything allocated; memory is kept for the next call.
export fn reset() void {
    // The arena starts where memory first ended, past the data and the stack.
    if (base == 0) {
        base = @wasmMemorySize(0) * page;
    }

    top = base;
    result = 0;
    result_width = 0;
    result_height = 0;
}

/// `n` bytes, 16-aligned, growing memory as needed; 0 when it cannot.
export fn alloc(n: usize) usize {
    if (base == 0) {
        reset();
    }

    const start = std.mem.alignForward(u64, top, 16);
    if (!reserve(start +| n)) {
        return 0;
    }

    top = @intCast(start + n);
    return @intCast(start);
}

export fn swf2es_image_alloc(n: usize) ?*anyopaque {
    const p = alloc(n);
    return if (p == 0) null else @ptrFromInt(p);
}

export fn resultPointer() usize {
    return result;
}

export fn resultWidth() u32 {
    return result_width;
}

export fn resultHeight() u32 {
    return result_height;
}

/// The size decodeImage would give the image, at resultWidth() and
/// resultHeight(), from its headers.
export fn imageSize(input: usize, length: usize, format: c_int, limit: u32) i32 {
    return swf2es_image_size(@ptrFromInt(input), length, format, limit, &result_width, &result_height);
}

/// Decode the image file of `length` bytes at `input`, a PNG (0), a JPEG
/// (1) or a GIF (2), of at most `limit` pixels: its pixels at
/// resultPointer(), straight RGBA in top-down rows with no padding. The 8
/// bytes after the file are for it to write, as a JPEG's own past its data.
export fn decodeImage(input: usize, length: usize, format: c_int, limit: u32) i32 {
    var out: [*]u8 = undefined;
    var width: u32 = 0;
    var height: u32 = 0;
    const status = swf2es_image_decode(@ptrFromInt(input), length, format, limit, &out, &width, &height);
    if (status != DONE) {
        return status;
    }

    result = @intFromPtr(out);
    result_width = width;
    result_height = height;
    return DONE;
}
