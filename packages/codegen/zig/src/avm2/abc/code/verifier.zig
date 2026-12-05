// Verifying an ABC's methods (assembly/avm2/abc/code.ts's verifyMethods):
// each one its scripts can run, all at once or a part at a time, with
// BodyDecoder (code.zig), and the scopes functions are created in settled.
const std = @import("std");
const Allocator = std.mem.Allocator;
const domain_ = @import("../../link/domain.zig");
const Domain = domain_.Domain;
const traits_ = @import("../../link/traits.zig");
const Scope = traits_.Scope;
const TypeId = traits_.TypeId;
const memory = @import("../../../memory.zig");
const code = @import("../code.zig");
const bodyDecoder = code.bodyDecoder;
const BodyDecoder = code.BodyDecoder;
const Abc = @import("../abc.zig").Abc;
const Op = @import("../opcodes.zig").Op;
const Reader = @import("../reader.zig").Reader;

/// Verify, with types, every method of ABC `index` that its scripts can
/// run: each script's initializer and methods, then each class's and
/// function's methods once creating them captured their scope chain, as
/// avmplus verifies each before it first runs. The result is each body's
/// VerifyError, 0 if it verified, -1 if nothing could run it, or DEFERRED
/// for one left to the decode that compiles it (Verifier.defers).
pub fn verifyMethods(domain: *Domain, index: u32) Allocator.Error![]i32 {
    var verifier = try Verifier.init(domain, domain.scratch, index);
    _ = try verifier.run(std.math.maxInt(u64));
    return verifier.results;
}

/// verifyMethods with no body left DEFERRED, for the tests' dumps of each
/// body's verification. A replay of its .verify entry defers, so a rebuild
/// of a domain it verified in may log the same entries in another order.
pub fn verifyEveryBody(domain: *Domain, index: u32) Allocator.Error![]i32 {
    var verifier = try Verifier.init(domain, domain.scratch, index);
    verifier.defers = false;
    _ = try verifier.run(std.math.maxInt(u64));
    return verifier.results;
}

