/**
 * Compiles ABC and AVM1 bytecode to ES modules.
 *
 * The compiler itself is Zig (zig/), built to codegen.wasm, whose exports
 * zig.ts binds. This wrapper instantiates it and gives its exports their
 * types. The same wasm runs as the browser JIT
 * (a module per ABC as its SWF loads) and as the ahead-of-time compiler,
 * so both produce identical output. See docs/architecture/overview.md, whose
 * "The wrapper's parts" says what the other files here hold.
 */
import { AIR_API_VERSION, API_VERSION, checkApiVersion } from "@swf2es/format";
import type { ActionBlocks, Codegen, ModuleUnit } from "./api.js";
import { Compaction } from "./compaction.js";
import { HeldSwfs, ranges } from "./held-swfs.js";
import { type Bound, Instances } from "./instances.js";
import { Journal } from "./journal.js";
import { KeyChains } from "./keys.js";
import { Rebuilds } from "./rebuilds.js";
import { recovering } from "./recovery.js";
import { Revivals } from "./revivals.js";
import { checkExports, DROPPED, EVICTED, instantiate, LIVE } from "./zig.js";

export type {
  AbcVersion,
  ActionBlocks,
  ActionUnit,
  Codegen,
  CompactDeadline,
  CompactProgress,
  Compiled,
  CompiledActions,
  CompiledUnit,
  FoundDefinition,
  LoggedModule,
  ModuleContext,
  ModuleUnit,
  MoveAbort,
  MoveCounts,
} from "./api.js";
export { KeyChains, type KeyContext, type KeyLog } from "./keys.js";
export {
  type AddedAbcs,
  actionsKey,
  type LibraryDigest,
  libraryLog,
  moduleKey,
} from "./module-key.js";
export { hex, sha256Here } from "./sha256.js";

/** Bumped whenever generated code or the runtime ABI it calls changes. */
export const COMPILER_VERSION = "0.0.0";

// The API versions the player and the swf2es command reset the compiler
// with, which module cache keys name: Flash Player's, and AIR's, whose
// series has the names Flash Player's leaves out. format's, which the
// runtime takes too.
export { AIR_API_VERSION, API_VERSION };

/**
 * Instantiate the compiler from a compiled codegen.wasm module. Loading the
 * bytes is left to the caller (fetch in browsers, fs in node), which keeps
 * this package free of I/O. The file ships as `@swf2es/codegen/codegen.wasm`.
 */
