// Decodes and verifies a method body the way avmplus' Verifier walks it:
// from the entry along fall-through, branches
// and the exception handlers that a reachable instruction can trigger.
// Unreachable bytes are never read, as in Flash.
//
// Every walk checks the method's structure as the verifier does, with its
// VerifyError numbers; with a domain the walk is typed, merging the states
// where paths join until none changes (avmplus' first phase), then walking
// the blocks once more in code order writing the IR (its second).
//
// The decoder lives in the call's arena: its scratch grows to the longest
// body of the call, and its IR is valid until the next decode.
const std = @import("std");
const Allocator = std.mem.Allocator;
const errors = @import("errors.zig");
const Diagnostics = errors.Diagnostics;
const Rejected = errors.Rejected;
/// A body's verification stops early: rejected, its VerifyError in the
/// Code, or out of memory.
const Error = errors.Error;
const memory = @import("../../memory.zig");
const ir_ = @import("../ir/ir.zig");
const Ir = ir_.Ir;
const domain_ = @import("../link/domain.zig");
const Domain = domain_.Domain;
const traits_ = @import("../link/traits.zig");
const Scope = traits_.Scope;
const TypeId = traits_.TypeId;
const TypeRef = traits_.TypeRef;
const types = @import("../link/types.zig");
const Abc = @import("abc.zig").Abc;
const C = @import("constants.zig");
const ops = @import("opcodes.zig");
const ConstantPool = @import("pool.zig").ConstantPool;
const properties = @import("properties.zig");
const Reader = @import("reader.zig").Reader;
const targets = @import("targets.zig");
const verify = @import("verify.zig");
const Op = @import("opcodes.zig").Op;
const IrOp = @import("../ir/ir.zig").Op;
const code_frame = @import("code/frame.zig");
const verifier = @import("code/verifier.zig");

/// The reachable instructions of one body, ordered by offset; entries past
/// `count` are stale. Operands: a is the first u30, the signed branch offset,
/// or pushbyte/pushshort's value; b the second u30 (debug: string index;
/// lookupswitch: case count - 1); c debug's register, or where lookupswitch's
/// case offsets start in `cases`.
pub const Code = struct {
    gpa: Allocator,
    /// none, or the VerifyError avmplus would throw; then the lists are incomplete.
    @"error": C.VerifyError = .none,
    /// The numbers avmplus' message for `error` names, where `numbered`.
    errorA: u32 = 0,
    errorB: u32 = 0,
    numbered: bool = false,
    count: u32 = 0,
    offset: []u32 = &.{},
    /// Offset of the next instruction in the code.
    next: []u32 = &.{},
    opcode: []Op = &.{},
    a: []i32 = &.{},
    b: []u32 = &.{},
    c: []u32 = &.{},
    /// lookupswitch case offsets, relative to the instruction; `caseCount` are valid.
    cases: []i32 = &.{},
    caseCount: u32 = 0,

    pub fn fail(self: *Code, err: C.VerifyError) void {
        if (self.@"error" == .none) {
            self.@"error" = err;
            self.numbered = false;
        }
    }

    /// fail, with the two numbers its message names.
    pub fn failWith(self: *Code, err: C.VerifyError, a: u32, b: u32) void {
        if (self.@"error" == .none) {
            self.@"error" = err;
            self.errorA = a;
            self.errorB = b;
            self.numbered = true;
        }
    }

    /// Room for `count` instructions; old contents are not kept.
    fn reserve(self: *Code, count: u32) Allocator.Error!void {
        if (self.offset.len >= count) {
            return;
        }

        const capacity = @max(count, self.offset.len * 2);
        self.offset = try self.gpa.alloc(u32, capacity);
        self.next = try self.gpa.alloc(u32, capacity);
        self.opcode = try self.gpa.alloc(Op, capacity);
        self.a = try self.gpa.alloc(i32, capacity);
        self.b = try self.gpa.alloc(u32, capacity);
        self.c = try self.gpa.alloc(u32, capacity);
    }

    fn pushCase(self: *Code, offset: i32) Allocator.Error!void {
        if (self.caseCount == self.cases.len) {
            const grown = try self.gpa.alloc(i32, @max(16, self.cases.len * 2));
            @memcpy(grown[0..self.caseCount], self.cases[0..self.caseCount]);
            self.cases = grown;
        }

        self.cases[self.caseCount] = offset;
        self.caseCount += 1;
    }
};

/// What each byte of a body is: the start of an instruction, inside one,
/// or not decoded yet (BodyDecoder.cover starts zeroed).
pub const Cover = enum(u8) { unseen = 0, start = 1, inside = 2 };

