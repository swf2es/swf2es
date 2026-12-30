// The code of a movie's SWFs: the blocks of each, from its module compiled
// ahead of time where a cache holds one (precompiled.ts), else compiled as
// they first run (compile.ts), until its SWF is gone.
import type { Codegen } from "@swf2es/codegen";
import type { ActionList, Swf } from "@swf2es/format";
import type { avm1 } from "@swf2es/runtime";
import type { DisplayObject } from "../display/display.js";
import type { ModuleCache } from "../hosts.js";
import type { Avm1 } from "./avm1.js";
import { lazyBlocks } from "./compile.js";
import { findActions, precompiledBlocks } from "./precompiled.js";
import type { Avm1Swf } from "./swf.js";

/** The blocks of a movie's SWFs, and what codegen keeps for them. */
export class Avm1Code {
  /**
   * The bytes of each SWF, by its blocks, which codegen may keep a copy of
   * to compile their units, to let go as the SWF goes; and those of the
   * blocks it compiled still here.
   */
  private readonly bytes = new WeakMap<avm1.Blocks, Uint8Array>();
  private readonly live = new Set<Uint8Array>();
  /** By a SWF 5's blocks, the same as SWF 4 code (blocksOn). */
  private readonly asSwf4 = new WeakMap<avm1.Blocks, avm1.Blocks>();

  constructor(
    private readonly movie: Avm1,
    private readonly codegen: Codegen,
    /** Where the modules of its SWFs compiled ahead of time are looked up. */
    private readonly moduleCache: ModuleCache | null,
  ) {}

  /** The module of the SWF of `bytes` looked up for lazyBlocks; null where there is nothing to ask. */
  findModule(bytes: Uint8Array, list: ActionList | null): Promise<void> | null {
    return findActions(this.codegen, this.moduleCache, bytes, list);
  }

  /** What `swf`'s blocks wait for: its module, and the devices its actions name; null for nothing. */
  awaited(swf: Swf, list: ActionList | null): Promise<unknown> | null {
    const ready = this.movie.capture.session.prepareActions(swf, list);
    const found = this.findModule(swf.bytes, list);
    return ready || found ? Promise.all([ready, found]) : null;
  }

  /** A loaded SWF's blocks, ready to compile as they first run. */
  async compile(swf: Swf, list: ActionList | null): Promise<avm1.Blocks> {
    if (list === null || list.blocks.length === 0) {
      return [];
    }

    const awaited = this.awaited(swf, list);
    if (awaited) {
      await awaited;
    }

    return this.lazyBlocks(swf.bytes, list);
  }

  /** `swf`, of `bytes`, given its blocks, which are known as its own as they call out to the page. */
  prepare(swf: Avm1Swf, bytes: Uint8Array): void {
    const { list } = swf;
    if (list !== null && list.blocks.length > 0) {
      swf.blocks = this.lazyBlocks(bytes, list);
      this.movie.external.ownCode(swf);
    }
  }

  /** A SWF's blocks: from its module compiled ahead of time, if one was found, else compiled as they run. */
  private lazyBlocks(bytes: Uint8Array, list: ActionList): avm1.Blocks {
    const { codegen } = this;
    const { rt } = this.movie;
    const precompiled = precompiledBlocks(codegen, bytes, list, rt);
    const blocks = precompiled ?? lazyBlocks(codegen, bytes, list, rt);
    this.bytes.set(blocks, bytes);
    if (precompiled === null) {
      this.live.add(bytes);
    }

    return blocks;
  }

  /**
   * The blocks of `swf` as they run on `clip`: a SWF 5's clip actions run as SWF 4 code on a clip
   * whose load failed, still at every event, but `this` and `_root` are nothing there (Flash
   * Player 32). Those of later SWFs still find them.
   */
  blocksOn(clip: DisplayObject, swf: Avm1Swf): avm1.Blocks {
    return swf.version === 5 && this.movie.swfOf(clip).failed ? this.swf4Blocks(swf) : swf.blocks;
  }

  /** The blocks of `swf`, a SWF 5's, as SWF 4 code, made as first wanted. */
  private swf4Blocks(swf: Avm1Swf): avm1.Blocks {
    const known = this.asSwf4.get(swf.blocks);
    const bytes = this.bytes.get(swf.blocks);
    if (known !== undefined || bytes === undefined || swf.list === null) {
      return known ?? swf.blocks;
    }

    const { codegen } = this;
    // A page that may not evaluate has its module alone, whose code differs in the operations it
    // asks for, and in that functions a handler defines, a SWF 5's still, are SWF 4's too.
    const four = this.movie.rt.version(4);
    const rt: avm1.Runtime = Object.create(this.movie.rt, { version: { value: () => four } });
    let blocks = precompiledBlocks(codegen, bytes, swf.list, rt);
    if (blocks === null) {
      blocks = lazyBlocks(codegen, bytes, { ...swf.list, version: 4 }, this.movie.rt);
      this.live.add(bytes);
    }

    this.movie.external.ownCode(swf, blocks);
    this.asSwf4.set(swf.blocks, blocks);
    return blocks;
  }

  /** `swf` gone: what codegen keeps of it to compile its units goes too. */
  release(swf: Avm1Swf): void {
    const bytes = this.bytes.get(swf.blocks);
    if (bytes !== undefined && this.live.delete(bytes)) {
      this.codegen.releaseActions(bytes);
    }
  }

  /** The player gone: what codegen keeps for all of them goes. */
  releaseAll(): void {
    for (const bytes of this.live) {
      this.codegen.releaseActions(bytes);
    }

    this.live.clear();
  }
}
