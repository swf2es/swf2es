/**
 * The calls that changed the domain, journaled since the checkpoint of its
 * last rebuild or, where none has been, its reset: replayed into another
 * instance they make the same domain by determinism, for the recovery from
 * a panic (recovery.ts) and for a move's spare to catch up (move.ts).
 *
 * When the compiler panics, its instance is dead (CodegenPanic). Recovery
 * reads nothing of it, but replays the journal into a fresh instance, which
 * takes the dead one's place; the call that panicked is left out. If the
 * replay panics too, or a compile's log cannot be replayed, there is no
 * second attempt: the domain is lost.
 */
import { API_VERSION } from "@swf2es/format";
import type { FoundDefinition } from "./api.js";
import { type Checkpoint, finishRebuild, loadCheckpoint } from "./checkpoint.js";
import type { Bound } from "./instances.js";
import { CodegenPanic } from "./zig.js";

/** A call that changed the domain, as it is replayed. */
export type Entry =
  | {
      kind: "add";
      abc: Uint8Array;
      builtin: boolean;
      appDomain: number;
      /** Its index, or -1 where it was rejected. */
      index: number;
      error: number;
    }
  | { kind: "child"; parent: number }
  | { kind: "drop" | "evict" | "revive"; appDomain: number }
  | { kind: "restore"; index: number; bytes: Uint8Array }
  | { kind: "found"; definition: FoundDefinition }
  /** A compile's log entries of ABCs of one domain, four words each: kind, ABC, a, b. */
  | { kind: "log"; words: Uint32Array };

/** An application domain but the root, and the journal's entries that go as it is dropped. */
interface JournalDomain {
  id: number;
  parent?: JournalDomain;
  children?: Set<JournalDomain>;
  entries?: Entry[];
}

/** An ABC with nothing in it, which a dropped domain's ABCs give way to in the journal of calls. */
const EMPTY_ABC = Uint8Array.of(16, 0, 46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);

/**
 * The journal, and what it tells of the domain without asking the compiler:
 * its API version, its application domains, which are whose children, and
 * which of them each ABC is of.
 */
export class Journal {
  private version = API_VERSION;
  private checkpoint: Checkpoint | null = null;
  private readonly entries = new Set<Entry>();
  private readonly domains = new Map<number, JournalDomain>();
  private readonly restores = new Map<number, Entry>();
  private readonly abcDomains: number[] = [];
  private follower: Entry[] | null = null;
  private whole = true;

  /** The API version of the last reset. */
  get apiVersion(): number {
    return this.version;
  }

  /** How many ABCs have been added to the domain, dropped domains' included. */
  get added(): number {
    return this.abcDomains.length;
  }

  /**
   * Whether replaying it makes the domain as it is: not once a call's
   * changes could not be journaled, until the next checkpoint or reset.
   */
  get replayable(): boolean {
    return this.whole;
  }

  /** The application domain ABC `index` was added to. */
  domainOf(index: number): number | undefined {
    return this.abcDomains[index];
  }

  /** The application domains made and not dropped since, but the root. */
  appDomains(): number[] {
    return [...this.domains.keys()];
  }

  /** Whether application domain `d` is `own` or one of its ancestors. */
  inChain(d: number, own: number): boolean {
    for (let at = this.domains.get(own | 0); at; at = at.parent) {
      if (at.id === d) {
        return true;
      }
    }

    return d === 0 && own >= 0;
  }

  /** The domain was reset, to API version `version`. */
  reset(version: number): void {
    this.domains.clear();
    this.version = version;
    this.entries.clear();
    this.restores.clear();
    this.abcDomains.length = 0;
    this.whole = true;
    this.checkpoint = null;
  }

  /**
   * Start again from `saved`, a rebuild's checkpoint: without the entries
   * before it, all but `kept`, those since.
   */
  startFrom(saved: Checkpoint, kept: Entry[] = []): void {
    this.entries.clear();
    this.restores.clear();
    for (const entry of kept) {
      this.entries.add(entry);
      if (entry.kind === "restore" && !this.restores.has(entry.index)) {
        this.restores.set(entry.index, entry);
      }
    }

    for (const domain of this.domains.values()) {
      const own = domain.entries?.filter((entry) => this.entries.has(entry));
      domain.entries = own?.length ? own : undefined;
    }

    this.checkpoint = saved;
    this.whole = true;
  }