/// A frame value's flags. Their first two bits are the IR's entry flags.
pub const Flags = packed struct(u8) {
    not_null: bool = false,
    /// A with scope's.
    with: bool = false,
    /// Neither null nor undefined, as a null check of the same local found
    /// it since it was last set, on every path here: the verifier still does
    /// not know it not null, as avmplus' marks only the stack value it
    /// checked, but no check of it needs code.
    checked: bool = false,
    _: u5 = 0,

    pub const none: Flags = .{};

    const known_bits: u8 = @bitCast(Flags{ .not_null = true, .checked = true });
    const with_bit: u8 = @bitCast(Flags{ .with = true });

    /// What a copy, a coercion or a conversion keeps: not null, checked.
    pub inline fn known(f: Flags) Flags {
        return @bitCast(@as(u8, @bitCast(f)) & known_bits);
    }

    /// Whether no null check of it needs code.
    pub inline fn isKnown(f: Flags) bool {
        return f.not_null or f.checked;
    }

    /// An entry state's flags merged with a path's: not null and checked
    /// only if both are; with as the entry has it (mergeRange rejects a
    /// path that differs).
    pub inline fn merge(entry: Flags, value: Flags) Flags {
        return @bitCast(@as(u8, @bitCast(entry)) & (@as(u8, @bitCast(value)) | with_bit));
    }
};

comptime {
    // The IR's entry flags are the first two bits (Ir.addBlock's `& 3`,
    // the emitters' scopeWith), and the constants were 1, 2 and 4.
    std.debug.assert(@as(u8, @bitCast(Flags{ .not_null = true })) == 1);
    std.debug.assert(@as(u8, @bitCast(Flags{ .with = true })) == 2);
    std.debug.assert(@as(u8, @bitCast(Flags{ .checked = true })) == 4);
    std.debug.assert(@as(u8, @bitCast(NameParts{ .attr = true, .rtns = true, .rtname = true, .qname = true })) == 15);
    std.debug.assert(@as(u8, @bitCast(NameParts{ .rtname = true })) == 4);
}

/// What a stack value tells of a local: that it is a copy of the local, or
/// that the local is neither null nor undefined when the value is true, or
/// when it is false. Non-exhaustive: `local << 2 | kind`, as the decoder
/// computes them.
pub const Origin = enum(i32) {
    /// Nothing.
    none = -1,
    /// A stack value pushnull or pushundefined pushed.
    nullish = -2,
    _,

    /// Non-exhaustive: negated flips the two tests' bits, which a copy never is.
    pub const Kind = enum(u2) { copy = 0, if_true = 1, if_false = 2, _ };

    pub inline fn of(local_: u32, kind_: Kind) Origin {
        return @fromBackingInt(@bitCast((local_ << 2) | @backingInt(kind_)));
    }

    /// Whether it tells of a local: neither none nor nullish.
    pub inline fn isLocal(o: Origin) bool {
        return @backingInt(o) >= 0;
    }

    pub inline fn local(o: Origin) u32 {
        return @intCast(@backingInt(o) >> 2);
    }

    pub inline fn kind(o: Origin) Kind {
        return @fromBackingInt(@as(u2, @truncate(@as(u32, @bitCast(@backingInt(o))))));
    }

    /// A copy's origin as the test `k`: what its truth tells.
    pub inline fn asTest(o: Origin, k: Kind) Origin {
        return @fromBackingInt(@backingInt(o) | @backingInt(k));
    }

    /// The other test: what the value's falsehood tells.
    pub inline fn negated(o: Origin) Origin {
        return @fromBackingInt(@backingInt(o) ^ 3);
    }
};

/// The parts of a multiname given at run time, and whether it is an
/// attribute's or a qualified name's, as avmplus' Multiname flags.
pub const NameParts = packed struct(u8) {
    attr: bool = false,
    rtns: bool = false,
    rtname: bool = false,
    qname: bool = false,
    _: u4 = 0,
};

const empty_scope: Scope = .{};