export async function createCodegen(module: WebAssembly.Module): Promise<Codegen> {
  checkExports(module);
  const instances = new Instances(module, await instantiate(module), () => {
    // The held SWFs' copies, and the key chains' digests, were the other instance's.
    held.forget();
    chains.clear();
  });
  const version = instances.wasm.compilerVersion();
  if (version !== COMPILER_VERSION) {
    throw new Error(
      `codegen.wasm is version ${version} but the wrapper expects ${COMPILER_VERSION}`,
    );
  }

  // Each part owns its state, and none another's: the instance in use and
  // the spare; the SWFs held; the calls that made the domain; the move under
  // way and the revivals left to one; whether the domain is lost (recovering).
  const held = new HeldSwfs(instances);
  const journal = new Journal();
  const rebuilds = new Rebuilds(instances, journal);
  const revivals = new Revivals(instances, journal, rebuilds);
  const compaction = new Compaction(instances, journal, rebuilds, revivals);
  // Compiling before the domain has an ABC is a mistake worth a message, not a trap.
  const needAbc = (what: string) => {
    if (journal.added === 0) {
      throw new Error(`${what}: no ABC has been added to the domain`);
    }
  };
  // An ABC by its position among those added, -1 for the last.
  const indexOf = (index: number) => {
    if (index >= 0 && (!Number.isInteger(index) || index >= journal.added)) {
      throw new Error(`ABC ${index}: only ${journal.added} have been added to the domain`);
    }

    return index < 0 ? -1 : index;
  };
  // ABC `index`'s module, its source map and entries kept for `keep`. A
  // module is never empty: the ABC was of a dropped application domain.
  const moduleOf = (hashes: string[], index: number, keep: boolean) => {
    // Only the hashes the module names: joining every ABC's for each
    // compile took megabytes of codegen's memory a few thousand loads on.
    const { wasm } = instances;
    const at = indexOf(index);
    const own = at < 0 ? journal.added - 1 : at;
    const linked = wasm.domainLinked(at);
    const named = [hashes[own] ?? ""];
    for (const i of linked ? linked.split(",") : []) {
      named.push(hashes[Number(i)] ?? "");
    }

    // Its bytes decoded here: lifted as a string, a module of megabytes took
    // longer than compiling it. The emitter writes only ASCII, which decodes
    // alike either way, and to a string the engine keeps a byte a character.
    // A large ABC's module comes a part at a time, each part's arena given
    // back as the next is written (see domainModuleBytes).
    const parts = [handed(wasm, wasm.domainModuleBytes(named.join("\n"), at, keep, true))];
    while (!wasm.domainModuleDone()) {
      parts.push(handed(wasm, wasm.domainModuleMoreBytes()));
    }

    const module = parts.length === 1 ? parts[0] : parts.join("");
    if (module === "") {
      throw new Error(`ABC ${index}: its application domain was dropped`);
    }

    return module;
  };
  const compiled = (hashes: string[], index: number, keep: boolean) =>
    journal.recordChanges(instances.wasm, () => moduleOf(hashes, index, keep));
  const actionsModule = (bytes: Uint8Array, actions: ActionBlocks, keep: boolean) => {
    const { wasm } = instances;
    const [offsets, lengths] = ranges(actions);
    return handed(wasm, wasm.actionsModuleBytes(bytes, offsets, lengths, actions.version, keep));
  };
  let epoch = 0;
  // Read where they are in codegen's memory, digested before the next call in.
  const chains = new KeyChains({
    header(index) {
      const { wasm } = instances;
      const address = wasm.domainKeyHeaderBytes(index);
      return address === 0 ? "" : handed(wasm, address);
    },
    parent: (appDomain) => instances.wasm.domainParent(appDomain),
    fork: (appDomain) => instances.wasm.domainKeyFork(appDomain),
    log(appDomain, after, from, to, block, filled) {
      const { wasm } = instances;
      const address = wasm.domainKeyLogBytes(appDomain, after, from, to, block, filled);
      return address === 0 ? null : wasm.view(address, wasm.outputLength());
    },
  });
  const api: Codegen = {
    identity: identityOf(module),
    abcVersion(abc) {
      const packed = instances.wasm.abcVersion(abc);
      return packed < 0 ? null : { major: packed >>> 16, minor: packed & 0xffff };
    },
    get epoch() {
      return epoch;
    },
    reset(version = API_VERSION) {
      checkApiVersion(version);
      rebuilds.reset();
      instances.wasm.domainReset(version);
      epoch++;
      chains.clear();
      journal.reset(version);
    },
    get apiVersion() {
      return journal.apiVersion;
    },
    add(abc, builtin = false, appDomain = 0) {
      const { wasm } = instances;
      const bytes = new Uint8Array(abc);
      const error = wasm.domainAdd(bytes, builtin, appDomain);
      if (error < 0) {
        throw new Error(`application domain ${appDomain}: never made, or dropped`);
      }

      if (error === 0 || wasm.lastAddLinked()) {
        journal.recordAdd(bytes, builtin, appDomain, error);
      }

      return error;
    },
    childDomain(parent) {
      const domain = instances.wasm.domainChild(parent);
      if (domain < 0) {
        throw new Error(`application domain ${parent}: never made, or dropped`);
      }

      journal.recordChild(domain, parent);
      return domain;
    },
    dropDomain(appDomain, of = epoch) {
      if (of === epoch) {
        const { wasm } = instances;
        rebuilds.countLetting();
        wasm.domainDrop(appDomain);
        journal.recordDrop(appDomain);
        chains.forget((d) => wasm.domainState(d) === DROPPED);
      }
    },
    evictDomain(appDomain) {
      rebuilds.countLetting();
      instances.wasm.domainEvict(appDomain);
      journal.record({ kind: "evict", appDomain });
    },
    usage() {
      const [live, dead, memory] = instances.wasm.domainUsage().split(" ").map(Number);
      return { live, dead, memory, ...rebuilds.usage(), recovery: journal.bytes() };
    },
    memoryBytes() {
      return instances.wasm.memory.buffer.byteLength;
    },
    compact() {
      return compaction.compact();
    },
    compactStep(deadline) {
      return compaction.step(deadline);
    },
    isLive(appDomain) {
      return instances.wasm.domainState(appDomain) === LIVE;
    },
    reviveDomain(appDomain, abcs, stepped = false) {
      return revivals.revive(appDomain, abcs, stepped);
    },
    found({ domain, nsKind, uri, name, abc, asType }) {
      instances.wasm.domainFound(domain, nsKind, uri, name, abc, asType);
      // A finding of an ABC outside the finder's chain, which the player
      // never reports, is not journaled: its replay can part from the
      // compile (the compiler takes it unchecked).
      if (journal.inChain(journal.domainOf(abc) ?? -1, domain)) {
        journal.record(
          { kind: "found", definition: { domain, nsKind, uri, name, abc, asType } },
          domain,
        );
      } else if (rebuilds.move !== null) {
        // The spare could part from this instance by it; one of a domain
        // dropped or never made the compiler ignored.
        const state = instances.wasm.domainState(domain);
        if (state === LIVE || state === EVICTED) {
          rebuilds.abort("unjournaled");
        }
      }
    },
    compile(hashes = [], index = -1) {
      needAbc("compile");
      // Each part a call of its own, whose arena the next gives back: the
      // module's garbage is gone before its entries are written.
      const module = compiled(hashes, index, true);
      const sourceMap = instances.wasm.domainSourceMap();
      const entries = parseEntries(instances.wasm.domainModuleEntries());
      return { module, sourceMap, entries };
    },
    compileModule(hashes = [], index = -1) {
      needAbc("compileModule");
      return compiled(hashes, index, false);
    },
    context(index = -1, after = 0, upTo = -1) {
      if (journal.added === 0) {
        return null;
      }

      const text = instances.wasm.domainContext(indexOf(index), after, upTo);
      if (text === "") {
        return null;
      }

      const first = text.indexOf("\n");
      const second = text.indexOf("\n", first + 1);
      const abcs = text.slice(0, first);
      return {
        abcs: abcs ? abcs.split(",").map(Number) : [],
        own: Number(text.slice(first + 1, second < 0 ? text.length : second)),
        log: second < 0 ? "" : text.slice(second + 1),
      };
    },
    keyContext(index = -1, after = 0) {
      if (journal.added === 0) {
        return null;
      }

      return chains.context(indexOf(index), after);
    },
    revision() {
      // Pruning dropped domains can reuse a native log position: a reset and
      // an instance replaced invalidate outstanding cache reads even when a
      // replay produces the same native revision.
      return `${epoch + instances.replaced} ${instances.wasm.domainRevision()}`;
    },
    compileModuleLogged(hashes = [], index = -1) {
      needAbc("compileModuleLogged");
      const { wasm } = instances;
      const mark = wasm.domainLogMark();
      const module = compiled(hashes, index, false);
      const log = wasm.domainLogSince(mark, indexOf(index));
      return { module, log: log === "!" ? null : log };
    },
    replay(log, index = -1) {
      needAbc("replay");
      const { wasm } = instances;
      return journal.recordChanges(wasm, () => wasm.domainReplay(log, indexOf(index)));
    },
    compileActions(bytes, actions) {
      const module = actionsModule(bytes, actions, true);
      const entries = parseEntries(instances.wasm.actionsModuleEntries());
      const units = new Map<string, ModuleUnit>();
      for (const item of instances.wasm.actionsModuleUnits().split("\u0002")) {
        const [key, numbers, limits, code] = item.split("\u0001");
        if (code !== undefined) {
          const [at, end, bound, five] = numbers.split(",").map(Number);
          const [high, reach] = limits.split(",").map(Number);
          units.set(key, { code, high, reach, unit: { at, end, bound, five: five !== 0 } });
        }
      }

      return { module, entries: actions.blocks.map((_, k) => entries.get(k) ?? ""), units };
    },
    compileActionsModule(bytes, actions) {
      return actionsModule(bytes, actions, false);
    },
    compileActionBlocks(bytes, actions, blocks) {
      const indices = blocks.filter((b) => Number.isInteger(b) && b >= 0);
      if (indices.length === 0) {
        return new Map();
      }

      // The SWF held, as for units: a block needs it whole, and copying it
      // in for each block cost a copy of the SWF in codegen's memory
      // beside the one held for units, and the time to copy it.
      const handle = held.hold(bytes, actions);
      const { wasm } = instances;
      // A block's analysis can go before the next block runs.
      return parseEntries(
        handed(wasm, wasm.actionsHeldEmitEachBytes(handle, actions.version, indices.join(","))),
      );
    },
    compileActionUnit(bytes, actions, { at, end, bound, five }) {
      const handle = held.hold(bytes, actions);
      const { wasm } = instances;
      const code = handed(
        wasm,
        wasm.actionsHeldUnitBytes(handle, actions.version, at, end, bound, five),
      );
      const [high, reach] = wasm.actionsUnitLimits();
      return { code, high, reach };
    },
    releaseActions(bytes) {
      held.letGo(bytes);
    },
    heldActions() {
      return { held: instances.wasm.actionsHeldCount(), copies: held.copies };
    },
  };
  return recovering(api, instances, journal, rebuilds);
}

