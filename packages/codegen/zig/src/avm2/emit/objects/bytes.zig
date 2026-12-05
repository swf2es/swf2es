// flash.utils.ByteArray's reads and writes of a fixed size, written in
// place where calls.zig's virtual finds a call bound to one: the bytes read
// or written at the position, which moves past them, as the runtime's
// native does (packages/runtime's natives/bytearray.ts): a read where the
// bytes are all below the length, and a write where they are, or where the
// buffer has the room for them, the length then raised to their end.
// Anything else is the call itself: a read past the length, which throws
// the EOFError, a write the buffer has to grow for, and any by a receiver
// whose class overrides one of the methods, which the runtime tells by its
// bytes' `direct` (natives/bytes.ts, whose FIXED_SIZE names the table's
// rows: a unit test holds the two together); a write past the length too
// where raising the length takes more than storing it, a worker sharing
// the bytes or they being the domain memory, for which their `room` is
// none. The native's own write takes the room the same way, so that a
// call appends as cheaply as a call can. The methods are the table's rows,
// each with its size and its access; one that reads or writes a length it
// finds as it goes (readUTF, readBytes, readObject and the like) stays a
// call.
const std = @import("std");
const Error = std.mem.Allocator.Error;
const domain_ = @import("../../link/domain.zig");
const Domain = domain_.Domain;
const method_ = @import("../method.zig");
const MethodEmitter = method_.MethodEmitter;
const values = @import("../values.zig");

/// What a write is given, which its call site has converted already.
const Takes = enum { nothing, number, boolean };

/// A read or write of `size` bytes: the access of the bytes `$y` at `$p`,
/// for a write `before` and `after` its value.
const Access = struct {
    name: []const u8,
    size: u8,
    takes: Takes = .nothing,
    before: []const u8,
    after: []const u8 = "",
};

// A typed array's and a DataView's stores convert a number as the natives
// do: modulo the size for the integers, and to the nearest float. A write
// gives undefined, as its call does, which an assignment's value is not.
const accesses = [_]Access{
    .{ .name = "readBoolean", .size = 1, .before = "$y.buffer[$p] !== 0" },
    .{ .name = "readByte", .size = 1, .before = "$y.view.getInt8($p)" },
    .{ .name = "readUnsignedByte", .size = 1, .before = "$y.buffer[$p]" },
    .{ .name = "readShort", .size = 2, .before = "$y.view.getInt16($p, $y.littleEndian)" },
    .{ .name = "readUnsignedShort", .size = 2, .before = "$y.view.getUint16($p, $y.littleEndian)" },
    .{ .name = "readInt", .size = 4, .before = "$y.view.getInt32($p, $y.littleEndian)" },
    .{ .name = "readUnsignedInt", .size = 4, .before = "$y.view.getUint32($p, $y.littleEndian)" },
    .{ .name = "readFloat", .size = 4, .before = "$y.view.getFloat32($p, $y.littleEndian)" },
    .{ .name = "readDouble", .size = 8, .before = "$y.view.getFloat64($p, $y.littleEndian)" },
    .{ .name = "writeBoolean", .size = 1, .takes = .boolean, .before = "$y.buffer[$p] = ", .after = " ? 1 : 0, void 0" },
    .{ .name = "writeByte", .size = 1, .takes = .number, .before = "$y.buffer[$p] = ", .after = ", void 0" },
    .{ .name = "writeShort", .size = 2, .takes = .number, .before = "$y.view.setInt16($p, ", .after = ", $y.littleEndian)" },
    .{ .name = "writeInt", .size = 4, .takes = .number, .before = "$y.view.setInt32($p, ", .after = ", $y.littleEndian)" },
    .{ .name = "writeUnsignedInt", .size = 4, .takes = .number, .before = "$y.view.setUint32($p, ", .after = ", $y.littleEndian)" },
    .{ .name = "writeFloat", .size = 4, .takes = .number, .before = "$y.view.setFloat32($p, ", .after = ", $y.littleEndian)" },
    .{ .name = "writeDouble", .size = 8, .takes = .number, .before = "$y.view.setFloat64($p, ", .after = ", $y.littleEndian)" },
};