  /** The domain could not be made again from it, and there is no second attempt: it is lost until the next reset. */
  lose(): void {
    this.whole = false;
  }

  /** Give each entry journaled from now on to `follower` too, a move's, to catch up from; null for none. */
  follow(follower: Entry[] | null): void {
    this.follower = follower;
  }

  /** Whether `entry` is still in the journal: not once a domain it is of was dropped. */
  has(entry: Entry): boolean {
    return this.entries.has(entry);
  }

  /** Journal `entry`, of application domain `owner`, whose drop lets it go. */
  record(entry: Entry, owner = 0): void {
    const id = owner | 0;
    if (id !== 0) {
      const domain = this.domains.get(id);
      if (!domain) {
        // The native call ignored a domain that was dropped or never created.
        return;
      }

      domain.entries ??= [];
      domain.entries.push(entry);
    }

    this.entries.add(entry);
    this.follower?.push(entry);
  }

  /** An ABC added to `appDomain`, or one rejected with `error` that reached the linker, as names it interned stay. */
  recordAdd(abc: Uint8Array, builtin: boolean, appDomain: number, error: number): void {
    const index = error === 0 ? this.abcDomains.push(appDomain) - 1 : -1;
    this.record({ kind: "add", abc, builtin, appDomain, index, error }, appDomain);
  }

  /** `domain`, made a child of `parent`. */
  recordChild(domain: number, parent: number): void {
    const owner = this.domains.get(parent | 0);
    const child = { id: domain, parent: owner };
    if (owner) {
      owner.children ??= new Set();
      owner.children.add(child);
    }

    this.domains.set(domain, child);
    this.record({ kind: "child", parent });
  }

  /** `appDomain` dropped, and with it the entries of its subtree. */
  recordDrop(appDomain: number): void {
    this.record({ kind: "drop", appDomain });
    this.forgetDropped(appDomain);
  }

  /** ABC `index`, given back to the compiler as `bytes`. */
  recordRestore(index: number, bytes: Uint8Array): void {
    // One restore an ABC, the first: a revival retried gives its
    // bytes again, which the compiler, holding them, does not take.
    if (!this.restores.has(index)) {
      const entry: Entry = { kind: "restore", index, bytes };
      this.restores.set(index, entry);
      this.record(entry, this.abcDomains[index]);
    }
  }

  /** `call`, which has `wasm` compile or replay a log, and what it logged journaled. */
  recordChanges<T>(wasm: Bound, call: () => T): T {
    if (!this.whole) {
      return call();
    }

    const mark = wasm.domainLogMark();
    let result: T;
    try {
      result = call();
    } catch (error) {
      // A stepped verifier can have logged its start without finishing. Replaying
      // that entry would resolve more of the domain than the interrupted compile did.
      if (!(error instanceof CodegenPanic)) {
        try {
          this.whole = wasm.domainLogMark() === mark;
        } catch {
          this.whole = false;
        }
      }

      throw error;
    }

    // A missing suffix makes recovery unsafe until the next successful
    // checkpoint. A panic reading it leaves the journal as it was before the
    // compile, which recovery then gives back, the compile's changes with
    // the dead instance: only another failure suspends recovery.
    try {
      this.whole = this.recordLog(wasm, mark);
    } catch (error) {
      if (!(error instanceof CodegenPanic)) {
        this.whole = false;
      }

      throw error;
    }

    return result;
  }

  /** What the checkpoint and the journal hold, their bytes and strings' units twice. */
  bytes(): number {
    let bytes = 0;
    if (this.checkpoint) {
      bytes += this.checkpoint.state.byteLength;
      for (const abcs of [this.checkpoint.abcs, this.checkpoint.revive?.abcs ?? new Map()]) {
        for (const abc of abcs.values()) {
          bytes += abc.byteLength;
        }
      }
    }

    for (const entry of this.entries) {
      switch (entry.kind) {
        case "add":
          bytes += entry.abc.byteLength;
          break;
        case "restore":
          bytes += entry.bytes.byteLength;
          break;
        case "log":
          bytes += entry.words.byteLength;
          break;
        case "found":
          bytes += (entry.definition.uri.length + entry.definition.name.length) * 2;
          break;
      }
    }

    return bytes;
  }