pub const BodyDecoder = struct {
    gpa: Allocator,
    /// The last decode's result, overwritten by the next one.
    code: Code,
    r: Reader,
    abc: *Abc,
    /// The ABC's bytes and PADDING.
    data: []const u8,

    // Scratch for the body being decoded, sized to the longest body so far.
    capacity: u32 = 0,
    /// Whether each byte starts an instruction, lies inside one, or is .unseen.
    cover: []Cover = &.{},
    /// Offsets with a known frame state: branch and handler targets.
    known: []u8 = &.{},
    /// Targets of backward branches.
    loopHeader: []u8 = &.{},
    /// Each decoded instruction's operands and end, by its offset.
    slotNext: []u32 = &.{},
    slotA: []i32 = &.{},
    slotB: []u32 = &.{},
    slotC: []u32 = &.{},
    /// Operand and scope stack depth where each decoded instruction starts.
    stackAt: []u32 = &.{},
    scopeAt: []u32 = &.{},
    /// The frame state a known target is entered with; every path in must match.
    entryStack: []u32 = &.{},
    entryScope: []u32 = &.{},
    /// Where a known target's entry values start in entryType and entryFlags.
    entryAt: []u32 = &.{},
    /// Whether a known target is on the work list.
    pending: []u8 = &.{},
    /// The block whose walk last went through each instruction.
    walkOf: []u32 = &.{},
    /// Block starts still to walk, each at most once at a time.
    work: []u32 = &.{},
    workCount: u32 = 0,

    /// Where the body's code starts in `data`.
    start: u32 = 0,
    length: u32 = 0,
    instructions: u32 = 0,
    handlerFirst: u32 = 0,
    handlerCount: u32 = 0,
    tryFrom: u32 = 0,
    tryTo: u32 = 0,
    /// A branch into the middle of an instruction, reported after other errors.
    overlap: bool = false,

    // The method being verified and the frame state of the block being decoded.
    method: u32 = 0,
    methodFlags: C.MethodFlags = .{},
    maxStack: u32 = 0,
    localCount: u32 = 0,
    maxScope: u32 = 0,
    stack: u32 = 0,
    scope: u32 = 0,

    // Typed verification, with a domain; without one, an empty stand-in.
    domain: *Domain,
    typed: bool,
    index: u32 = 0,
    /// The method's domain-wide id, and the traits it belongs to, if any.
    global: u32 = 0,
    declarer: TypeRef = .none,
    outer: *const Scope = &empty_scope,
    frameSize: u32 = 0,
    /// The current values: locals, then maxScope scope entries, then the stack.
    valueType: []TypeId = &.{},
    valueFlags: []Flags = &.{},
    /// By value: the type a value the verifier has as * is known to be of,
    /// as it was before a coerce_a made it *, on every path here; * for
    /// none. avmplus' verifier forgets it, and so does every decision
    /// here that follows the verifier's types: only a conversion of the
    /// value reads it, to write no code where it changes nothing
    /// (frame.zig's narrow).
    knownType: []TypeId = &.{},
    entryType: []TypeId = &.{},
    entryFlags: []Flags = &.{},
    entryKnown: []TypeId = &.{},
    entryUsed: u32 = 0,
    /// By stack value, what it tells of a local in the block being walked,
    /// with that local's count of writes then.
    origin: []Origin = &.{},
    originWrite: []u32 = &.{},
    /// The count of writes of the local nullTest's result tells of.
    testWrite: u32 = 0,
    /// By local: how many times it was set.
    localWrites: []u32 = &.{},
    /// Each handler's exception type and catch scope type, the first
    /// handlerCount of them once a typed walk's checkHandlers succeeds.
    handlerType: []TypeId = &.{},
    /// Bumped whenever a local may have changed: a local set, or the frame
    /// loaded whole. A handler edge whose locals are the same as at the last
    /// merge into it, at the version of handlerMerged, changes nothing there.
    localsVersion: u64 = 1,
    handlerMerged: []u64 = &.{},
    handlerScope: []TypeId = &.{},
    /// avmplus' second verifier phase, writing the IR.
    emitPass: bool = false,
    /// Whether the second pass writes the IR: not in a decode that only
    /// verifies, as the Verifier's, whose IR nothing reads.
    writesIr: bool = true,
    /// Methods (domain-wide ids) whose scope chain the last decode captured.
    captured: std.ArrayList(u32) = .empty,
    /// The functions the last decode created, each with the index of its
    /// scope chain among those it was created in, in pairs.
    claims: std.ArrayList(u32) = .empty,
    /// The IR the second pass writes, valid until the next decode.
    ir: Ir,
    /// The block number of each block start.
    blockOf: []u32 = &.{},
    /// Whether the instruction being verified wrote its own IR, and the extra operand of a generic one.
    emitted: bool = false,
    rowC: i32 = 0,
    /// The instruction being verified.
    pc: u32 = 0,

    // The values of the block being walked, while a loop header's handler
    // edges are followed from its entry state instead.
    savedType: []TypeId = &.{},
    savedFlags: []Flags = &.{},
    savedKnown: []TypeId = &.{},

    // A decode a part at a time (begin, then proceed until it gives the
    // Code): how far it got. A part pauses only before an instruction,
    // with all the walk needs here, so the parts walk as one decode does.
    stage: Stage = .checks,
    body: u32 = 0,
    /// The bytes of instructions this part may walk, and has walked, an
    /// instruction walked again counted again: what a body's verification takes.
    walkLimit: u64 = std.math.maxInt(u64),
    walked: u64 = 0,
    /// A block paused before the instruction at `pausedPc`, entered at `pausedStart`.
    paused: bool = false,
    pausedStart: u32 = 0,
    pausedPc: u32 = 0,
    /// The next offset of the second pass.
    secondPc: u32 = 0,

    const Stage = enum { checks, first, second };

    /// A decoder of ABC `index` of `domain`, or untyped, with no domain, its
    /// scratch in `gpa`. Operands may read past the code up to the end of
    /// the ABC, as avmplus' do into its padding.
    pub fn init(gpa: Allocator, abc: *Abc, data: []const u8, domain: ?*Domain, index: u32) Allocator.Error!BodyDecoder {
        const dom = domain orelse stand: {
            const d = try gpa.create(Domain);
            d.* = try .init(gpa, gpa);
            break :stand d;
        };
        return .{
            .gpa = gpa,
            .code = .{ .gpa = gpa },
            .r = .init(data, 0, abc.length),
            .abc = abc,
            .data = data,
            .domain = dom,
            .typed = domain != null,
            .index = index,
            .ir = .{ .gpa = gpa },
        };
    }

    /// The decoder made to decode ABC `index` of `domain` instead, its scratch kept.
    pub fn retarget(self: *BodyDecoder, abc: *Abc, data: []const u8, domain: *Domain, index: u32) void {
        self.abc = abc;
        self.data = data;
        self.r = .init(data, 0, abc.length);
        self.domain = domain;
        self.typed = true;
        self.index = index;
    }

    pub inline fn byteAt(self: *const BodyDecoder, pc: u32) u8 {
        return self.data[self.start + pc];
    }

    /// The byte at `pc` as an opcode.
    pub inline fn opAt(self: *const BodyDecoder, pc: u32) Op {
        return @fromBackingInt(self.byteAt(pc));
    }

    /// Decode body `body`, created in scope chain `outer` (empty by default, as
    /// for a script's initializer); the result is valid until the next call.
    pub fn decode(self: *BodyDecoder, body: u32, outer: ?*const Scope) Allocator.Error!*Code {
        try self.begin(body, outer);
        return (try self.proceed(std.math.maxInt(u64))).?;
    }

    /// decode a part at a time: begin body `body`, then proceed until it
    /// gives the Code, with nothing else decoding in between.
    pub fn begin(self: *BodyDecoder, body: u32, outer: ?*const Scope) Allocator.Error!void {
        const abc = self.abc;
        const code = &self.code;
        code.@"error" = .none;
        code.errorA = 0;
        code.errorB = 0;
        code.numbered = false;
        code.count = 0;
        code.caseCount = 0;
        // Not the last body's: a body that fails before its second pass captures nothing.
        self.captured.clearRetainingCapacity();
        self.claims.clearRetainingCapacity();

        self.start = abc.bodyCode[body].start;
        self.length = abc.bodyCode[body].len;
        self.handlerFirst = abc.bodyExceptionStart[body];
        self.handlerCount = abc.bodyExceptionStart[body + 1] - self.handlerFirst;
        if (self.handlerMerged.len < self.handlerCount) {
            self.handlerMerged = try self.gpa.alloc(u64, self.handlerCount);
        }

        // No merge yet into this body's handlers: every version before now.
        @memset(self.handlerMerged[0..self.handlerCount], 0);
        self.localsVersion += 1;
        self.instructions = 0;
        self.workCount = 0;
        self.entryUsed = 0;
        self.overlap = false;
        self.r.failed = false;
        self.method = abc.bodyMethod[body];
        self.methodFlags = abc.methodFlags[self.method];
        self.maxStack = abc.bodyMaxStack[body];
        self.localCount = abc.bodyLocalCount[body];
        self.outer = outer orelse &empty_scope;
        self.body = body;
        self.stage = .checks;
        self.paused = false;
        self.emitPass = false;
        try self.reset();
    }

    /// Go on with the body begin began, walking `limit` bytes of its
    /// instructions at most, but at least one instruction: its Code once
    /// done, or null to go on in the next call.
    pub fn proceed(self: *BodyDecoder, limit: u64) Allocator.Error!?*Code {
        self.walkLimit = limit;
        self.walked = 0;
        // A rejected body keeps its Code, with the VerifyError and the
        // instructions decoded so far.
        self.walk() catch |err| {
            self.emitPass = false;
            switch (err) {
                error.Verify => return &self.code,
                error.OutOfMemory => return error.OutOfMemory,
            }
        };
        if (self.paused) {
            return null;
        }

        try self.pack();
        return &self.code;
    }

    /// decode's walks: the checks, the first pass, and the second, each
    /// going on where a part paused it.
    fn walk(self: *BodyDecoder) Error!void {
        if (self.stage == .checks) {
            // As Verifier::verify: frame limits, exception handlers, then parameters.
            try self.checkFrame(self.body);
            try self.checkHandlers();
            try self.checkParams();
            if (self.typed) {
                try self.initTypes();
            }

            // Code starting with a label is a block target, so loops may branch to it.
            // Otherwise the entry block has no target, but a typed walk may need to
            // walk it again, so its state is kept all the same.
            self.stack = 0;
            self.scope = 0;
            self.stage = .first;
            if (self.opAt(0) == .label) {
                try targets.target(self, -1, 0, 0, 0);
            } else {
                if (self.typed) {
                    self.entryStack[0] = 0;
                    self.entryScope[0] = 0;
                    try targets.saveEntry(self, 0);
                }

                try self.block(0, 0, 0);
                if (self.paused) {
                    return;
                }
            }
        }

        if (self.stage == .first) {
            if (try self.unpause()) {
                return;
            }

            while (self.workCount != 0) {
                self.workCount -= 1;
                const start = self.work[self.workCount];
                self.pending[start] = 0;
                targets.loadEntry(self, start);
                try self.block(start, self.entryStack[start], self.entryScope[start]);
                if (self.paused) {
                    return;
                }
            }

            if (self.overlap) {
                return self.fail(.kInvalidBranchTargetError);
            }

            if (!self.typed) {
                return;
            }

            try self.beginSecondPass();
            self.stage = .second;
        }

        try self.secondPass();
    }

    /// The block a part paused walked on: whether it paused again.
    fn unpause(self: *BodyDecoder) Error!bool {
        if (!self.paused) {
            return false;
        }

        self.paused = false;
        try self.blockFrom(self.pausedStart, self.pausedPc);
        return self.paused;
    }

    /// As the verifier's phase 2: walk the blocks in code order with their
    /// final entry states, writing the IR. emitPass until it ends.
    fn beginSecondPass(self: *BodyDecoder) Error!void {
        self.emitPass = true;
        self.captured.clearRetainingCapacity();
        self.claims.clearRetainingCapacity();
        self.secondPc = 0;
        if (!self.writesIr) {
            return;
        }

        const ir = &self.ir;
        ir.reset(self.localCount, self.maxScope, self.frameSize);
        // The IR adds a coercion or check here and there to the ABC's instructions.
        try ir.reserve(self.instructions + (self.instructions >> 2) + 16);
        ir.outerSize = self.outer.size;
        var blocks: u32 = 0;
        for (0..self.length) |p| {
            if (p == 0 or self.known[p] != 0) {
                self.blockOf[p] = blocks;
                blocks += 1;
            }
        }

        // A handler nothing in its range can throw into has no block, and no use.
        const abc = self.abc;
        for (0..self.handlerCount) |i| {
            const h = self.handlerFirst + @as(u32, @intCast(i));
            const to = abc.exceptionTarget[h];
            if (self.known[to] == 0) {
                continue;
            }

            try ir.addHandler(abc.exceptionFrom[h], abc.exceptionTo[h], self.blockOf[to], self.handlerTypeAt(@intCast(i)), self.handlerScopeAt(@intCast(i)));
        }
    }

    fn secondPass(self: *BodyDecoder) Error!void {
        if (self.paused) {
            // The block at secondPc, paused, then the ones after it.
            if (try self.unpause()) {
                return;
            }

            self.secondPc += 1;
        }

        while (self.secondPc < self.length) : (self.secondPc += 1) {
            const pc = self.secondPc;
            if (pc == 0 or self.known[pc] != 0) {
                targets.loadEntry(self, pc);
                if (self.writesIr) {
                    try self.ir.addBlock(pc, self.entryStack[pc], self.entryScope[pc], self.valueType, self.valueFlags);
                }

                try self.block(pc, self.entryStack[pc], self.entryScope[pc]);
                if (self.paused) {
                    return;
                }
            }
        }

        self.emitPass = false;
    }

    /// Write an IR instruction, typed as its destination is now.
    pub fn emit(self: *BodyDecoder, op: IrOp, dst: i32, src: i32, count: u32, a: u32, b: u32, c: i32, pc: u32) Error!void {
        if (!self.writesIr) {
            return;
        }

        const ir = &self.ir;
        const i = try ir.add(op, dst, src, count, a, b, c, pc);
        if (dst >= 0) {
            const d: u32 = @intCast(dst);
            ir.type[i] = self.valueType[d];
            ir.notNull[i] = self.valueFlags[d].not_null;
        }
    }

    /// Zeroed scratch for this body, growing it if the body is the longest yet.
    fn reset(self: *BodyDecoder) Allocator.Error!void {
        const length = self.length;
        if (length <= self.capacity) {
            @memset(self.cover[0..length], .unseen);
            @memset(self.known[0..length], 0);
            @memset(self.loopHeader[0..length], 0);
            @memset(self.pending[0..length], 0);
            return;
        }

        const capacity = @max(length, self.capacity *| 2);
        const gpa = self.gpa;
        self.cover = try memory.allocZeroed(gpa, Cover, capacity);
        self.known = try memory.allocZeroed(gpa, u8, capacity);
        self.loopHeader = try memory.allocZeroed(gpa, u8, capacity);
        self.pending = try memory.allocZeroed(gpa, u8, capacity);
        self.slotNext = try memory.allocZeroed(gpa, u32, capacity);
        self.slotA = try memory.allocZeroed(gpa, i32, capacity);
        self.slotB = try memory.allocZeroed(gpa, u32, capacity);
        self.slotC = try memory.allocZeroed(gpa, u32, capacity);
        self.stackAt = try memory.allocZeroed(gpa, u32, capacity);
        self.scopeAt = try memory.allocZeroed(gpa, u32, capacity);
        self.entryStack = try memory.allocZeroed(gpa, u32, capacity);
        self.entryScope = try memory.allocZeroed(gpa, u32, capacity);
        self.entryAt = try memory.allocZeroed(gpa, u32, capacity);
        self.walkOf = try memory.allocZeroed(gpa, u32, capacity);
        self.blockOf = try memory.allocZeroed(gpa, u32, capacity);
        self.work = try memory.allocZeroed(gpa, u32, capacity);
        self.capacity = capacity;
    }

    /// As Verifier::checkFrameDefinition: a scope size that is a u30, and a frame that fits.
    fn checkFrame(self: *BodyDecoder, body: u32) Rejected!void {
        const abc = self.abc;
        const scope = @as(i64, abc.bodyMaxScopeDepth[body]) - abc.bodyInitScopeDepth[body];
        const frame = @as(i64, self.localCount) + scope + self.maxStack;
        if (scope < 0 or frame > 0x7fffffff / 8) {
            return self.fail(.kCorruptABCError);
        }

        self.maxScope = @intCast(scope);
        self.frameSize = @intCast(frame);
    }

    /// As Verifier::checkParams: registers for this, the parameters and any rest or arguments.
    fn checkParams(self: *BodyDecoder) Rejected!void {
        const abc = self.abc;
        const params = abc.methodParamStart[self.method + 1] - abc.methodParamStart[self.method];
        if (self.localCount < params +% 1) {
            return self.fail(.kCorruptABCError);
        }

        if (self.methodFlags.need_rest or self.methodFlags.need_arguments) {
            try self.checkLocal(params + 1);
        }
    }

    pub fn checkLocal(self: *BodyDecoder, register: u32) Rejected!void {
        if (register >= self.localCount) {
            return self.failWith(.kInvalidRegisterError, register, 0);
        }
    }

    /// As Verifier::parseExceptionHandlers: known catch types, binding catch
    /// names and sane ranges.
    fn checkHandlers(self: *BodyDecoder) Error!void {
        const abc = self.abc;
        const domain = self.domain;
        const typed = self.typed;
        if (typed and self.handlerType.len < self.handlerCount) {
            const capacity = @max(self.handlerCount, self.handlerType.len * 2);
            self.handlerType = try self.gpa.alloc(TypeId, capacity);
            self.handlerScope = try self.gpa.alloc(TypeId, capacity);
        }

        // An earlier body's handler types read for this one's would give the
        // poison build other output.
        if (memory.poison and typed) {
            @memset(std.mem.sliceAsBytes(self.handlerType[0..self.handlerCount]), memory.poison_byte);
            @memset(std.mem.sliceAsBytes(self.handlerScope[0..self.handlerCount]), memory.poison_byte);
        }

        for (0..self.handlerCount) |i_| {
            const i: u32 = @intCast(i_);
            const h = self.handlerFirst + i;
            const from = abc.exceptionFrom[h];
            const to = abc.exceptionTo[h];
            const target = abc.exceptionTarget[h];
            const name = abc.exceptionName[h];
            var ty: TypeId = .any;
            if (typed and abc.exceptionType[h] != 0) {
                ty = try properties.typeName(self, abc.exceptionType[h]);
            }

            if (name != 0 and !isBinding(&abc.pool, name)) {
                return self.fail(.kCorruptABCError);
            }

            if (to < from or target < to or target >= self.length) {
                return self.fail(.kIllegalExceptionHandlerError);
            }

            if (i == 0 or from < self.tryFrom) {
                self.tryFrom = from;
            }

            if (i == 0 or to > self.tryTo) {
                self.tryTo = to;
            }

            if (typed) {
                self.handlerType[i] = ty;
                const scope = if (name == 0) domain.objectType() else try domain.catchTraits(self.index, h, name, ty);
                self.handlerScope[i] = scope;
            }
        }

        if (self.handlerCount == 0) {
            self.tryFrom = 0;
            self.tryTo = 0;
        }
    }

    /// As the start of Verifier::verify: the method's signature, and the entry
    /// state: `this` and the parameters of their types, `this` not null, the
    /// rest or arguments array, then untyped locals.
    fn initTypes(self: *BodyDecoder) Error!void {
        const domain = self.domain;
        const traits = &domain.traits;
        self.global = domain.methodStart.get(self.index) + self.method;
        self.declarer = traits.methodTraits.get(self.global);
        var diag: Diagnostics = .{};
        traits.sign(domain, self.global, &diag) catch |err| return self.linkFailed(err, &diag);

        if (self.valueType.len < self.frameSize) {
            const gpa = self.gpa;
            self.valueType = try memory.allocZeroed(gpa, TypeId, self.frameSize);
            self.valueFlags = try memory.allocZeroed(gpa, Flags, self.frameSize);
            self.knownType = try gpa.alloc(TypeId, self.frameSize);
            self.origin = try memory.allocZeroed(gpa, Origin, self.frameSize);
            self.originWrite = try memory.allocZeroed(gpa, u32, self.frameSize);
            self.localWrites = try memory.allocZeroed(gpa, u32, self.frameSize);
        }

        @memset(self.knownType[0..self.frameSize], .any);
        const m = self.global;
        const count = traits.paramCount.get(m);
        self.setValue(0, traits.receiverType.get(m), .{ .not_null = true });
        for (0..count) |p| {
            self.setValue(@intCast(p + 1), traits.paramType.get(traits.paramStart.get(m) + @as(u32, @intCast(p))), .none);
        }

        var firstLocal = count + 1;
        if (self.methodFlags.need_rest or self.methodFlags.need_arguments) {
            self.setValue(firstLocal, domain.arrayType, .{ .not_null = true });
            firstLocal += 1;
        }

        var i = firstLocal;
        while (i < self.localCount) : (i += 1) {
            self.setValue(i, .any, .none);
        }
    }

    // Its frame's values and the typed helpers on them (code/frame.zig).
    pub const setValue = code_frame.setValue;
    pub const originOf = code_frame.originOf;
    pub const truthOf = code_frame.truthOf;
    pub const equalsNull = code_frame.equalsNull;
    const nullTest = code_frame.nullTest;
    pub const markChecked = code_frame.markChecked;
    pub const pushNullish = code_frame.pushNullish;
    pub const pushLocal = code_frame.pushLocal;
    pub const stackBase = code_frame.stackBase;
    pub const peek = code_frame.peek;
    pub const typeOf = code_frame.typeOf;
    pub const handlerTypeAt = code_frame.handlerTypeAt;
    pub const handlerScopeAt = code_frame.handlerScopeAt;
    pub const isNotNull = code_frame.isNotNull;
    pub const mergeEntry = code_frame.mergeEntry;
    pub const mergeRange = code_frame.mergeRange;
    pub const push = code_frame.push;
    pub const popPush = code_frame.popPush;
    pub const coerce = code_frame.coerce;
    pub const retype = code_frame.retype;
    pub const convert = code_frame.convert;
    pub const untype = code_frame.untype;
    pub const knownOf = code_frame.knownOf;
    pub const keepable = code_frame.keepable;
    pub const copyKnown = code_frame.copyKnown;
    pub const narrow = code_frame.narrow;
    pub const checkNull = code_frame.checkNull;
    pub const peekType = code_frame.peekType;
    pub const emitOn = code_frame.emitOn;
    pub const checkString = code_frame.checkString;

    /// Decode and check one block from `start` until it ends or runs into another block.
    pub fn block(self: *BodyDecoder, start: u32, stack: u32, scope: u32) Error!void {
        self.stack = stack;
        self.scope = scope;
        // Every way in has its own copies.
        if (self.typed) {
            @memset(self.origin[0..self.frameSize], .none);
        }

        return self.blockFrom(start, start);
    }

    /// block, from `from` on: pausing before an instruction once the part
    /// has walked its walkLimit.
    fn blockFrom(self: *BodyDecoder, start: u32, from: u32) Error!void {
        const code = &self.code;
        var pc = from;
        while (true) {
            if (self.walked >= self.walkLimit) {
                self.paused = true;
                self.pausedStart = start;
                self.pausedPc = pc;
                return;
            }

            if (pc >= self.length) {
                return self.fail(.kCannotFallOffMethodError);
            }

            const opcode = self.opAt(pc);
            const info = opcode.info();
            const operands = info.operands;
            if (operands == .illegal or
                (!self.abc.hasFloatSupport() and
                    (opcode == .pushfloat or opcode == .convert_f or opcode == .unplus)))
            {
                return self.failWith(.kIllegalOpcodeError, @backingInt(opcode), pc);
            }

            if (pc != start and (opcode == .label or self.known[pc] != 0)) {
                return targets.target(self, @as(i64, pc) - 1, pc, self.stack, self.scope);
            }

            // A loop header's implicit interrupt check can throw too, with the
            // state the block is entered with.
            const flags = info.flags;
            if (flags.throws or (pc == start and self.typed and self.loopHeader[pc] != 0)) {
                try targets.throwsAt(self, pc);
            }

            // Decoded already, walking through from an earlier block: without types
            // it was checked with the same depths, so only a typed walk goes on.
            if (self.cover[pc] == .start) {
                if (!self.typed) {
                    return;
                }
            } else {
                try self.decodeAt(pc, opcode, operands);
            }

            self.walkOf[pc] = start;
            self.stackAt[pc] = self.stack;
            self.scopeAt[pc] = self.scope;
            const testing: Origin = if (self.typed) self.nullTest(opcode) else .none;
            try verify.verifyAt(self, pc, opcode);

            if (testing.isLocal() and (opcode == .equals or opcode == .not)) {
                const i = self.peek(1);
                self.origin[i] = testing;
                self.originWrite[i] = self.testWrite;
            }

            // Targets get the state after the instruction, as in the verifier.
            const next = self.slotNext[pc];
            self.walked += next - pc;
            const now_stack = self.stack;
            const now_scope = self.scope;
            if (operands == .branch) {
                // A test of a local goes on with it neither null nor undefined where it tells so.
                const local = if (testing.isLocal()) testing.local() else 0;
                const kind = testing.kind();
                const before: Flags = if (testing.isLocal() and kind == .if_true) self.markChecked(local) else .none;
                try targets.target(self, pc, @as(i64, next) + self.slotA[pc], now_stack, now_scope);

                if (testing.isLocal()) {
                    if (kind == .if_true) {
                        self.valueFlags[local] = before;
                        self.localsVersion += 1;
                    } else {
                        _ = self.markChecked(local);
                    }
                }
            } else if (opcode == .lookupswitch) {
                try targets.target(self, pc, @as(i64, pc) + self.slotA[pc], now_stack, now_scope);

                const first = self.slotC[pc];
                const last = first + self.slotB[pc];
                var i = first;
                while (i <= last) : (i += 1) {
                    try targets.target(self, pc, @as(i64, pc) + code.cases[i], now_stack, now_scope);
                }
            }

            if (flags.terminal) {
                return;
            }

            pc = next;
        }
    }

    /// Decode the instruction at `pc` into its slots.
    fn decodeAt(self: *BodyDecoder, pc: u32, opcode: Op, operands: ops.Operands) Error!void {
        const code = &self.code;
        const r = &self.r;
        r.pos = self.start + pc + 1;

        var a: i32 = 0;
        var b: u32 = 0;
        var c: u32 = 0;
        var wide: u32 = 0;
        switch (operands) {
            .u30 => {
                wide = r.u32_();
                a = @bitCast(wide);
            },
            .u30u30 => {
                a = @bitCast(r.u32_());
                b = r.u32_();
                wide = @as(u32, @bitCast(a)) | b;
            },
            .branch => a = r.s24(),
            .byte => a = @as(i8, @bitCast(@as(u8, @truncate(r.u8_())))),
            // The one u30 operand not range-checked: its low 16 bits are sign-extended.
            .short => a = @as(i16, @bitCast(@as(u16, @truncate(r.u32_())))),
            .debug => {
                a = @intCast(r.u8_());
                b = r.u32_();
                c = r.u8_();
                _ = r.u32_();
                wide = b;
            },
            .switch_table => {
                a = r.s24();
                b = r.u32_();
                wide = b;
            },
            else => {},
        }

        if (wide & 0xc0000000 != 0) {
            return self.fail(.kCorruptABCError);
        }

        const codeEnd = self.start + self.length;
        if (r.failed or r.pos > codeEnd) {
            return self.fail(.kLastInstExceedsCodeSizeError);
        }

        if (opcode == .lookupswitch) {
            c = code.caseCount;
            const caseCount = @as(u64, b) + 1;
            if (@as(u64, r.pos) + caseCount * 3 > codeEnd) {
                return self.fail(.kLastInstExceedsCodeSizeError);
            }

            var i: u64 = 0;
            while (i < caseCount) : (i += 1) {
                try code.pushCase(r.s24());
            }
        }

        const next: u32 = @intCast(r.pos - self.start);
        var p = pc + 1;
        while (p < next) : (p += 1) {
            if (self.cover[p] == .start) {
                self.overlap = true;
            }

            self.cover[p] = .inside;
        }

        if (self.cover[pc] == .inside) {
            self.overlap = true;
        }

        self.cover[pc] = .start;
        self.slotNext[pc] = next;
        self.slotA[pc] = a;
        self.slotB[pc] = b;
        self.slotC[pc] = c;
        self.instructions += 1;
    }

    /// Reject the body with VerifyError `err`.
    pub fn fail(self: *BodyDecoder, err: C.VerifyError) Rejected {
        self.code.fail(err);
        return error.Verify;
    }

    /// The body rejected with the VerifyError linking rejected with, `err`
    /// from a call given `diag`; running out of memory goes on up.
    pub fn linkFailed(self: *BodyDecoder, err: errors.Error, diag: *const Diagnostics) Error {
        return switch (err) {
            error.Verify => self.fail(diag.code),
            error.OutOfMemory => error.OutOfMemory,
        };
    }

    /// fail, with the numbers its message names.
    pub fn failWith(self: *BodyDecoder, err: C.VerifyError, a: u32, b: u32) Rejected {
        self.code.failWith(err, a, b);
        return error.Verify;
    }

    /// Copy the decoded instructions into `code` in offset order.
    fn pack(self: *BodyDecoder) Allocator.Error!void {
        const code = &self.code;
        try code.reserve(self.instructions);

        var i: u32 = 0;
        for (0..self.length) |p_| {
            const p: u32 = @intCast(p_);
            if (self.cover[p] == .start) {
                code.offset[i] = p;
                code.next[i] = self.slotNext[p];
                code.opcode[i] = self.opAt(p);
                code.a[i] = self.slotA[p];
                code.b[i] = self.slotB[p];
                code.c[i] = self.slotC[p];
                i += 1;
            }
        }

        code.count = i;
    }
};

