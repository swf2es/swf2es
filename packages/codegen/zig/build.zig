// The compiler in Zig (docs/zig-codegen.md), built by build.ts with the
// pinned Zig into zig-out/bin/:
//
//   - codegen.wasm, the compiler, ReleaseSafe: every index, cast and
//     overflow checked, a failed check a panic (src/panic.zig);
//   - testing.wasm, the test build: the same with the tests' exports
//     (src/testing.zig);
//   - testing-poison.wasm, the test build filling every freed run and
//     rolled-back allocation with 0xAA, which must give the same output.
//
// `zig build oracle` writes testing-nofree.wasm, the test build that never
// gives back what domains and the global arena free: one that reuses freed
// memory must give its output, or reads what it freed.
//
// `zig build test` runs every file's inline tests natively, once as each
// build allocates; `zig build names` writes codegen-names.wasm, the
// compiler with the name section, so that a trap's stack names functions.
const std = @import("std");

/// What the compiler exports beside its memory; it imports only env.abort.
const exports = [_][]const u8{
    "input",
    "outputLength",
    "codegenError",
    "compilerVersion",
    "abcVersion",
    "actionsModuleBytes",
    "actionsModuleEntries",
    "actionsModuleUnits",
    "actionsEmitEach",
    "actionsEmitEachBytes",
    "actionsHold",
    "actionsRelease",
    "actionsHeldCount",
    "actionsHeldEmitEachBytes",
    "actionsHeldUnitBytes",
    "actionsUnitBytes",
    "actionsUnitLimits",
    "domainReset",
    "domainAdd",
    "domainChild",
    "domainDrop",
    "domainEvict",
    "domainState",
    "domainRestore",
    "domainRevive",
    "domainReviveNeeds",
    "domainFound",
    "domainLinked",
    "domainWantsCompact",
    "domainUsage",
    "domainParent",
    "domainModule",
    "domainModuleBytes",
    "domainModuleMoreBytes",
    "domainModuleDone",
    "domainModuleEntries",
    "domainSourceMap",
    "domainContext",
    "domainKeyHeaderBytes",
    "domainKeyFork",
    "domainKeyLogBytes",
    "domainRevision",
    "domainLogMark",
    "domainLogSince",
    "domainReplay",
    "lastAddLinked",
    "journalBytes",
    "replayEntry",
    "replayEntryStepped",
    "replayEntryStep",
    "abandonRebuild",
    "loadCheckpointState",
    "domainCompact",
    "domainRebuildStep",
    "domainRebuildBudget",
    "domainSaveBytes",
    "domainSavedAbcBytes",
    "domainLoad",
    "domainLoadAbc",
    "domainLoadRebuild",
    "domainLoadRevive",
};

/// What the test build exports beside them.
const testing_exports = exports ++ [_][]const u8{
    "memoryChunksUsed",
    "memoryReached",
    "memoryTopRuns",
    "memoryReserve",
    "domainMemoryReport",
    "domainPinPolicy",
    "domainRebuildPhases",
    "domainRebuildStepWork",
    "domainOutsideFindings",
    "domainStrictFindings",
    "domainGapProbe",
    "testingPanic",
    "testingOverflow",
    "stackPaint",
    "stackDeepest",
    "domainFind",
    "domainSummary",
    "domainTraits",
    "domainResolve",
    "domainBuiltins",
    "domainSlotTypes",
    "domainTraitsCount",
    "unspecifiedReads",
    "benchParse",
    "benchDecode",
    "codeDump",
    "domainVerifyAll",
    "domainIr",
    "domainCheckIr",
    "domainIrAll",
    "domainIrAllParted",
    "domainEmit",
    "domainEmitEach",
    "domainEmitEachBytes",
    "domainPartBudget",
    "domainSplitLength",
    "domainSplitSynchronous",
    "domainRebuild",
    "avm1Opcodes",
    "avm1Dump",
    "avm1Check",
    "avm1Action",
    "readAll",
    "poolDump",
    "abcDump",
    "opcodeTable",
};

/// The shadow stack, first in memory so that overflowing it traps rather
/// than writes into the static data or the heap.
const stack_size = 1 << 20;

pub fn build(b: *std.Build) void {
    const target = b.resolveTargetQuery(.{
        .cpu_arch = .wasm32,
        .os_tag = .freestanding,
        .cpu_model = .{ .explicit = &std.Target.wasm.cpu.generic },
        // Float-to-int conversions saturate rather than trap, as the generated code assumes.
        .cpu_features_add = std.Target.wasm.featureSet(&.{ .bulk_memory, .nontrapping_fptoint, .sign_ext, .mutable_globals }),
    });

    b.installArtifact(module(b, target, "codegen", "src/root.zig", &exports, false, true, false));
    b.installArtifact(module(b, target, "testing", "src/testing.zig", &testing_exports, false, true, false));
    b.installArtifact(module(b, target, "testing-poison", "src/testing.zig", &testing_exports, true, true, false));

    const nofree = module(b, target, "testing-nofree", "src/testing.zig", &testing_exports, false, true, true);
    b.step("oracle", "Build the test build that never gives back what domains free").dependOn(&b.addInstallArtifact(nofree, .{}).step);

    // The release build with probes reaching what later stages will reach from its exports, for measuring.
    const probe = b.addInstallArtifact(module(b, target, "codegen-probe", "src/probe.zig", &(exports ++ [_][]const u8{"probeVerify"}), false, true, false), .{});
    b.step("probe", "Build the release with probes, to measure its size as the port goes").dependOn(&probe.step);

    const names = b.addInstallArtifact(module(b, target, "codegen-names", "src/root.zig", &exports, false, false, false), .{});
    b.step("names", "Build the compiler with the name section").dependOn(&names.step);

    const test_step = b.step("test", "Run the inline tests natively, as each build allocates");
    for ([_]bool{ false, true }) |poison| {
        const tests = b.addTest(.{
            .name = if (poison) "tests-poison" else "tests",
            .root_module = b.createModule(.{
                .root_source_file = b.path("src/testing.zig"),
                .target = b.graph.host,
                .optimize = .ReleaseSafe,
                .imports = &.{.{ .name = "options", .module = options(b, poison, true, false) }},
            }),
        });
        test_step.dependOn(&b.addRunArtifact(tests).step);
    }
}

/// `checks`: the test builds' and the native tests' assertions that the
/// release build leaves out, such as that a row the domain writes in place
/// is written inside a Change.
fn options(b: *std.Build, poison: bool, checks: bool, free_noop: bool) *std.Build.Module {
    const values = b.addOptions();
    values.addOption(bool, "poison", poison);
    values.addOption(bool, "checks", checks);
    values.addOption(bool, "free_noop", free_noop);
    values.addOption(u32, "stack_size", stack_size);
    return values.createModule();
}

fn module(
    b: *std.Build,
    target: std.Build.ResolvedTarget,
    name: []const u8,
    root: []const u8,
    names: []const []const u8,
    poison: bool,
    strip: bool,
    free_noop: bool,
) *std.Build.Step.Compile {
    const root_module = b.createModule(.{
        .root_source_file = b.path(root),
        .target = target,
        .optimize = .ReleaseSafe,
        .single_threaded = true,
        .strip = strip,
        .imports = &.{.{ .name = "options", .module = options(b, poison, std.mem.eql(u8, root, "src/testing.zig"), free_noop) }},
    });
    root_module.export_symbol_names = names;
    const wasm = b.addExecutable(.{ .name = name, .root_module = root_module });
    wasm.entry = .disabled;
    wasm.stack_size = stack_size;
    return wasm;
}