  /** Make the domain in `into`, a fresh instance. */
  replayInto(into: Bound): void {
    if (this.checkpoint) {
      if (!loadCheckpoint(into, this.checkpoint, true) || !finishRebuild(into)) {
        throw new Error("the compiler checkpoint did not restore");
      }
    } else {
      into.domainReset(this.version);
    }

    // Any refusal is a divergence: recovery fails, and the domain is lost.
    for (const entry of this.entries) {
      this.replay(into, entry, false);
    }
  }

  /**
   * Replay `entry` into `into`: whether it started a rebuild there, which
   * only a revival `stepped` does (domainRevive's 2), for domainRebuildStep
   * to finish before the next. Any refusal is a divergence, and throws.
   */
  replay(into: Bound, entry: Entry, stepped: boolean): boolean {
    switch (entry.kind) {
      case "add":
        if (into.domainAdd(entry.abc, entry.builtin, entry.appDomain) !== entry.error) {
          throw new Error("a journaled ABC did not replay");
        }
        break;
      case "child":
        into.domainChild(entry.parent);
        break;
      case "drop":
        into.domainDrop(entry.appDomain);
        break;
      case "evict":
        into.domainEvict(entry.appDomain);
        break;
      case "restore":
        // One of a domain a move's load revived (Checkpoint.revive), which
        // this instance, still evicting it, gave back for a revival of
        // another under it: `into` holds it, live.
        if (into.domainState(this.abcDomains[entry.index] ?? -1) === 0) {
          break;
        }

        if (into.domainRestore(entry.index, entry.bytes) !== 0) {
          throw new Error("a journaled ABC did not restore");
        }
        break;
      case "revive": {
        // 1, or 2 stepped, where `into` rebuilt since the domain was
        // evicted, as a move's spare has, or recovery from the checkpoint
        // a move left: the restores journaled before give it the ABCs that
        // rebuild let go of, and it links them again.
        const revived = into.domainRevive(entry.appDomain, stepped);
        if (revived < 0) {
          throw new Error("a journaled domain did not revive");
        }

        return revived === 2;
      }
      case "found": {
        const d = entry.definition;
        into.domainFound(d.domain, d.nsKind, d.uri, d.name, d.abc, d.asType);
        break;
      }
      case "log": {
        const w = entry.words;
        for (let i = 0; i < w.length; i += 4) {
          if (!into.replayEntry(w[i], w[i + 1], w[i + 2], w[i + 3])) {
            throw new Error(`a compile's log did not replay for ABC ${w[i + 1]}`);
          }
        }

        break;
      }
    }

    return false;
  }

  /**
   * Journal what `wasm` logged since `mark`: false where it cannot tell. The
   * target is absolute so dropping a child preserves work its compiles did on its ancestors.
   */
  private recordLog(wasm: Bound, mark: number): boolean {
    const at = wasm.journalBytes(mark);
    if (at === 0) {
      return false;
    }
    const count = wasm.outputLength() / 4;
    if (!count) {
      return true;
    }
    // Packed, a run of entries of one domain's ABCs to a journal entry, so
    // that a long session's logs take their words and little more.
    const bytes = wasm.view(at, count * 4);
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, count).slice();
    let start = 0;
    for (let i = 4; i <= count; i += 4) {
      const owner = this.abcDomains[words[start + 1]];
      if (i === count || this.abcDomains[words[i + 1]] !== owner) {
        this.record({ kind: "log", words: words.subarray(start, i) }, owner);
        start = i;
      }
    }

    return true;
  }

  private forgetDropped(appDomain: number): void {
    const root = this.domains.get(appDomain | 0);
    if (!root) {
      return;
    }

    root.parent?.children?.delete(root);
    const pending = [root];
    for (const domain of pending) {
      if (domain.children) {
        for (const child of domain.children) {
          pending.push(child);
        }
      }

      if (domain.entries) {
        for (const entry of domain.entries) {
          if (entry.kind === "add" && entry.index >= 0) {
            entry.abc = EMPTY_ABC;
          } else {
            this.entries.delete(entry);
            if (entry.kind === "restore") {
              this.restores.delete(entry.index);
            }
          }
        }
      }

      this.domains.delete(domain.id);
    }
  }
}