/// As avmplus' Multiname::isBinding for a catch variable: a QName or Multiname
/// with a name, not an attribute or runtime name. A TypeName stands for its base.
pub fn isBinding(pool: *const ConstantPool, index: u32) bool {
    return switch (pool.baseName(index)) {
        .qname => |q| !q.attribute and q.ns != 0 and q.name != 0,
        .multiname => |m| !m.attribute and m.name != 0,
        else => false,
    };
}

/// A multiname's parts.
pub fn nameParts(pool: *const ConstantPool, index: u32) NameParts {
    const mn = pool.baseName(index);
    var parts: NameParts = switch (mn) {
        .qname => .{ .qname = true },
        .rtqname => .{ .qname = true, .rtns = true },
        .rtqname_late => .{ .qname = true, .rtns = true, .rtname = true },
        .multiname_late => .{ .rtname = true },
        .multiname, .type_name, .none => .{},
    };
    parts.attr = mn.isAttribute();
    return parts;
}

/// Verifying an ABC's methods (code/verifier.zig).
pub const verifyMethods = verifier.verifyMethods;
pub const verifyEveryBody = verifier.verifyEveryBody;
pub const Verifier = verifier.Verifier;
pub const VERIFY_COST = verifier.VERIFY_COST;
pub const BODY_COST = verifier.BODY_COST;
pub const DEFERRED = verifier.DEFERRED;

/// The one decoder of a call, made for ABC `index`: its scratch kept from
/// one use to the next within the call, and given back with the call's
/// arena. The domain holds it for the call: each Change starts without one.
pub fn bodyDecoder(domain: *Domain, index: u32) Allocator.Error!*BodyDecoder {
    const abc = domain.abcs.get(index);
    const data = domain.abcBuffer.get(index);
    if (domain.decoder) |decoder| {
        decoder.retarget(abc, data, domain, index);
        return decoder;
    }

    const decoder = try domain.scratch.create(BodyDecoder);
    decoder.* = try .init(domain.scratch, abc, data, domain, index);
    domain.decoder = decoder;
    return decoder;
}
