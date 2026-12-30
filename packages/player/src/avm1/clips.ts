// The display objects an AVM1 movie's scripts make and take away:
// attachMovie's, createEmptyMovieClip's, createTextField's and
// duplicateMovieClip's, each placed and made at once, constructed as its
// registered class with its init object's properties, and removeMovieClip's
// removal of what is at a depth scripts place at.
// The depths and the order of construction follow Ruffle's
// (https://github.com/ruffle-rs/ruffle) construct_as_avm1_object: MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
import { ClipEvent } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import {
  BitmapObject,
  Container,
  construct,
  type DisplayObject,
  displayFor,
  EMPTY_TIMELINE,
  isDisplayCharacter,
  MovieClip,
  TextObject,
} from "../display/display.js";
import type { DisplayCharacter } from "../display/timeline.js";
import type { Avm1 } from "./avm1.js";
import { ClipNative, give, nativeOf } from "./clip-native.js";
import { DEPTH_BIAS, MAX_DEPTH, maxRemoveDepth } from "./depths.js";
import { duplicateDrawing } from "./globals/drawing.js";
import { ON_CONSTRUCT, ON_LOAD } from "./handlers.js";
import { BLOCK, CONSTRUCT, NO_ARGS, Queued } from "./queue.js";
import { NO_HANDLERS } from "./swf.js";

/** The blocks of a clip's construct events. */
export function constructBlocks(native: ClipNative): number[] {
  const blocks: number[] = [];
  for (const h of native.handlers ?? NO_HANDLERS) {
    if (h.events & ClipEvent.construct) {
      blocks.push(h.block);
    }
  }

  return blocks;
}

/** What the movie's scripts place on and take off the display list. */
export class ScriptClips {
  /** The display object a script is making, which it constructs itself; its children are the timeline's. */
  scripted: DisplayObject | null = null;
  /** The objects scripts are making, from their placing until they are constructed, the last one made last. */
  private readonly making: DisplayObject[] = [];

  constructor(private readonly movie: Avm1) {}

