/**
 * The compiler's API: Codegen, which createCodegen (index.ts) makes, and
 * what its members take and give.
 */
import type { KeyContext } from "./keys.js";

/**
 * A SWF's AVM1 action blocks, as format's readActions lists them: the SWF's
 * version and each block's range in its decompressed bytes.
 */
export interface ActionBlocks {
  readonly version: number;
  readonly blocks: readonly { readonly offset: number; readonly length: number }[];
}

/** What a SWF's action blocks compile to: one module, and each block's entry in it. */
export interface CompiledActions {
  module: string;
  /** By block index: the block's entry in the module, as it compiles alone. */
  entries: string[];
  /** By key, each unit in the module's units, as it compiles alone. */
  units: Map<string, ModuleUnit>;
}

/**
 * Where control goes on in a unit, as V.far is called: an offset in the
 * SWF's decompressed bytes, where the region it goes on in ends, where its
 * actions' bytes end, and whether it runs as a SWF 5's function. The
 * module's units are keyed by these, joined with commas.
 */
export interface ActionUnit {
  readonly at: number;
  readonly end: number;
  readonly bound: number;
  readonly five: boolean;
}

/**
 * A unit's code, and what it depends on: it runs as well for any region
 * that ends at or past `high` whose actions' bytes end at or past `reach`,
 * -1 for only the one it was compiled for.
 */
export interface CompiledUnit {
  code: string;
  high: number;
  reach: number;
}

/** A unit of a module's units, and what it was compiled for. */
export interface ModuleUnit extends CompiledUnit {
  unit: ActionUnit;
}

/**
 * A definition an application domain has found by name, or as a type,
 * which is not the first one from the root down, as the runtime reports it:
 * what the domain's later ABCs compile against (see Codegen.found).
 */
export interface FoundDefinition {
  /** The application domain that found it. */
  domain: number;
  /** The name's namespace: its kind (0 public, 1 package-internal, ...) and URI. */
  nsKind: number;
  uri: string;
  name: string;
  /** The ABC that defines it, by its position among those added. */
  abc: number;
  /** Found as a type (avmplus' cached traits), else by name (cached scripts). */
  asType: boolean;
}

export interface AbcVersion {
  major: number;
  minor: number;
}

/** What an ABC compiles to: its module, the module's source map, and each compiled method body's entry in it. */
export interface Compiled {
  module: string;
  /** JSON: the module's lines mapped to the AS3 lines debugline names. */
  sourceMap: string;
  /** By method body index: the body's entry in the module's F. */
  entries: Map<number, string>;
}

/**
 * What ABC `index`'s module depends on in the domain beyond the ABCs'
 * bytes (see Codegen.context).
 */
export interface ModuleContext {
  /** The ABCs its application domain sees, by their positions among those added, in load order. */
  abcs: number[];
  /** Its own place in `abcs`. */
  own: number;
  /**
   * The domain's log about those ABCs, in order: the lazy answers fixed so
   * far and the findings recorded, each with how many of `abcs` there were.
   */
  log: string;
}

/** A module compiled, and what compiling it fixed in the domain, to replay in its place (Codegen.replay); null where it cannot be. */
export interface LoggedModule {
  module: string;
  log: string | null;
}

/**
 * How long compactStep may go on: as an IdleDeadline, the milliseconds left. One that goes below
 * 0 as the time passes its end, rather than stop at 0 as an IdleDeadline does, lets compactStep
 * go past it where it would (see compactStep), as it can tell how far; one that stops at 0 ends
 * each slice at it, after one part at least.
 */
export interface CompactDeadline {
  timeRemaining(): number;
}

/** What compactStep did (see Codegen.compactStep). */
export type CompactProgress = "none" | "moving" | "done";

/** Why a move compactStep started was given up, the domain left as it was. */
export type MoveAbort =
  /** The spare instance panicked, trapped or ran out of memory. */
  | "spare"
  /** The spare refused: the domain too large to move, or a part that did not load, rebuild or replay. */
  | "refused"
  /** A call meanwhile could not be journaled, so the spare could not catch up. */
  | "unjournaled"
  /**
   * The domain was reset, recovered from a panic, or rebuilt in place
   * meanwhile; or a revival took the place of a move that only compacted
   * (see reviveDomain).
   */
  | "superseded";

/**
 * compactStep's moves: started, completed, and given up by why; the
 * domains revived by those completed (see reviveDomain); and of the last
 * one completed, the calls replayed into its spare after its rebuild, and
 * the bytes of its snapshot, which recovery keeps as its checkpoint.
 */
export interface MoveCounts {
  started: number;
  completed: number;
  aborted: Record<MoveAbort, number>;
  revived: number;
  lastCaughtUp: number;
  lastSavedBytes: number;
}

