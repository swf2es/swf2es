// One AVM1 SWF the player runs, the main one, one loadMovie loaded or one
// imported: what its names find, and what is read of its action list once:
// its root's frames' exports and imports, DoInitAction blocks, ScriptLimits
// and the places Flash cannot read, a place's clip actions and a button's
// condition blocks.
// The per-movie library and button conditions follow Ruffle's
// (https://github.com/ruffle-rs/ruffle): MIT OR Apache-2.0, Copyright (c)
// 2018-2022 Ruffle LLC and Ruffle contributors.
import {
  type ActionList,
  ClipEvent,
  readExports,
  readImports,
  type Swf,
  tags,
} from "@swf2es/format";
import type { avm1 } from "@swf2es/runtime";
import type { MovieClip } from "../display/display.js";
import { type Character, type Library, libraryOf } from "../display/timeline.js";
import { asciiLower } from "./paths.js";

/**
 * Where in a frame Flash stops the SWF at a place whose clip actions it
 * cannot read: it reads them as the first of the place's events comes, so
 * as it places the clip for load and initialize, before any of the
 * frame's actions; after the frame's DoInitActions for construct; at the
 * next frame for enterFrame, the frame's actions run. A place of other
 * events stops it as one comes to the clip (Events.dispatch).
 */
export type Stop = "place" | "construct" | "enterFrame";

/** The first of `events`, a place's field of all events, by which Flash stops. */
export function stopOf(events: number): Stop | null {
  if (events & (ClipEvent.load | ClipEvent.initialize)) {
    return "place";
  }

  if (events & ClipEvent.construct) {
    return "construct";
  }

  return events & ClipEvent.enterFrame ? "enterFrame" : null;
}

const STOPS: Stop[] = ["place", "construct", "enterFrame"];

/** What happens as the root enters a frame, before its places and DoAction blocks. */
export interface RootFrame {
  /**
   * The names it gives characters, which attachMovie and registerClass find
   * them by: each with the character's id, and where the ImportAssets tag
   * of an imported one is, null for an ExportAssets'.
   */
  names: { id: number; name: string; tag: number | null }[];
  /** Its DoInitAction blocks, by index, with the sprite each is of. */
  inits: { sprite: number; block: number }[];
  /** Where a place in the frame whose clip actions Flash cannot read stops the SWF. */
  stop: Stop | null;
  /** The frame's last ScriptLimits: its recursion depth and script timeout, in seconds. */
  limits: [number, number] | null;
}

/** A clip action: the block, the events it runs for, and keyPress's key code. */
export interface Handler {
  events: number;
  key: number;
  block: number;
}

export const NO_HANDLERS: Handler[] = [];

/** A button's condition block: the transitions it runs on, and its key (0 for none). */
export interface ButtonHandler {
  conditions: number;
  key: number;
  block: number;
}

const NO_BUTTON_HANDLERS: readonly ButtonHandler[] = [];

/** What a name finds. */
export interface Named {
  character: Character;
  /** The library it is made with: its own SWF's. */
  library: Library;
  /**
   * The id Flash knows it by there: its own SWF's, but for the name an
   * import gave it, which has the importer's.
   */
  id: number;
  /** Whether an import gave it the name, not an ExportAssets. */
  imported: boolean;
}

/**
 * One AVM1 SWF the player runs, the main one or one loadMovie loaded: its
 * blocks, its library and what its root's frames export and initialize,
 * which its own code and timelines use, not another's (Ruffle's per-movie
 * library). Its `_global` and the rest of the builtins are those of its set.
 */