/// verifyMethods a part at a time, so that the host gets control back
/// between parts of a large ABC: run until it returns true, with nothing
/// else decoding in between. The parts verify what verifyMethods does, in
/// its order, however they are cut. init counts the ABC as verified and
/// logs .verify at once, as verifyMethods does, so one left before it
/// is done leaves both, and what it resolved, in the domain
/// (compile/modules.zig's abandon).
pub const Verifier = struct {
    domain: *Domain,
    /// Where its results and queue are, which a module written a part at a
    /// time keeps from one call to the next, past the call's arena.
    gpa: Allocator,
    index: u32,
    /// Each body's VerifyError, 0 if it verified, -1 if nothing runs it,
    /// DEFERRED if `defers` left it; complete once run returns true.
    results: []i32 = &.{},
    first: bool,
    entry: u32,
    captures: u32,
    queue: std.ArrayList(u32) = .empty,
    at: usize = 0,
    pass: i32 = 0,
    done: bool = false,
    /// The bytes of code the last run verified, as its budget counts them.
    spent: u64 = 0,
    /// Whether a long body may be verified across runs (splitIn), its
    /// walks paused once the run's budget is spent: for the rebuild's and
    /// catch-up's parts, where one long body would otherwise take far
    /// longer than a part is meant to. The budget then counts the bytes of
    /// instructions walked, each walk through one counted again, rather
    /// than each body's length once: about what its time follows.
    split: bool = false,
    /// The decoder of the long body a run verifies, in an arena of its own
    /// that outlasts the call only while the body is under way.
    decoder_arena: ?memory.Arena = null,
    decoder: ?*BodyDecoder = null,
    /// The body a run left under way, which the next goes on with.
    under_way: ?u32 = null,
    /// Whether a body that can create no function or class is left
    /// unverified, its result DEFERRED (mayCapture): verifying it would
    /// capture no scope chain, so nothing else the verifier does waits on
    /// it, and the module's compile verifies it with the decode that writes
    /// its IR, rather than decoding it twice. What that decode resolves is
    /// logged after the .verify entry, so a rebuild or a replay of the log
    /// must verify as the compile did, leaving the same bodies, for its log
    /// to come out the same: so every verifier the log records defers.
    defers: bool = true,
    /// mayCapture's scratch: a bit for each byte of the body that starts an instruction.
    starts: []u64 = &.{},

    pub fn init(domain: *Domain, gpa: Allocator, index: u32) Allocator.Error!Verifier {
        // Logged before what it resolves, as what it captures is a function's
        // scope before its signature; kept if it is the ABC's first, or finds
        // a scope the first did not.
        var self: Verifier = .{
            .domain = domain,
            .gpa = gpa,
            .index = index,
            .first = domain.abcVerified.get(index) == 0,
            .entry = domain.logKind.len,
            .captures = domain.captures,
        };
        try domain.put(domain.abcVerified.at(index), 1);
        try domain.logged(.verify, index, 0, 0);
        try self.start();
        return self;
    }

    /// Verify until done, or until the bodies verified by this call hold
    /// `budget` bytes of code, counting at least BODY_COST a body: whether done.
    /// A split verifier also stops before a long body that is not a run's
    /// first, however large the budget, so it is run until done.
    pub fn run(self: *Verifier, budget: u64) Allocator.Error!bool {
        if (self.done) {
            return true;
        }

        const domain = self.domain;
        const index = self.index;
        const abc = domain.abcs.get(index);
        const traits = &domain.traits;
        const methods = domain.methodStart.get(index);
        self.spent = 0;
        // The long body's decoder let go of on every way out but with the body under way.
        defer if (self.under_way == null) {
            self.dropDecoder();
        };
        if (self.under_way) |b| {
            const decoder = self.decoder.?;
            const result = try decoder.proceed(budget);
            self.spent += decoder.walked;
            const verified = result orelse return false;
            self.under_way = null;
            self.results[b] = verified.@"error".number();
            try self.queue.appendSlice(self.gpa, decoder.captured.items);
        }

        while (true) {
            while (self.at < self.queue.items.len) {
                if (self.spent >= budget) {
                    return false;
                }

                const m = self.queue.items[self.at];
                const body = abc.methodBody[m - methods];
                const scope = traits.scopeOf(m);
                if (body < 0 or scope == null or self.results[@intCast(body)] != -1) {
                    self.at += 1;
                    continue;
                }

                const b: u32 = @intCast(body);
                if (self.defers and !try self.mayCapture(abc, domain.abcBuffer.get(index), b)) {
                    self.at += 1;
                    self.results[b] = DEFERRED;
                    self.spent += @max(abc.bodyCode[b].len / SCAN_RATIO, 1);
                    continue;
                }

                const long = self.split and abc.bodyCode[b].len >= split_length;
                // A long body starts a run, so that its decoder's scratch is
                // taken before the call's arena holds more than a little.
                if (long and self.spent > 0) {
                    return false;
                }

                self.at += 1;
                var decoder: *BodyDecoder = undefined;
                if (long) {
                    decoder = try self.ownDecoder();
                    try decoder.begin(b, scope);
                    const result = try decoder.proceed(budget - self.spent);
                    const verified = result orelse {
                        self.spent += decoder.walked;
                        self.under_way = b;
                        return false;
                    };
                    self.results[b] = verified.@"error".number();
                } else {
                    // The call's decoder, which the compile goes on to decode with.
                    decoder = try bodyDecoder(domain, index);
                    decoder.writesIr = false;
                    defer decoder.writesIr = true;
                    self.results[b] = (try decoder.decode(b, scope)).@"error".number();
                }

                const cost = if (self.split) decoder.walked else abc.bodyCode[b].len;
                self.spent += @max(cost, BODY_COST);
                try self.queue.appendSlice(self.gpa, decoder.captured.items);
            }

            if (self.pass >= SETTLE_PASSES or !try settleContests(domain, index)) {
                break;
            }

            self.pass += 1;
            try self.start();
        }

        if (!self.first and domain.captures == self.captures) {
            const entry = self.entry;
            if (domain.logKind.len == entry + 1) {
                // The entry this verifier added, maybe in an earlier call,
                // when it runs a part at a time: kept for a rollback, which
                // puts the log's length back but not a row written over.
                domain.keepTruncated(entry);
                domain.logKind.truncate(entry);
                domain.logAt.truncate(entry);
                domain.logAbc.truncate(entry);
                domain.logA.truncate(entry);
                domain.logB.truncate(entry);
            } else {
                try domain.put(domain.logKind.at(entry), .none);
            }
        }

        self.done = true;
        return true;
    }

    /// Split this verifier, a long body's decoder's scratch taken from
    /// `source`: the pages' top, where the call's arena takes its runs, so
    /// that scratch stays out from among the domain's, as the call's does.
    pub fn splitIn(self: *Verifier, source: Allocator) void {
        self.split = true;
        self.decoder_arena = .init(source);
    }

    /// Let go of what a split verifier holds past its `gpa`, which a
    /// verification left before it is done must.
    pub fn deinit(self: *Verifier) void {
        self.under_way = null;
        self.dropDecoder();
    }

    /// A split verifier's decoder for a long body.
    fn ownDecoder(self: *Verifier) Allocator.Error!*BodyDecoder {
        if (self.decoder) |decoder| {
            return decoder;
        }

        const domain = self.domain;
        const gpa = self.decoder_arena.?.allocator();
        const decoder = try gpa.create(BodyDecoder);
        decoder.* = try .init(gpa, domain.abcs.get(self.index), domain.abcBuffer.get(self.index), domain, self.index);
        decoder.writesIr = false;
        self.decoder = decoder;
        return decoder;
    }

    /// Whether verifying body `b` may create a function or a class, and so
    /// capture a scope chain: whether a newfunction or newclass may be among
    /// its reachable instructions. Its code is read in order from its start;
    /// when every branch, case and handler target in it starts an
    /// instruction so read, every instruction the verifier can reach is one
    /// of them (it walks from 0 by those edges and fall-through alone), so
    /// none of them being one tells. Anything else (an opcode with no
    /// length, an instruction past the end, a target inside an instruction)
    /// answers true, for the verifier to walk it as it always has.
    fn mayCapture(self: *Verifier, abc: *const Abc, data: []const u8, b: u32) Allocator.Error!bool {
        const code_start = abc.bodyCode[b].start;
        const length = abc.bodyCode[b].len;
        const words = (length + 63) / 64;
        if (self.starts.len < words) {
            self.starts = try self.gpa.alloc(u64, @max(words, self.starts.len * 2));
        }

        const starts = self.starts[0..words];
        @memset(starts, 0);
        var r: Reader = .init(data, 0, abc.length);
        var pc: u32 = 0;
        while (pc < length) {
            starts[pc / 64] |= @as(u64, 1) << @intCast(pc % 64);
            const op: Op = @fromBackingInt(data[code_start + pc]);
            if (op == .newfunction or op == .newclass) {
                return true;
            }

            pc = next(&r, op, code_start, length, pc) orelse return true;
        }

        // The targets, read again now that every start is known.
        pc = 0;
        while (pc < length) {
            const op: Op = @fromBackingInt(data[code_start + pc]);
            const after = next(&r, op, code_start, length, pc).?;
            switch (op.info().operands) {
                .branch => {
                    r.pos = code_start + pc + 1;
                    if (!startsAt(starts, length, @as(i64, after) + r.s24())) {
                        return true;
                    }
                },
                .switch_table => {
                    r.pos = code_start + pc + 1;
                    if (!startsAt(starts, length, @as(i64, pc) + r.s24())) {
                        return true;
                    }

                    const cases = @as(u64, r.u32_()) + 1;
                    var i: u64 = 0;
                    while (i < cases) : (i += 1) {
                        if (!startsAt(starts, length, @as(i64, pc) + r.s24())) {
                            return true;
                        }
                    }
                },
                else => {},
            }

            pc = after;
        }

        var h = abc.bodyExceptionStart[b];
        while (h < abc.bodyExceptionStart[b + 1]) : (h += 1) {
            if (!startsAt(starts, length, abc.exceptionTarget[h])) {
                return true;
            }
        }

        return false;
    }

    fn dropDecoder(self: *Verifier) void {
        self.decoder = null;
        if (self.decoder_arena) |*arena| {
            arena.reset();
        }
    }

    /// A pass over the ABC from its scripts, as each settling of its contested functions starts again.
    fn start(self: *Verifier) Allocator.Error!void {
        const domain = self.domain;
        const index = self.index;
        const abc = domain.abcs.get(index);
        const results = try self.gpa.alloc(i32, abc.bodyCount());
        @memset(results, -1);
        var queue: std.ArrayList(u32) = .empty;
        const scripts = domain.scriptTraits.get(index);
        for (0..abc.scriptCount()) |s| {
            try domain.methodsOf(self.gpa, scripts[s], &queue);
        }

        self.results = results;
        self.queue = queue;
        self.at = 0;
    }
};