  /**
   * Whether `d` is, or holds, an object a script is still making, which
   * nothing a script does takes off the display list: a removal of it does
   * nothing, nor does what would take its depth (Flash Player 32).
   */
  private held(d: DisplayObject | undefined): boolean {
    for (const made of this.making) {
      for (let at: DisplayObject | null = made; at !== null; at = at.parent) {
        if (at === d) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * attachMovie: the character `name` finds from `parent`'s SWF
   * (Avm1Swf.lookup) placed in `parent` at AVM1 depth `depth` as
   * `instance`, made as a script makes one; null where there is no such
   * character, the depth is out of range or what is there stays (held). A
   * font, a sound or data takes the depth too, showing nothing (Flash
   * Player 32).
   */
  attachMovie(
    parent: MovieClip,
    name: string,
    instance: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null {
    const timelineDepth = (depth + DEPTH_BIAS) | 0;
    if (timelineDepth < 0 || timelineDepth > MAX_DEPTH) {
      return null;
    }

    const found = this.movie.swfOf(parent).lookup(name);
    const character = found?.character;
    if (found === null || character === undefined) {
      return null;
    }

    if (!isDisplayCharacter(character)) {
      const nothing = new BitmapObject(null);
      nothing.name = instance;
      return this.placeBitmap(parent, nothing, timelineDepth);
    }

    // Another SWF's that the parent's does not import by name: it, and a duplicate of it, is made
    // with its own library all the same.
    if (found.library !== parent.library) {
      parent.library.origins ??= new Map();
      parent.library.origins.set(character, found.library);
    }

    const child = displayFor(character, parent.library, false, "script");
    return this.scriptPlace(parent, child, character, instance, timelineDepth, init);
  }

  /**
   * attachBitmap: `bitmap` in `parent` at timeline depth `depth`, with no
   * AVM1 object of its own; null where what is there stays (held).
   */
  placeBitmap(parent: MovieClip, bitmap: BitmapObject, depth: number): DisplayObject | null {
    if (this.held(parent.depths.get(depth))) {
      return null;
    }

    parent.placeAtDepth(bitmap, depth);
    return bitmap;
  }

  /**
   * createEmptyMovieClip: an empty clip in `parent` at AVM1 depth `depth` as
   * `instance`; null where what is there stays (held).
   */
  createEmptyMovieClip(parent: MovieClip, instance: string, depth: number): DisplayObject | null {
    const child = new MovieClip(EMPTY_TIMELINE, parent.library, "script");
    return this.scriptPlace(parent, child, null, instance, (depth + DEPTH_BIAS) | 0, null);
  }

  /** createTextField: an empty field in `parent` at AVM1 depth `depth` as `instance`, null as createEmptyMovieClip's. */
  createTextField(
    parent: MovieClip,
    instance: string,
    depth: number,
    [x, y, width, height]: [number, number, number, number],
  ): DisplayObject | null {
    const field = new TextObject(null, true, parent.library);
    field.width = width;
    field.height = height;
    field.matrix = { ...field.matrix, tx: x, ty: y };
    return this.scriptPlace(parent, field, null, instance, (depth + DEPTH_BIAS) | 0, null);
  }

  /**
   * duplicateMovieClip and CloneSprite: a new one of `d`'s character, or an
   * empty clip or field for a script's, beside it at timeline depth `depth` as
   * `name`, with its matrix, colour and clip actions, and a clip's
   * scale9Grid and what a script drew in it (Flash Player 32); null where
   * `d` has no clip for a parent, the depth is out of range or what is
   * there stays (held).
   */
  duplicate(
    d: DisplayObject,
    name: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null {
    const parent = this.movie.levels.levelOf(d) !== null ? null : d.parent;
    if (!(parent instanceof MovieClip) || this.movie.removed(d) || depth < 0 || depth > MAX_DEPTH) {
      return null;
    }

    const character = d.character as DisplayCharacter | null;
    let child: DisplayObject;
    if (isDisplayCharacter(character)) {
      child = displayFor(character, parent.library, false, "script");
    } else if (d instanceof MovieClip) {
      child = new MovieClip(EMPTY_TIMELINE, parent.library, "script");
    } else if (d instanceof TextObject) {
      // Of a script's field, whose size and all else are its own, an empty one (Flash Player 32).
      const field = new TextObject(null, true, parent.library);
      field.type = "input";
      field.width = 0;
      field.height = 0;
      child = field;
    } else {
      return null;
    }

    // Taken apart as any matrix set whole: the copy's scales are the columns' lengths, whatever
    // percentages the source was given (Flash Player 32 and adl).
    child.setMatrix(d.matrix);
    child.colorTransform = d.colorTransform === null ? null : { ...d.colorTransform };
    if (d instanceof MovieClip && child instanceof MovieClip) {
      child.drawing = duplicateDrawing(d);
      // One a script took away the copy has again, by its character.
      child.scale9Grid = d.scale9Grid ?? child.scale9Grid;
    }

    const native = nativeOf(d);
    if (native !== null && native.handlers !== null) {
      this.handed.set(child, native);
    }

    return this.scriptPlace(
      parent,
      child,
      isDisplayCharacter(character) ? character : null,
      name,
      depth,
      init,
    );
  }

  /** The clips a duplicate takes the clip actions of, until it is made. */
  readonly handed = new WeakMap<DisplayObject, ClipNative>();

  /**
   * removeMovieClip and RemoveSprite: `d` removed, where it is at a depth
   * code of `version` removes from (a timeline's clip swapped there too)
   * and is not being made (held).
   */
  remove(d: DisplayObject, version: number): void {
    const parent = this.movie.levels.levelOf(d) !== null ? null : d.parent;
    const depth = d.depth;
    if (
      !(parent instanceof Container) ||
      depth === null ||
      depth < DEPTH_BIAS ||
      depth >= maxRemoveDepth(version) ||
      this.movie.removed(d) ||
      this.held(d)
    ) {
      return;
    }

    parent.removeAtDepth(depth);
  }

  /**
   * A display object a script made, put in `parent` at timeline depth
   * `depth` as `name` and made: its first frame entered, its children
   * placed, the frame's actions queued; then constructed at once
   * (`constructed`), its initialize events queued as it was made (adl:
   * Ruffle runs neither event, and onConstruct only for
   * createEmptyMovieClip's). Null, nothing placed, where what is at the
   * depth stays (held).
   */
  private scriptPlace(
    parent: MovieClip,
    child: DisplayObject,
    character: DisplayCharacter | null,
    name: string,
    depth: number,
    init: avm1.Avm1Object | null,
  ): DisplayObject | null {
    if (this.held(parent.depths.get(depth))) {
      return null;
    }

    child.name = name;
    parent.placeAtDepth(child, depth);
    this.making.push(child);
    try {
      this.make(parent, child, character, init);
    } finally {
      this.making.pop();
    }

    return child;
  }

  /** `child`, placed in `parent`, made and constructed (scriptPlace). */
  private make(
    parent: MovieClip,
    child: DisplayObject,
    character: DisplayCharacter | null,
    init: avm1.Avm1Object | null,
  ): void {
    const outer = this.scripted;
    this.scripted = child;
    try {
      if (character !== null) {
        construct(child, character, parent.library);
      } else {
        this.movie.faces.made(child);
        if (child instanceof MovieClip) {
          child.enterFirstFrame();
        }
      }
    } finally {
      this.scripted = outer;
    }

    const face = child.avm1;
    const native = face?.display;
    if (face === null || !(native instanceof ClipNative)) {
      return;
    }

    // It is constructed as the queue's constructions are: a function returning in it
    // runs only initializations queued (the corpus's register_and_init_order).
    const pass = this.movie.queue.priority;
    this.movie.queue.priority = CONSTRUCT;
    try {
      this.constructed(child, face, native, init);
    } finally {
      this.movie.queue.priority = pass;
    }
  }

  /**
   * A clip constructed, as its script makes it or as the queue reaches a
   * timeline's: its class's prototype on its object, its construct events
   * and its onConstruct, its init object's properties, before those up to
   * SWF 6 and after them from 7, then its class's constructor. A clip
   * without clip actions gets its load only now, as the last thing queued,
   * and only where it has a class and an onLoad by then: one set after
   * attachMovie returned is never called (Flash Player 32 and adl).
   */
  constructed(
    clip: DisplayObject,
    face: avm1.Avm1Object,
    native: ClipNative,
    init: avm1.Avm1Object | null,
  ): void {
    const { movie } = this;
    const { version } = movie.swfOf(clip);
    const constr = this.classOf(clip);
    if (constr !== null) {
      face.define(
        "__proto__",
        avm1.get(constr, "prototype", version),
        avm1.DONT_ENUM | avm1.DONT_DELETE,
      );
      // A hook the page made since the clip was placed finds the class's function.
      face.watchers?.changed?.(null);
    }

    if (version <= 6) {
      this.initProperties(face, init, version);
    }

    for (const block of constructBlocks(native)) {
      movie.queue.runOne(new Queued(BLOCK, clip, native.swf, block), []);
    }

    // From MovieClip's prototype or its class's, what it throws caught there (adl, and
    // the corpus's movieclip_onconstruct); a SWF 5 has none.
    const cx =
      version > 5 && movie.handlers.has(clip, ON_CONSTRUCT) ? movie.activationOf(clip) : null;
    if (cx !== null) {
      movie.rt.callMethod(cx, face, "onConstruct", NO_ARGS, version);
    }

    if (version > 6) {
      this.initProperties(face, init, version);
    }

    if (constr === null) {
      return;
    }

    try {
      this.construct(clip, face, constr);
    } finally {
      if (!native.acts && movie.handlers.has(clip, ON_LOAD)) {
        movie.events.method(clip, ClipEvent.load, false);
      }
    }
  }

  /**
   * The class Object.registerClass bound to `d`'s character's export name
   * in its SWF, null for none; a SWF 5's clip takes none, whichever SWF
   * registered it (Flash Player 32).
   */
  private classOf(d: DisplayObject): avm1.Avm1Function | null {
    // A sprite's only: a button's symbol stays a Button (the corpus's register_class).
    // An imported clip is its exporter's, by the name its exporter gave it, which
    // the importer imports it by too: as the two have the importer's classes, the
    // last of them to register the name wins, as Ruffle's registry has it.
    const { movie } = this;
    const id = d instanceof MovieClip ? d.character?.id : undefined;
    const swf = movie.swfOf(d);
    const name = id === undefined || swf.version < 6 ? undefined : swf.exportNames.get(id);
    return name === undefined ? null : movie.builtinsOf(swf).classes.registeredClass(name);
  }

  /** An init object's properties set on `face`, in the reverse of for..in's order, as Flash sets them. */
  private initProperties(
    face: avm1.Avm1Object,
    init: avm1.Avm1Object | null,
    version: number,
  ): void {
    const cx = init === null ? null : this.movie.activationOf(this.movie.root);
    if (init === null || cx === null) {
      return;
    }

    this.movie.rt.call(cx, () => {
      const names = avm1.keys(init, version);
      for (let i = names.length - 1; i >= 0; i--) {
        avm1.set(face, names[i], avm1.get(init, names[i], version), version);
      }
    });
  }

  /** `constr` run on the clip's object as its constructor, as `new` runs one. */
  private construct(clip: DisplayObject, face: avm1.Avm1Object, constr: avm1.Avm1Function): void {
    const cx = this.movie.activationOf(clip);
    if (cx === null) {
      return;
    }

    const version = this.movie.swfOf(clip).version;
    face.define("__constructor__", constr, avm1.DONT_ENUM);
    if (version < 7) {
      face.define("constructor", constr, avm1.DONT_ENUM);
    }

    give(clip);
    this.movie.rt.call(cx, () => {
      constr.callConstructor(face, NO_ARGS, version, 1, face);
    });
  }
}