export class Avm1Swf {
  /** The authored Stage, in twips, even when loaded into a differently sized SWF. */
  frameSize?: Swf["frameSize"];
  /** Its module's blocks, by index. */
  blocks: avm1.Blocks = [];
  /** By its root's frame, 1 the first. */
  readonly frames = new Map<number, RootFrame>();
  /** The sprites whose DoInitAction has run. */
  readonly initialized = new Set<number>();
  /** The characters its frames have named so far, by name in lower case, the last to have a name (`find`). */
  readonly names = new Map<string, Named>();
  /** The name each character was last exported by, by its id. */
  readonly exportNames = new Map<number, string>();
  /** The SWF each ImportAssets tag takes characters from, by where the tag is; none for a tag that took none. */
  readonly sources = new Map<number, Avm1Swf>();
  /** Those of the frames so far, in the order of their tags. */
  private readonly imports = new Set<Avm1Swf>();
  /**
   * The movie it is part of: for one imported, the SWF that imported it, or what imported that;
   * for the empty one of a clip unloaded, its parent's SWF; else itself.
   */
  movie: Avm1Swf = this;
  /**
   * Whether its code and clips have the builtins of the SWFs from version
   * 7, not those of the ones up to 6 (builtins.ts): by its version, but by
   * its importer's for one imported, and for an empty one by that of the
   * SWF it stands in for.
   */
  late: boolean;
  /** Each button character's condition blocks, by its id, gathered from the action list once. */
  buttonHandlers: Map<number, ButtonHandler[]> | null = null;
  /** The clip that plays it as its root: level 0's, a level's or the clip it was loaded into. */
  root: MovieClip | null = null;

  constructor(
    readonly library: Library | null,
    readonly list: ActionList | null,
    readonly version: number,
    /** Its URL, which `_url` gives. */
    readonly url: string,
    /** Its length in bytes, which getBytesTotal and getBytesLoaded give for its root. */
    readonly length: number,
    /** Its size as it came, compressed, which MovieClipLoader.getProgress gives. */
    readonly size = length,
  ) {
    this.late = version > 6;
  }

  /** Whether it stands for a load that failed: Flash's error state, of -1 bytes. */
  get failed(): boolean {
    return this.length < 0;
  }

  /**
   * What has come of the movie loading in its place, while this, empty,
   * stands for it: the bytes so far and in all, which getBytesLoaded,
   * getBytesTotal and getProgress give then, -1 in all until some came.
   */
  loading: { loaded: number; total: number } | null = null;

  /** What it has read of its root's frames, the first first. */
  framesInOrder(): RootFrame[] {
    return [...this.frames].sort(([a], [b]) => a - b).map(([, frame]) => frame);
  }

  /**
   * The names of a root's frame, given as it comes. An import's are given
   * where it took the character, and its SWF joins those `find` asks; a
   * SWF 5 has neither (Flash Player 32's projector and adl).
   */
  name({ names }: RootFrame): void {
    const library = this.library;
    if (library === null) {
      return;
    }

    for (const { id, name, tag } of names) {
      const character = library.characters.get(id);
      if (!character) {
        continue;
      }

      const imported = tag !== null;
      if (imported) {
        const from = this.sources.get(tag);
        if (!from || this.version < 6 || !library.origins?.has(character)) {
          continue;
        }

        this.imports.add(from);
      } else {
        this.exportNames.set(id, name);
      }

      this.names.set(asciiLower(name), {
        character,
        library: libraryOf(character, library),
        id: !imported && "id" in character ? character.id : id,
        imported,
      });
    }
  }

  /**
   * What `name`, in lower case, finds in it: what it names so itself, else
   * what the SWFs it imports from find, imported by name or not. Of two
   * that have the name the first is taken, which Flash, asking them in no
   * order of theirs, most often takes too.
   */
  find(name: string, asked?: Set<Avm1Swf>): Named | null {
    const own = this.names.get(name);
    if (own !== undefined || this.imports.size === 0) {
      return own ?? null;
    }

    const seen = asked ?? new Set();
    seen.add(this);
    for (const from of this.imports) {
      const found = seen.has(from) ? null : from.find(name, seen);
      if (found !== null) {
        return found;
      }
    }

    return null;
  }