/// The result of a body left for the module's compile to verify as it
/// decodes it (Verifier.defers).
pub const DEFERRED: i32 = -2;

/// A body left DEFERRED weighs its length over this in Verifier.run's
/// budget: mayCapture reads it in a fraction of the time verifying it takes.
const SCAN_RATIO: u32 = 16;

/// Where the instruction at `pc` of the body at `start`, `length` bytes
/// long, ends, as BodyDecoder.decodeAt reads it; null for an opcode with
/// no length or one that runs past the body.
fn next(r: *Reader, op: Op, start: u32, length: u32, pc: u32) ?u32 {
    r.failed = false;
    r.pos = start + pc + 1;
    switch (op.info().operands) {
        .illegal => return null,
        .none => {},
        .u30, .short => _ = r.u32_(),
        .u30u30 => {
            _ = r.u32_();
            _ = r.u32_();
        },
        .branch => _ = r.s24(),
        .byte => _ = r.u8_(),
        .debug => {
            _ = r.u8_();
            _ = r.u32_();
            _ = r.u8_();
            _ = r.u32_();
        },
        .switch_table => {
            _ = r.s24();
            const cases = @as(u64, r.u32_()) + 1;
            if (r.failed or @as(u64, r.pos) + cases * 3 > start + length) {
                return null;
            }

            r.pos += @intCast(cases * 3);
        },
    }

    if (r.failed or r.pos > start + length) {
        return null;
    }

    return @intCast(r.pos - start);
}