/**
 * The compiler. ABCs are added to a domain in the order the SWF loads them
 * (the builtins first), and the last one added compiles to its module,
 * byte for byte the same however the compiler got there.
 */
export interface Codegen {
  /**
   * The identity of this codegen.wasm, a hash of its bytes that its build
   * stamps it with; null for one built without it.
   */
  readonly identity: string | null;
  /** The version at the start of an ABC block, or null if it is too short. */
  abcVersion(abc: Uint8Array): AbcVersion | null;
  /**
   * Start a domain whose user ABCs have API version `apiVersion`: Flash
   * Player's, API_VERSION, by default, or AIR's, AIR_API_VERSION; one
   * that is neither series' (checkApiVersion) is a RangeError.
   */
  reset(apiVersion?: number): void;
  /** The API version of the last reset. */
  readonly apiVersion: number;
  /**
   * Add an ABC, loaded into application domain `appDomain` (0, the root, by
   * default), linking it against what that domain sees of those before it;
   * 0, or the VerifyError it was rejected with (then it is not added).
   * Throws for an application domain never made, or dropped.
   */
  add(abc: Uint8Array, builtin?: boolean, appDomain?: number): number;
  /** A new application domain, a child of `parent`: its number. Throws for a `parent` never made, or dropped. */
  childDomain(parent: number): number;
  /**
   * Drop application domain `appDomain` and its descendants once nothing
   * can run their code: no other sees their ABCs, which compile no more,
   * and compact reuses the memory they took. The indices of the ABCs added
   * after them do not change, and neither does what those compile to.
   * Nothing, if `epoch` is given and the domain was reset since.
   */
  dropDomain(appDomain: number, epoch?: number): void;
  /**
   * How many times `reset` has started a domain: a host that keeps the
   * number a domain had passes it to dropDomain, which then drops nothing
   * if the domain was reset since, as when another player took the Codegen
   * over and its numbers are another domain's.
   */
  readonly epoch: number;
  /**
   * Rebuild the domain without the ABCs of dropped and evicted domains, if
   * memory would otherwise grow and they hold enough to keep it from
   * growing, or memory is far above what the live ones need: whether it
   * did. Done in a new instance of the compiler, made ahead, which takes
   * the old one's place, so that its memory goes with it, where that takes
   * less memory or a rebuild in place would not fit; else in place, only
   * where the new tables fit beside the old. A rebuild links every live
   * ABC again and verifies them again, seconds for a large application, so
   * a host calls this when it has time, as when idle; nothing else does.
   */
  compact(): boolean;
  /**
   * compact a part at a time, for a host that goes on compiling meanwhile:
   * a move into the spare instance is snapshotted, loaded and rebuilt there
   * while `deadline.timeRemaining()` is above 0, the calls made meanwhile
   * replayed into it, and it takes this instance's place once it has
   * caught up. A slice makes one part at least, of some 5 ms at most; a
   * deadline that goes below 0 past its end lets it go on starting parts
   * until 9 ms from its start while the spare rebuilds, and until 25 ms,
   * later 50, while it catches up with a host that keeps outrunning it. "moving" while some is left, to be called
   * again; "done" once a rebuild finished in this call; "none" if none was
   * due, or the move was given up, the domain left as it was. Only a small
   * domain is rebuilt in place, in one call; a larger one moves.
   */
  compactStep(deadline: CompactDeadline): CompactProgress;
  /**
   * What the ABCs hold of codegen's memory, roughly, in bytes: the live
   * ones', and the dropped and evicted domains' that compact would free;
   * the size of codegen's memory, which grows and never shrinks but when
   * compact moves the domain to a new instance; how many such moves
   * failed, each leaving the domain as it was, rebuilt in place if at all;
   * compactStep's moves; and what the recovery from a panic holds outside
   * codegen's memory: its checkpoint and the inputs journaled since, in
   * bytes.
   */
  usage(): {
    live: number;
    dead: number;
    memory: number;
    failedMoves: number;
    moves: MoveCounts;
    recovery: number;
  };
  /** The size of codegen's memory in bytes, as usage gives it: cheap, for a host that shows it often. */
  memoryBytes(): number;
  /**
   * Evict application domain `appDomain` and its descendants while the host
   * has no use for them, as once their ABCs are compiled: as dropped, but
   * reviveDomain makes one live again. compact reuses what they took
   * meanwhile, all but their findings, what was first resolved of them,
   * and their ABCs' places.
   */
  evictDomain(appDomain: number): void;
  /** Whether application domain `appDomain` is live: made, and neither evicted nor dropped. */
  isLive(appDomain: number): boolean;
  /**
   * Make evicted application domain `appDomain` live again, with its evicted
   * ancestors, the first of them a child of a live domain: given all their
   * ABCs again by their indices, as they were added, their ABCs link as
   * they did, by one rebuild at most, and what they found holds. Throws if
   * they cannot be. True once live.
   *
   * A rebuild of a large domain takes seconds, so `stepped`, a revival that
   * needs one is made by a move into the spare instance instead, a part at
   * a time as compactStep moves a domain to compact it, the domain staying
   * evicted here until the spare takes this instance's place: then false,
   * and compactStep carries the move on ("moving" until it is done), while
   * the host goes on compiling elsewhere; isLive tells when it is live, and
   * calling this again meanwhile returns false. The host asks again with
   * the chain's ABCs as they are then: a chain an eviction lengthened needs
   * the new ancestor's, and those of a domain revived meanwhile are not
   * taken. A revival that needs no rebuild, or only a small one, is done at
   * once, and so is one whose move was given up as failed, in place as
   * without `stepped`; without it, a revival under way finishes its move.
   */
  reviveDomain(appDomain: number, abcs: Map<number, Uint8Array>, stepped?: boolean): boolean;
  /** Record a definition an application domain has found; it holds for the ABCs added after. */
  found(definition: FoundDefinition): void;
  /**
   * ABC `index` compiled whole, the last added by default, against every ABC
   * added so far, later ones included, so a SWF's DoABCs may all be added
   * before any compiles; `hashes` are the ABCs' hashes in load order, as
   * the cache key names them.
   */
  compile(hashes?: string[], index?: number): Compiled;
  /**
   * ABC `index`'s module alone, as `compile` writes it, for a host that
   * loads it and needs neither its source map nor its entries: writing
   * those too would add a large ABC's worth to codegen's memory, which
   * never shrinks.
   */
  compileModule(hashes?: string[], index?: number): string;
  /**
   * What ABC `index`'s module depends on beyond the ABCs' bytes, for a
   * cache key: besides the ABCs its domain sees, what the domain has
   * fixed of what resolves lazily, which a later ABC in an ancestor would
   * change were it first asked now. Its log only of the entries made with
   * more than `after` ABCs added, and `upTo` at most unless negative. Null
   * for an ABC never added.
   */
  context(index?: number, after?: number, upTo?: number): ModuleContext | null;
  /**
   * ABC `index`'s context as a module key names it, the log's entries
   * made with `after` ABCs added or fewer left out: the log by the chained
   * digests of its blocks of entries, those made before the last ABC was
   * added, and the text of the entries after them. Each application
   * domain keeps its last digest, so a key reads and digests only the
   * entries made since the last, or since its parent's. The same domain
   * gives the same however its keys were taken. Null for an ABC never
   * added, or of a domain not live.
   */
  keyContext(index?: number, after?: number): KeyContext | null;
  /**
   * A string that changes whenever a context might: a host that took one
   * and finds this the same since need not take it again.
   */
  revision(): string;
  /** compileModule, with what the compile fixed in the domain (see replay). */
  compileModuleLogged(hashes?: string[], index?: number): LoggedModule;
  /**
   * Fix in the domain what compiling ABC `index` did, from the log
   * compileModuleLogged gave with its module, in place of compiling it:
   * the domain is then as the compile would have left it, if its context
   * is the one that compile had. False if the log is malformed or an
   * entry fails, after doing those before it.
   */
  replay(log: string, index?: number): boolean;
  /**
   * A SWF's AVM1 action blocks compiled to one module, `bytes` the SWF's
   * decompressed bytes, which the blocks' ranges are of (format's
   * `Swf.bytes`), with each block's entry in it. Needs no domain: AVM1 code
   * links to nothing.
   */
  compileActions(bytes: Uint8Array, actions: ActionBlocks): CompiledActions;
  /** compileActions' module alone. */
  compileActionsModule(bytes: Uint8Array, actions: ActionBlocks): string;
  /**
   * Blocks of a SWF compiled alone, by index, as a JIT may compile each
   * when it first runs: each byte for byte its entry in the SWF's module.
   * An index with no block is left out.
   */
  compileActionBlocks(
    bytes: Uint8Array,
    actions: ActionBlocks,
    blocks: number[],
  ): Map<number, string>;
  /**
   * A unit of a SWF compiled alone, as V.far asks for it when control first
   * goes on there: byte for byte its entry in the module's units.
   */
  compileActionUnit(bytes: Uint8Array, actions: ActionBlocks, unit: ActionUnit): CompiledUnit;
  /**
   * Let go of the copy of a SWF compileActionBlocks and compileActionUnit
   * keep, as the host lets the SWF go; it is let go too once `bytes` are
   * collected, and when blocks or units of other SWFs are asked for since.
   */
  releaseActions(bytes: Uint8Array): void;
  /** How many SWFs compileActionBlocks and compileActionUnit keep a copy of, and how many times they have copied one in. */
  heldActions(): { held: number; copies: number };
}