/** The hash of codegen.wasm's bytes that its build stamped `module` with, or null. */
function identityOf(module: WebAssembly.Module): string | null {
  const stamps = WebAssembly.Module.customSections(module, "swf2es.build");
  return stamps.length ? String.fromCharCode(...new Uint8Array(stamps[0])) : null;
}

/**
 * UTF-8 the last call handed out at `address` in codegen's memory, not
 * copied (see handOut in zig/src/root.zig), decoded before anything else
 * calls in: the next call may grow memory, and gives the last one's arena
 * back.
 */
function handed(wasm: Bound, address: number): string {
  const length = wasm.outputLength();
  return length === 0 ? "" : utf8.decode(wasm.view(address, length));
}

/** Entries as the wasm writes them: for each, the body's index, U+0001, its entry, U+0002. */
function parseEntries(text: string): Map<number, string> {
  const entries = new Map<number, string>();
  for (const item of text.split("\u0002")) {
    const at = item.indexOf("\u0001");
    if (at > 0) {
      entries.set(Number(item.slice(0, at)), item.slice(at + 1));
    }
  }

  return entries;
}

// TextDecoder is the web's and node's alike, though not ECMAScript's,
// whose library alone the compiler's wrapper is typed against.
declare const TextDecoder: new () => { decode(bytes: Uint8Array): string };

const utf8 = new TextDecoder();