/// Whether `target` starts an instruction, or is outside the body, where
/// the verifier rejects any edge to it.
fn startsAt(starts: []const u64, length: u32, target: i64) bool {
    if (target < 0 or target >= length) {
        return true;
    }

    const t: u32 = @intCast(target);
    return starts[t / 64] & (@as(u64, 1) << @intCast(t % 64)) != 0;
}

/// What verifying a byte of a body's code weighs against the budget of a
/// module written a part at a time: about the garbage, in bytes, it once
/// made, measured on large ABCs. Kept, so that the parts fall where they
/// always did.
pub const VERIFY_COST: u64 = 5;

/// What a body counts for in Verifier.run's budget at least.
pub const BODY_COST: u64 = 64;

/// The length of code from which a split verifier verifies a body across
/// runs. A shorter one takes a few milliseconds at most however often its
/// walks go through it, and decoding it in the call's decoder keeps its
/// scratch from outlasting the call: each body under way at a call's end
/// pins scratch that the next calls' arenas are then taken past. The test
/// builds may ask for less (domainSplitLength), to split short bodies too.
pub const SPLIT_Length: u32 = 4096;
pub var split_length: u32 = SPLIT_Length;

/// Verifications of an ABC again as its contested functions' merged scope chains settle, at most.
const SETTLE_PASSES = 8;

/// After verifying ABC `index`: each contested function's scope chain merged
/// from those it was created in (Scope.merged). Where one changed, the ABC's
/// functions' chains are let go of, for verifying it again: true.
fn settleContests(domain: *Domain, index: u32) Allocator.Error!bool {
    const traits = &domain.traits;
    const start = domain.methodStart.get(index);
    const end = start + domain.abcs.get(index).methodCount();
    var changed = false;
    var g = start;
    while (g < end) : (g += 1) {
        const scopes = traits.functionScopes.get(g);
        if (traits.functionContested.get(g) == 0 or scopes == null) {
            continue;
        }

        // Made in the call's arena, and kept in the domain's only where it changed.
        const merged = try Scope.merged(domain.scratch, scopes.?.items);
        const before = traits.functionMerged.get(g);
        if (before == null or !before.?.equals(merged)) {
            const keep = try domain.gpa.create(Scope);
            keep.* = merged.*;
            keep.types = try domain.gpa.dupe(TypeId, merged.types);
            keep.withs = try domain.gpa.dupe(u8, merged.withs);
            try domain.put(traits.functionMerged.at(g), keep);
            changed = true;
        }
    }

    if (!changed) {
        return false;
    }

    g = start;
    while (g < end) : (g += 1) {
        if (traits.methodFunction.get(g) != 0) {
            try domain.put(traits.functionScope.at(g), null);
            try domain.put(traits.functionScopes.at(g), null);
        }
    }

    return true;
}