/// The table's row for the call by dispatch id `disp`, bound to method m,
/// with `argc` arguments from register `from`; -1 for any other call. The
/// method is flash.utils.ByteArray's own and native, so that the receiver,
/// of that class or one below it, has the runtime's bytes; a write's value
/// is of the type its row takes.
pub fn accessOf(em: *MethodEmitter, disp: u32, m: i32, from: i32, argc: u32) i32 {
    if (m < 0) {
        return -1;
    }

    const domain = em.domain;
    const traits = &domain.traits;
    const holder = traits.methodTraits.get(@intCast(m));
    if (holder == .none or traits.kind.get(holder.index()) != .instance) {
        return -1;
    }

    // Only a library's method is native, and few of those are these.
    const t = holder.index();
    const index = traits.abc.get(t);
    const abc = domain.abcs.get(index);
    if (!abc.methodFlags[@as(u32, @intCast(m)) - domain.methodStart.get(index)].native or !isByteArray(domain, t)) {
        return -1;
    }

    const name = methodName(domain, t, disp);
    if (name == domain_.URI_None) {
        return -1;
    }

    const text = domain.stringOf(name);
    for (&accesses, 0..) |*access, k| {
        if (!std.mem.eql(u8, access.name, text)) {
            continue;
        }

        const given = switch (access.takes) {
            .nothing => argc == 0,
            .number => argc == 1 and values.isNumber(em, from),
            .boolean => argc == 1 and em.builtinOf(from) == .boolean,
        };
        return if (given) @intCast(k) else -1;
    }

    return -1;
}

/// Whether instance traits t are flash.utils.ByteArray's.
fn isByteArray(domain: *const Domain, t: u32) bool {
    const traits = &domain.traits;
    const index = traits.abc.get(t);
    const pool = &domain.abcs.get(index).pool;
    const mn = domain.abcs.get(index).instanceName[traits.owner.get(t)];
    if (pool.mnKind[mn] != .qname) {
        return false;
    }

    const ns = domain.abcNs.get(index)[pool.mnA[mn]];
    const uri = domain.nsUri.get(ns);
    return domain.nsType.get(ns) == .public and
        uri != domain_.URI_None and
        std.mem.eql(u8, domain.stringOf(uri), "flash.utils") and
        std.mem.eql(u8, domain.stringOf(domain.abcString.get(index)[pool.mnB[mn]]), "ByteArray");
}

/// The name of the public method that traits t bind dispatch id `disp` to
/// themselves, as a string id; URI_None if they bind none.
fn methodName(domain: *const Domain, t: u32, disp: u32) u32 {
    const traits = &domain.traits;
    const last = traits.memberEnd.get(t);
    var member = traits.memberStart.get(t);
    while (member < last) : (member += 1) {
        const b = traits.memberBinding.get(member);
        if (b.kind == .method and b.index() == disp) {
            const ns = traits.memberNs.get(member);
            const uri = domain.nsUri.get(ns);
            const public = domain.nsType.get(ns) == .public and (uri == domain_.URI_None or domain.stringLength.get(uri) == 0);
            return if (public) traits.memberName.get(member) else domain_.URI_None;
        }
    }

    return domain_.URI_None;
}

/// A write's value is in the access and in the call. A text held for it
/// longer than this is written once, bound to `$v`; a shorter one twice,
/// which measured faster for a Boolean's and a uint's than binding it.
const bind_over = 32;

/// The call of row `k` on the receiver in `src`, by dispatch id `disp`:
/// its bytes in `$y` and, where the runtime has them direct and they are
/// all there, the position in `$p` moved past them, to `$q` for a write,
/// and the access; else the call, which is the receiver's own method, and
/// throws or grows as it does. A read's bytes are there below the length;
/// a write's too, or within the room, the length then raised to their
/// end. A held text bound to `$v` is evaluated before the receiver is
/// read, which a held text, pure, allows.
pub fn inPlace(em: *MethodEmitter, k: i32, disp: u32, src: i32) Error!void {
    const out = &em.out;
    const access = &accesses[@intCast(k)];
    const writes = access.takes != .nothing;
    const bound = writes and em.heldLength(src + 1) > bind_over;
    em.bytesInPlace = true;
    try out.byte('(');
    if (bound) {
        try out.text("$v = ");
        try em.reg(src + 1);
        try out.text(", ");
    }

    try out.text("($y = ");
    try em.member(src);
    try out.text(".$bytes)?.direct === true && ");
    if (writes) {
        try out.text("(($q = ($p = $y.position) + ");
        try out.uint(access.size);
        try out.text(") <= $y.length || $q <= $y.room && ($y.length = $q, true)) ? ($y.position = $q, ");
        try out.text(access.before);
        if (bound) {
            try out.text("$v");
        } else {
            try em.regAgain(src + 1);
        }

        try out.text(access.after);
    } else {
        try out.text("($p = $y.position) + ");
        try out.uint(access.size);
        try out.text(" <= $y.length ? ($y.position = $p + ");
        try out.uint(access.size);
        try out.text(", ");
        try out.text(access.before);
    }

    try out.text(") : ");
    try em.read(src);
    try out.text(".$m");
    try out.uint(disp);
    try out.byte('(');
    if (bound) {
        try out.text("$v");
    } else if (writes) {
        try em.reg(src + 1);
    }

    try out.text("))");
}