  /**
   * What its clips and its code find by `name`, any case: what it finds
   * itself, else, for one imported, from SWF 6, what its movie does. An
   * unloaded clip's finds what its parent's does.
   */
  lookup(name: string): Named | null {
    if (this.library === null) {
      return this.movie === this ? null : this.movie.lookup(name);
    }

    const key = asciiLower(name);
    const found = this.find(key);

    return found === null && this.movie !== this && this.version > 5 ? this.movie.find(key) : found;
  }
}

/** Each root frame's exports and imports, DoInitAction blocks, the tags Flash cannot read and its ScriptLimits. */
export function readRootFrames(swf: Swf, into: Avm1Swf): void {
  into.frameSize = swf.frameSize;
  const list = into.list;
  if (list === null) {
    return;
  }

  // The root has a frame a ShowFrame tag ends; what follows the last is the last's.
  const last = Math.max(1, swf.tags.filter((t) => t.code === tags.ShowFrame).length);
  const frameOf = (frame: number) => {
    const at = Math.min(frame, last);
    let actions = into.frames.get(at);
    if (!actions) {
      actions = { names: [], inits: [], stop: null, limits: null };
      into.frames.set(at, actions);
    }

    return actions;
  };
  for (const block of list.blocks) {
    const owner = block.owner;
    if (block.length > 0 && owner.type === "init" && owner.timeline === null) {
      frameOf(owner.frame + 1).inits.push({ sprite: owner.sprite, block: block.index });
    }
  }

  // A ScriptLimits takes effect as its frame comes, before the frame's
  // actions, the frame's last one if it has two (adl): two u16s, the
  // recursion depth and the script timeout in seconds.
  let frame = 1;
  for (const tag of swf.tags) {
    const events = list.corruptEvents.get(tag.offset);
    if (tag.code === tags.ShowFrame) {
      frame++;
    } else if (tag.code === tags.ScriptLimits && tag.length >= 4) {
      const at = tag.offset;
      const b = swf.bytes;
      frameOf(frame).limits = [b[at] | (b[at + 1] << 8), b[at + 2] | (b[at + 3] << 8)];
    } else if (tag.code === tags.ExportAssets) {
      for (const { id, name } of readExports(swf.bytes, tag)) {
        frameOf(frame).names.push({ id, name, tag: null });
      }
    } else if (tag.code === tags.ImportAssets || tag.code === tags.ImportAssets2) {
      for (const { id, name } of readImports(swf.bytes, tag).assets) {
        frameOf(frame).names.push({ id, name, tag: tag.offset });
      }
    } else if (events !== undefined) {
      const actions = frameOf(frame);
      const stop = stopOf(events);
      if (stop && (!actions.stop || STOPS.indexOf(stop) < STOPS.indexOf(actions.stop))) {
        actions.stop = stop;
      }
    }
  }
}

/** A place's clip actions, with the events each runs for, as `swf`'s action list has them. */
export function handlersOf(actions: number[] | null, swf: Avm1Swf): Handler[] | null {
  const list = swf.list;
  if (actions === null || actions.length === 0 || list === null) {
    return null;
  }

  const handlers: Handler[] = [];
  for (const index of actions) {
    const owner = list.blocks[index].owner;
    if (owner.type === "clip") {
      handlers.push({ events: owner.events, key: owner.key, block: index });
    }
  }

  return handlers;
}

/** `id`'s condition blocks: a DefineButton's one, or a DefineButton2's, one a BUTTONCONDACTION. */
export function handlersOfButton(swf: Avm1Swf, id: number): readonly ButtonHandler[] {
  if (swf.buttonHandlers === null) {
    const handlers = new Map<number, ButtonHandler[]>();
    for (const [block, { owner }] of (swf.list?.blocks ?? []).entries()) {
      if (owner.type === "button") {
        const list = handlers.get(owner.button) ?? [];
        list.push({ conditions: owner.conditions, key: owner.key, block });
        handlers.set(owner.button, list);
      }
    }

    swf.buttonHandlers = handlers;
  }

  return swf.buttonHandlers.get(id) ?? NO_BUTTON_HANDLERS;
}
