// A MovieClip: a container its timeline's frames place, move and remove
// children in as its playhead plays or jumps.
import type { avm2 } from "@swf2es/runtime";
import { BitmapObject } from "./bitmapobject.js";
import { ButtonObject } from "./buttonobject.js";
import { Container } from "./container.js";
import {
  advancing,
  CLIP,
  CONTENT,
  type DisplayObject,
  LOCAL_MATRIX,
  markAdvanceDue,
  markScriptsDue,
  scriptWork,
} from "./displayobject.js";
import { sameLinear } from "./geometry.js";
import { construct, displayFor, isDisplayCharacter } from "./instantiate.js";
import {
  ACTIONS,
  EMPTY_STORE,
  giveScratch,
  PLACE,
  type Places,
  REMOVE,
  takeScratch,
} from "./places.js";
import { cached, ShapeObject, StaleCache } from "./shapeobject.js";
import { StaticTextObject, TextObject } from "./textobjects.js";
import type {
  Character,
  DisplayCharacter,
  Library,
  ShapeCharacter,
  Timeline,
  TimelineActions,
} from "./timeline.js";
import { VideoObject } from "./videoobject.js";

/**
 * Whether `display` is the kind of object `character` makes, so that a
 * rewind's place may keep it in that place's stead: a shape for a shape or
 * a morph, a clip for a clip, and so on. Not for a character that makes
 * none (data, a font, a sound), which the place leaves as it is.
 */
function madeAs(display: DisplayObject, character: Character | undefined): boolean {
  switch (character?.type) {
    case "shape":
    case "morph":
      return display instanceof ShapeObject;
    case "sprite":
      return display instanceof MovieClip;
    case "button":
      return display instanceof ButtonObject;
    case "bitmap":
      return display instanceof BitmapObject;
    case "text":
      return display instanceof TextObject;
    case "static":
      return display instanceof StaticTextObject;
    case "video":
      return display instanceof VideoObject;
    default:
      return true;
  }
}

/**
 * Another character placed in a child's stead, with the move flag or where
 * a rewind keeps the child: Flash makes no new object, and only a Shape,
 * MorphShape or StaticText no script has touched takes the new shape's,
 * morph's or text's graphic; a clip, a Shape a script set a property of,
 * and a Shape a sprite is placed over all stay as they are (`replaces`,
 * `static-text-replace`). Flash also gives a Shape a text's glyphs and a
 * StaticText a shape's fills, which the player does not: they stay as
 * they are.
 */
function swap(existing: DisplayObject, character: Character): void {
  if (existing.scripted || existing.character === character) {
    return;
  }

  if (existing instanceof StaticTextObject) {
    if (character.type === "static") {
      existing.show(character);
    }

    return;
  }

  if (!(existing instanceof ShapeObject)) {
    return;
  }

  // Cached as a bitmap, a Shape takes the new shape but Flash goes on
  // showing the bitmap it drew of the old while their bounds are the same
  // (`replaces`, `cache-replace`); other bounds draw it again
  // (`scripted-touch`). A text draws its new glyphs whatever its bounds.
  const old = existing.drawn();
  if (cached(existing) && character.type === "shape" && old && sameBounds(old, character)) {
    existing.stale ??= new StaleCache(old, existing);
  } else {
    existing.stale = null;
  }

  // A morph is blended when it is next drawn, at the ratio the place gives.
  if (character.type === "morph") {
    existing.takeMorph(character);
  } else if (character.type === "shape") {
    existing.takeShape(character);
  } else {
    return;
  }

  existing.character = character;
  existing.invalidate(CONTENT);
}

/**
 * A rewind's place, `i` of `places`, for a child the rewind keeps. A Shape,
 * a MorphShape or a StaticText it changes is made anew in Flash as far as
 * a script's shape test can tell: it is in no picture until it is drawn.
 */
function replaceOnRewind(
  existing: DisplayObject,
  character: Character | undefined,
  places: Places,
  i: number,
  avm1: TimelineActions | null | undefined,
): void {
  const { character: was, ratio } = existing;
  const before = existing[LOCAL_MATRIX];
  if (character) {
    swap(existing, character);
  }

  existing.applyPlace(places, i);
  avm1?.rewound(existing, places, i);
  if (!(existing instanceof ShapeObject || existing instanceof StaticTextObject)) {
    return;
  }

  const after = existing[LOCAL_MATRIX];
  if (
    existing.character !== was ||
    existing.ratio !== ratio ||
    !sameLinear(before, after) ||
    before.tx !== after.tx ||
    before.ty !== after.ty
  ) {
    existing.unpictured();
  }
}

function sameBounds(a: ShapeCharacter, b: ShapeCharacter): boolean {
  const x = a.shape.bounds;
  const y = b.shape.bounds;
  return x.xMin === y.xMin && x.xMax === y.xMax && x.yMin === y.yMin && x.yMax === y.yMax;
}

/** What the frames of a jump do at one depth, folded together, as records of the goto's scratch places. */
interface Jump {
  /** Changes from before any place put a character: they apply to a child that is there, and to nothing else; -1 for none. */
  before: number;
  /** The place that put a character, with what followed folded in; move false for one placed anew; -1 for none. */
  place: number;
  /** The frame of the place that makes the child, if one is made. */
  frame: number;
  /**
   * Whether a place without the move flag put the character: on a rewind,
   * a child the timeline placed after the target at the depth stays then,
   * whatever character it is, if the place gives its ratio, and takes this
   * place (`rewind-first`, `rewind-ratio`).
   */
  placed: boolean;
}

/** The frame scripts of a clip without any, one for them all. */
const NO_SCRIPTS: Map<number, avm2.Value> = new Map();

export class MovieClip extends Container {
  /** A clip always has its library: the one its timeline came from. */
  declare library: Library;
  /**
   * In an AVM1 movie, its latest frame entry, which its queued blocks are
   * of (avm1/events.ts); 0 before.
   */
  avm1Entry = 0;
  private frame = 0;
  /** The scripts addFrameScript registered, by frame: a map of its own once there is one (setFrameScript). */
  private scripts = NO_SCRIPTS;
  private making = false;
  private firstMade = false;
  /**
   * No child its frames place is ever made alive, as its constructor threw
   * before its super() had made its first frame's (`child-errors`).
   */
  childless = false;
  private placedByTimeline = false;
  private running = true;
  private playingStream: object | null = null;
  private sitsOutNext = false;
  /** Whether the clips its first frame places are fresh (freshWithKids). */
  private freshKids = false;
  /**
   * currentFrame once its script ran, so that entering a frame runs its
   * script once; 0 until then, as when the clip moves, though it is back
   * on the frame before its scripts run (`script-again`), and to run it
   * again (scriptAgain). A round's skipping (scriptWork) relies on it. It
   * may stay 0 on a frame without a script, which no round need visit
   * (markDue).
   */
  scriptedFrame = 0;
  /**
   * Whether a script was due as it came to its frame, or was till that was
   * taken away: one is due there too, though the frame have none, as Flash
   * keeps it due till its turn comes (scriptDue, `still-due`).
   */
  private stillDue = false;
  /** Whether a goto that goes back takes children off, which has no script of its run till it has landed (passFrame). */
  private rewinding = false;
  /**
   * Whether its frame's script, registered while frame scripts ran and
   * not there as they began, waits for the scripts registered so, which
   * run after the round's walk, as it passes the clip by
   * (Scripting.lateScripts).
   */
  scriptHeld = false;
  /**
   * The frame a round passed while its super() made a button, the clip
   * made by a frame script: a script registered for that frame then is
   * lost, as adl has it (`button-frame-order`); 0 for none.
   */
  scriptLost = 0;
  /** Whether a frame script of its own is running, those of the gotos in it included. */
  scriptRuns = false;
  /** A goto asked for as its frame script ran, taken when that returns, as Flash defers it; null for none. */
  queuedGoto: number | null = null;
  /** Whether that goto plays or stops the clip, as it happens, not as it is asked for. */
  queuedPlay = false;
  /**
   * What isPlaying says, which Flash keeps apart from whether the playhead
   * moves: false till a script's play(), or its goto that plays, on a clip
   * of more than one frame, and again from stop() on; a goto that stops
   * the clip leaves it as it is (`clips-playing`).
   */
  saysPlaying = false;
  /**
   * When Flash made it, a serial, which has the last made advance first
   * (display/advance.ts): its own, but for one a timeline placed, which
   * Flash makes with its first frame's children before it goes on to the
   * next tag, and the player after the frame's (Library.placed).
   */
  madeAt = this.serial;
  private skipStamp = -1;
  /** The pass of the frame's advance walk that listed it last (display/advance.ts). */
  listedFor = -1;
  /** Whether an AVM1 clip ran the actions after its last ShowFrame, which it does once. */
  private tailed = false;
  /**
   * Whether an AS3 clip's goto went past its last frame, to what follows
   * its last ShowFrame: it is still on that frame, and shows the rest too,
   * until it goes to another or loops (`past-last-frame-9`).
   */
  past = false;

  /** Its frames: its character's, or, once an AVM1 load has filled it, the SWF's root's. */
  timeline: Timeline;

  constructor(timeline: Timeline, library: Library, source: "timeline" | "script" = "timeline") {
    super(source);
    this.kind = CLIP;
    this.timeline = timeline;
    this.library = library;
    // Playing, of frames not yet known to the walk: its first walk settles it.
    this.advanceDue = true;
  }

  /**
   * The frame count (Scripting.frames) at a script's goto, of it or of a
   * clip it was under by then, in a SWF of version 9 or earlier, a goto to
   * the frame it was on among them: the next frame it sits out, as Flash has
   * such clips (`goto-children`). A stamp, not a flag: of a clip no frame
   * reached, it is past by the frame after and never skips. From version 10
   * a goto leaves its frames as they were.
   */
  get skipsAfter(): number {
    return this.skipStamp;
  }

  set skipsAfter(frames: number) {
    advancing.watch?.skips(this, this.skipStamp);
    this.skipStamp = frames;
  }

  /**
   * It may have come to advance (`advances`): marked, and, among a tick's
   * advances, told to them, which pass over one their walk listed.
   */
  private mayAdvance(): void {
    if (!this.advanceDue) {
      markAdvanceDue(this);
    }

    advancing.watch?.changed(this);
  }

  /**
   * Its timeline's stream, for what plays it (TimelineSounds): from its
   * first block until it stops, jumps or goes, whether it sounds or its
   * blocks have run out; null for none.
   */
  get stream(): object | null {
    return this.playingStream;
  }

  set stream(stream: object | null) {
    this.playingStream = stream;
    if (stream) {
      this.mayAdvance();
    }
  }

  /**
   * Made by a script with `new`, or placed on the first frame of one that
   * was as it was made (freshWithKids): Flash has such a clip sit out the
   * next frame's advance, wherever it is by then (`fresh-clips`).
   */
  get fresh(): boolean {
    return this.sitsOutNext;
  }

  set fresh(fresh: boolean) {
    this.sitsOutNext = fresh;
    if (fresh) {
      this.mayAdvance();
    }
  }

  /**
   * It is fresh, its first frame yet to be placed, and the clips that frame
   * places are to be with it, and those on theirs; what a goto places later,
   * or a script adds, plays on at once.
   */
  freshWithKids(): void {
    this.fresh = true;
    this.freshKids = true;
  }

  /**
   * What an AVM1 load puts in it, as Flash keeps the clip and replaces
   * what it shows: `timeline` of `library` in place of its own, its
   * children gone, before its first frame and playing. Telling of what it
   * showed going, its unload, is the caller's.
   */
  replaceTimeline(timeline: Timeline, library: Library): void {
    this.library.sounds?.stopStream(this);
    for (const child of [...this.children]) {
      this.removeChild(child);
    }

    this.depths.clear();
    this.held = [];
    this.timeline = timeline;
    this.library = library;
    this.drawing = null;
    this.currentFrame = 0;
    this.running = true;
    this.tailed = false;
    this.queuedGoto = null;
    this.invalidate(CONTENT);
    this.mayAdvance();
  }

  /** The frame it shows, 1 the first; 0 before its first frame is entered. */
  get currentFrame(): number {
    return this.frame;
  }

  set currentFrame(frame: number) {
    if (frame !== this.frame) {
      // One with a script due is marked.
      this.stillDue = this.scriptsDue && this.scriptDue;
      this.frame = frame;
      this.scriptLost = 0;
      this.scriptedFrame = 0;
      scriptWork.changes++;
      this.markDue();

      // A playing clip of frames still to go to advances, as does an AVM1 clip's tail (`advances`).
      this.mayAdvance();
    }
  }

  /** The scripts addFrameScript registered, by frame, 1 the first. */
  get frameScripts(): ReadonlyMap<number, avm2.Value> {
    return this.scripts;
  }

  /** Register `script` for frame `frame`, or, null, take the frame's away. */
  setFrameScript(frame: number, script: avm2.Value | null): void {
    if (script === null || script === undefined) {
      if (frame === this.frame && this.scriptDue) {
        this.stillDue = true;
      }

      this.scripts.delete(frame);
    } else {
      if (this.scripts === NO_SCRIPTS) {
        this.scripts = new Map();
      }

      this.scripts.set(frame, script);
      if (frame === this.frame && this.scriptedFrame !== frame) {
        this.markDue();
      }
    }

    scriptWork.changes++;
  }

  /** Whether a frame script is due: no round has been by its frame, which has one, or it is stillDue. */
  get scriptDue(): boolean {
    return this.scriptedFrame !== this.frame && (this.stillDue || this.scripts.has(this.frame));
  }

  /** Due again: the next round runs its frame's script, though it ran on this frame. */
  scriptAgain(): void {
    if (this.rewinding) {
      return;
    }

    this.scriptedFrame = 0;
    scriptWork.changes++;
    this.markDue();
  }

  /**
   * Whether a round of frame scripts would do something for it, its frame
   * not yet scripted: where a script is due (scriptDue), though the frame
   * have none now, as none is after a round; or where its children are being
   * made, as a round then keeps the frame for a script to come, or has the
   * clip lose it (`button-frame-order`). On any other frame without a script
   * a round would only note that it had been by, which nothing asks of such
   * a frame, and a script given to it marks the clip then (setFrameScript).
   */
  get wantsRound(): boolean {
    return this.stillDue || this.making || this.scripts.has(this.frame);
  }

  /** Marked for the rounds of frame scripts, its frame not yet scripted, if it wants one. */
  private markDue(): void {
    if (!this.scriptsDue && this.wantsRound) {
      markScriptsDue(this);
    }
  }

  /** Whether its constructor's super() is making its first frame's children. */
  get makingChildren(): boolean {
    return this.making;
  }

  set makingChildren(making: boolean) {
    if (making !== this.making) {
      this.making = making;
      scriptWork.changes++;
      // Nothing runs meanwhile where it has none to make.
      if (making && this.held.length > 0 && this.scriptedFrame !== this.frame) {
        this.markDue();
      }
    }
  }

  /** Placed by a timeline, not made by a script with `new`. */
  get timelineChild(): boolean {
    return this.placedByTimeline;
  }

  set timelineChild(placed: boolean) {
    if (placed !== this.placedByTimeline) {
      this.placedByTimeline = placed;
      scriptWork.changes++;
    }
  }

  /** Whether its playhead moves on; stopped, its stream stops, as in Flash and Ruffle. */
  get playing(): boolean {
    return this.running;
  }

  set playing(play: boolean) {
    this.running = play;
    if (!play && this.stream) {
      this.library.sounds?.stopStream(this);
    }

    if (play) {
      this.mayAdvance();
    }
  }

  /** A script's play(), or its goto that plays. */
  play(): void {
    this.playing = true;
    this.saysPlaying = this.totalFrames > 1;
  }

  /** A script's stop(), not its goto that stops. */
  stop(): void {
    this.playing = false;
    this.saysPlaying = false;
  }

  /** What scripts are told, which an AS3 clip's header may have wrong (Timeline.declared). */
  get totalFrames(): number {
    return this.timeline.declared ?? this.timeline.frameCount;
  }

  /**
   * Whether it is an AS3 script's own, of no symbol: it has no frames to be
   * on, its currentFrame 0 whatever its gotos, and runs no frame script
   * (`clips-playing`).
   */
  get plain(): boolean {
    return this.timeline === EMPTY_TIMELINE && !this.library.avm1;
  }

  /** The frame's sounds, where it has any and something plays them. */
  private frameSounds(frame: number): void {
    const timeline = this.timeline;
    if ((timeline.stream || timeline.sounds.size > 0) && this.library.sounds) {
      this.library.sounds.frame(this, frame);
    }
  }

  /**
   * First-frame children placed but not yet made alive: placed before the
   * clip's class constructor runs, made by Sprite's constructChildren in its
   * super(), as Flash has a constructor find them (`instantiation_on_enter_frame`).
   */
  private held: { display: DisplayObject; character: DisplayCharacter; library: Library }[] = [];

  /**
   * Run frame `frame`'s commands as the playhead reaches it: place, move and
   * remove the timeline's children. A place without the move flag at a depth
   * already taken is let be, as Flash lets it (`same-depth`).
   * A new child is made alive at once, or `later`: by the frame's construct
   * phase, after ENTER_FRAME, for a frame played on; by constructChildren,
   * held, for a clip's first frame.
   */
  private runFrame(frame: number, later: "frame" | "held" | null = null): void {
    this.library.avm1?.entered(this, frame);
    // Told once the frame's sounds started, as its clips' first frames come after them.
    const placed: [Library, DisplayObject][] = [];
    const timeline = this.timeline;
    const store = timeline.store;
    const places = store.places;
    for (let c = store.start(timeline, frame), end = store.end(timeline, frame); c < end; c++) {
      const kind = store.kinds[c];
      if (kind === REMOVE) {
        this.removeAtDepth(store.args[c]);
        continue;
      }

      if (kind === ACTIONS) {
        this.library.avm1?.actions(this, store.args[c]);
        continue;
      }

      const place = store.args[c];
      const depth = places.depth(place);
      const move = places.move(place);
      const id = places.character(place);
      const existing = this.depths.get(depth);
      if (!move && existing) {
        this.library.avm1?.occupied(depth);
        continue;
      }

      if (move && existing && id < 0) {
        existing.applyPlace(places, place);
        continue;
      }

      // A new character, or one that replaces what is at the depth.
      // Data is no display object: Flash places nothing for it.
      let character: Character | null | undefined = id < 0 ? null : this.library.characters.get(id);
      // Placed by class name alone, the class's symbol is placed, from the
      // SWF that bound it: a SWF of dialogs places buttons a library SWF
      // loaded into its domain binds (`placed-by-class`).
      let library = this.library;
      const className = id < 0 && !move ? places.className(place) : null;
      if (className !== null && !places.hasImage(place)) {
        const symbol = this.library.placedSymbol?.(className) ?? null;
        if (symbol) {
          character = symbol.character;
          library = symbol.library;
        }
      }

      if (!isDisplayCharacter(character)) {
        existing?.applyPlace(places, place);
        continue;
      }

      // With the move flag the child stays, another character or not; and
      // where there is none, the move places nothing (`rewind-first`).
      if (move) {
        if (existing) {
          swap(existing, character);
          existing.applyPlace(places, place);
        }

        continue;
      }

      const child = displayFor(character, library, places.hasImage(place));
      child.applyPlace(places, place);
      child.metaData = places.metaData(place);
      child.placeFrame = frame;
      this.library.avm1?.placing(child, places, place);
      this.placeAtDepth(child, depth);
      // Before its own first frame is placed, which the hook may do.
      if (later === "held" && this.freshKids && child instanceof MovieClip) {
        child.freshWithKids();
      }

      if (library.placed) {
        placed.push([library, child]);
      }

      if (later === "held" && library.construct) {
        this.held.push({ display: child, character, library });
      } else if (later === "frame" && library.constructLater) {
        library.constructLater(child, character);
      } else {
        construct(child, character, library);
      }
    }

    this.frameSounds(frame);
    for (const [library, child] of placed) {
      library.placed?.(child);
    }
  }

  /**
   * A goto's names, in the order its frames placed anew, as Flash makes an
   * object of each and names it, its first frame's too, then keeps only
   * what the jump leaves: Flash Player 32's projector numbered a forward
   * goto's children past a clip placed and removed between, and a rewind
   * past the frames' places of the children it kept. The child a place
   * made here is named; any other place's names are passed over.
   */
  private named(
    anew: { jump: Jump; place: number }[],
    places: Places,
    made: Map<Jump, DisplayObject>,
  ): void {
    const library = this.library;
    if (!library.placed) {
      return;
    }

    for (const { jump, place } of anew) {
      const child = made.get(jump);
      const id = places.character(place);
      if (child !== undefined) {
        library.placed(child);
      } else if (id >= 0) {
        library.passedOver?.(namesOf(library, id, places.name(place) !== null));
      }
    }
  }

  /**
   * On `frame` as a goto takes children off there. A listener of one of
   * them that sends another clip somewhere runs a cycle of frame scripts,
   * which finds none of a frame passed by due (`goto-listeners`), but where
   * the clip had one due as it left: that is then the script of the frame it
   * passes, and none is due after it (`goto-passes-due`). Going back, the
   * landing frame's waits for its children: Flash has them placed by then,
   * and runs it in that cycle.
   */
  private passFrame(frame: number, rewind: boolean): void {
    const due = !rewind && this.scriptDue;
    this.currentFrame = frame;
    this.rewinding = rewind;
    if (!due) {
      this.scriptedFrame = frame;
    }
  }

  /**
   * Jump to frame `frame`, as Flash does rather than by running the frames
   * between: the frames up to it (from the first, for a rewind) are
   * replayed into one jump per depth. On a rewind the children the timeline
   * placed after it go, but one at a depth the frames up to it end on a
   * place without the move flag at, which stays and takes the place; and
   * any child whose ratio is not the one the replayed frames give goes,
   * whenever it was placed. Each jump then changes the child still at its
   * depth, or makes one where the frames placed one anew, or where a
   * rewind ends on another character or ratio. The result is what playing
   * the frames would leave, except that a child placed before the frame and
   * untouched since keeps playing, and its identity; on a rewind a place
   * puts back what it leaves unsaid too, so it looks as it did when first
   * placed. A clip's own loop (`looping`) makes the children it places
   * alive in the frame's construct phase, as playing on does (`loop-ratio`);
   * a script's goto, at once. An AS3 clip's goto past its last frame shows
   * the tags after its last ShowFrame, and enters no frame (`past`).
   */
  gotoFrame(frame: number, looping = false): void {
    if (this.plain) {
      return;
    }

    const last = Math.max(1, this.lastPlayed);
    if (this.past && Math.max(1, frame) === last) {
      return;
    }

    const count = this.timeline.frameCount;
    const target = Math.max(1, Math.min(frame, count));
    const from = this.past ? count : this.currentFrame;
    const rewind = target < from;
    const avm1 = this.library.avm1;

    // A goto past the last frame reads its definitions without queueing its frame actions (adl).
    if (target !== from) {
      this.library.avm1?.skipped(this, rewind ? 1 : from + 1, target - (target === frame ? 1 : 0));
    }

    // A goto stops the stream, and the frame it lands on starts it again
    // if the clip plays, as Ruffle's run_goto has it; one to the frame it is
    // on is nothing to it, as Ruffle's goto_frame_now has it.
    if (this.stream && target !== from) {
      this.library.sounds?.stopStream(this);
    }

    const jumps = new Map<number, Jump>();
    // Each place anew the frames replay, in their order, for the names Flash gives them (named).
    const anew: { jump: Jump; place: number }[] = [];
    const timeline = this.timeline;
    const store = timeline.store;
    const places = store.places;
    // The jumps' places, folded together apart from the timeline's.
    const scratch = takeScratch(places);
    for (let f = (rewind ? 0 : from) + 1; f <= target; f++) {
      for (let c = store.start(timeline, f), end = store.end(timeline, f); c < end; c++) {
        const kind = store.kinds[c];
        if (kind === ACTIONS) {
          continue;
        }

        if (kind === REMOVE) {
          jumps.delete(store.args[c]);
          // Going forward, a removal between the frames takes effect, told of on the frame before
          // the one it is in, as if played there (`playhead-events`).
          if (!rewind) {
            if (!avm1) {
              this.passFrame(f - 1, false);
            }

            this.removeAtDepth(store.args[c]);
          }

          continue;
        }

        const place = store.args[c];
        const depth = places.depth(place);
        const move = places.move(place);
        const jump = jumps.get(depth) ?? {
          before: -1,
          place: -1,
          frame: f,
          placed: false,
        };

        // A rewind replays from an empty display list, so what the frames do
        // at a depth nothing has placed yet is known: a change does nothing,
        // and a place in a child's stead places anew.
        if (places.character(place) < 0) {
          if (jump.place >= 0) {
            scratch.merge(jump.place, places, place, !!avm1);
          } else if (!rewind) {
            if (jump.before >= 0) {
              scratch.merge(jump.before, places, place, !!avm1);
            } else {
              jump.before = scratch.copy(places, place);
            }
          }
        } else if (!move && (jump.place >= 0 || (!rewind && this.depths.has(depth)))) {
          // At a depth taken by then, as frame by frame: let be.
          continue;
        } else if (!move) {
          // Anew: the child starts from nothing, and from here.
          jump.before = -1;
          jump.place = scratch.copy(places, place);
          if (rewind) {
            scratch.firstPlaced(jump.place);
          }

          jump.frame = f;
          jump.placed = true;
          anew.push({ jump, place });
        } else if (jump.place >= 0) {
          scratch.merge(jump.place, places, place, !!avm1);
        } else if (!rewind && this.depths.has(depth)) {
          jump.place = scratch.copy(places, place);
          jump.frame = f;
        } else {
          // Another character with the move flag where nothing is: as frame
          // by frame, nothing is placed (`rewind-first`).
          continue;
        }

        jumps.set(depth, jump);
      }
    }

    // On a rewind, what the timeline placed after the target goes, but where
    // the frames replayed end on a place without the move flag: that child
    // stays and takes the place, as Flash keeps it (`same-depth` at the
    // loop, `rewind-first`), a clip its character and a shape the place's
    // (swap, `morph-shapes`), if it is the kind of object the place makes:
    // a shape where the place makes a clip, or a clip where it makes a
    // shape, goes, and the place makes it anew (`rewind-shape-clip`).
    // Replayed from the first frame, a depth the
    // frames left empty is empty. Whenever it was placed, a child whose
    // ratio is not the one the frames replayed give goes too, to be made
    // anew: authoring tools give each placement a ratio of its own, and
    // Flash takes another ratio for another object, of every kind
    // (`rewind-ratio`, `rewind-kinds`), where Ruffle compares it only for
    // children placed after the target, and for morphs. In render order, as
    // Ruffle removes.
    const kept = new Set<number>();
    if (rewind) {
      // It is on the frame already as what goes is told REMOVED, where going forward it still is
      // on the one before.
      if (!avm1) {
        this.passFrame(target, true);
      }

      for (const child of [...this.children]) {
        const depth = child.depth;
        if (depth === null) {
          continue;
        }

        // In AVM1, what is at a script's depths stays, a timeline's clip swapped there
        // too, and a script's clip at the timeline's goes (Ruffle's survives_rewind).
        if (avm1) {
          if (depth < 0 || depth >= AVM1_DEPTH_BIAS) {
            continue;
          }

          if (child.placeFrame <= 0) {
            this.removeAtDepth(depth);
            continue;
          }
        } else if (child.placeFrame <= 0) {
          continue;
        }

        const jump = jumps.get(depth);
        const id = jump && jump.place >= 0 ? scratch.character(jump.place) : -1;
        if (!jump || (jump.place >= 0 && scratch.ratio(jump.place) !== child.ratio)) {
          this.removeAtDepth(depth);
        } else if (
          child.placeFrame > target &&
          jump.placed &&
          madeAs(child, id < 0 ? undefined : this.library.characters.get(id)) &&
          // An AVM1 clip of another character goes, to be made anew (Ruffle's survives_rewind).
          !(
            this.library.avm1 &&
            child instanceof MovieClip &&
            child.character !== this.library.characters.get(id)
          )
        ) {
          kept.add(depth);
        } else if (child.placeFrame > target) {
          this.removeAtDepth(depth);
        }
      }
    }

    // On the frame before its children are made: one constructed now sees it there, as in Flash.
    const due = this.scriptDue;
    this.currentFrame = Math.min(target, last);
    if (this.rewinding) {
      this.rewinding = false;
      this.scriptAgain();
    }

    // Past its last frame it has none to run a script of, but where a script was due already, not
    // only a frame without one entered, the last's (`past-unscripted`).
    this.past = !avm1 && frame > last;
    if (this.past && !due) {
      this.scriptedFrame = this.currentFrame;
    }

    // Every child the jump places is placed before any is made alive, as
    // Flash places a goto's: a constructor finds the others placed, and a
    // button's early frame makes those after it alive before its
    // FRAME_CONSTRUCTED, which a parent's listener reads them in
    // (`goto-place-first`).
    const placed: { display: DisplayObject; character: DisplayCharacter }[] = [];
    const made = new Map<Jump, DisplayObject>();
    for (const [depth, jump] of jumps) {
      const existing = this.depths.get(depth);
      const place = jump.place;
      const id = place >= 0 ? scratch.character(place) : -1;
      if (existing && kept.has(depth) && place >= 0) {
        const character = id < 0 ? undefined : this.library.characters.get(id);
        replaceOnRewind(existing, character, scratch, place, this.library.avm1);
        continue;
      }

      if (existing && jump.before >= 0) {
        existing.applyPlace(scratch, jump.before);
      }

      if (place < 0) {
        continue;
      }

      const character = id < 0 ? null : this.library.characters.get(id);
      if (!isDisplayCharacter(character)) {
        existing?.applyPlace(scratch, place);
        continue;
      }

      // Forward, the child stays for a place with the move flag, whatever
      // character it names, as frame by frame; on a rewind it stays only
      // for its own character, and another, however the frames between went,
      // makes a new child (`place_object_replace_2`, and AVM1's
      // `goto_rewind_movieclip_replace`). But an AVM1 clip a script took
      // over, as swapDepths does both clips it moves, stays whatever its
      // character, under its own name and where the script left it
      // (`avm1-rewind-swapped`). Placed anew it is a new child.
      if (
        rewind &&
        existing instanceof MovieClip &&
        this.library.avm1 &&
        existing.transformed &&
        existing.character !== character
      ) {
        scratch.unnamed(place);
        existing.applyPlace(scratch, place);
        this.library.avm1.rewound(existing, scratch, place);
        continue;
      }

      const same = existing?.character === character;
      if (existing && rewind && same) {
        replaceOnRewind(existing, character, scratch, place, this.library.avm1);
        continue;
      }

      if (existing && !rewind && scratch.move(place)) {
        swap(existing, character);
        existing.applyPlace(scratch, place);
        continue;
      }

      const child = displayFor(character, this.library, scratch.hasImage(place));
      child.applyPlace(scratch, place);
      child.metaData = scratch.metaData(place);
      child.placeFrame = jump.frame;
      this.library.avm1?.placing(child, scratch, place);
      this.placeAtDepth(child, depth);
      made.set(jump, child);
      if (looping && this.library.constructLater) {
        this.library.constructLater(child, character);
      } else {
        placed.push({ display: child, character });
      }
    }

    giveScratch(scratch);
    // Named once all are placed, before any is made alive: their first frames' sounds then
    // come before the target frame's, as they did as each was made. A goto places this
    // timeline's own characters alone, no symbol by class name, so the library is its own.
    this.named(anew, places, made);
    if (this.library.constructPlaced) {
      this.library.constructPlaced(byDepth(placed));
    } else if (avm1 && target !== from) {
      // As playing would order them: the children placed before the frame
      // run their first frames, then the frame's places and actions in tag
      // order, a place's child its first frame, the actions queued (adl); a
      // frame past the last queues none (Ruffle's run_goto).
      const pending = new Map<DisplayObject, DisplayCharacter>();
      for (const { display, character } of placed) {
        if (display.placeFrame < target) {
          construct(display, character, this.library);
        } else {
          pending.set(display, character);
        }
      }

      if (target === frame) {
        avm1.entered(this, target);
        const timeline = this.timeline;
        const store = timeline.store;
        for (
          let c = store.start(timeline, target), end = store.end(timeline, target);
          c < end;
          c++
        ) {
          const kind = store.kinds[c];
          if (kind === ACTIONS) {
            avm1.actions(this, store.args[c]);
          } else if (kind === PLACE) {
            const child = this.depths.get(store.places.depth(store.args[c]));
            const character = child && pending.get(child);
            if (child && character) {
              pending.delete(child);
              construct(child, character, this.library);
            }
          }
        }
      }

      for (const [display, character] of pending) {
        construct(display, character, this.library);
      }
    } else {
      for (const { display, character } of placed) {
        construct(display, character, this.library);
      }
    }

    // The frame it lands on plays its sounds, unless it is the one it was on.
    if (target !== from) {
      this.frameSounds(target);
    }
  }

  /** The first frame, as a clip runs it when it is made, its children placed and made alive; once. */
  enterFirstFrame(): void {
    this.placeFirstFrame();
    // One at a time: a name this clip refuses throws, and ends its constructor here.
    const outer = this.makingChildren;
    this.makingChildren = true;
    byDepth(this.held);
    try {
      for (let next = this.held.shift(); next; next = this.held.shift()) {
        if (!next.display.object && next.display.parent === this) {
          construct(next.display, next.character, next.library);
        }
      }

      this.firstMade = true;
    } finally {
      this.makingChildren = outer;
      this.childless = !this.firstMade;
    }
  }

  /** Its AS3 constructor threw: before its super() made its children, it never has any made. */
  constructorThrew(): void {
    this.childless = !this.firstMade;
  }

  /** The first frame's children placed, to be made alive by enterFirstFrame; once. */
  placeFirstFrame(): void {
    if (this.currentFrame !== 0 || this.plain) {
      return;
    }

    this.currentFrame = 1;
    if (this.lastPlayed === 0) {
      // Of no ShowFrame, it is on no frame, and runs no script.
      this.scriptedFrame = 1;
    }

    this.runFrame(1, "held");
  }

  /**
   * Whether advance() would do anything now, read from it case by case:
   * sit out, an AVM1 clip's tail, the stream of a stopped one or one that
   * stays on its last frame, a frame or a loop.
   * What it reads changes through the setters that mark the clip
   * (markAdvanceDue) as it may come to be so, and a new timeline.
   */
  get advances(): boolean {
    if (this.sitsOutNext) {
      return true;
    }

    const timeline = this.timeline;
    const last = this.lastPlayed;
    if (!this.running) {
      return !!this.playingStream;
    }

    if (this.frame >= last && this.library.avm1 && !(timeline.loops && last > 1)) {
      return true;
    }

    if (last <= 1) {
      return !!this.playingStream;
    }

    return this.frame < last || timeline.loops || !!this.playingStream;
  }

  /** The frame it plays to before it loops or stays (Timeline.played). */
  get lastPlayed(): number {
    const total = this.timeline.frameCount;
    return Math.min(this.timeline.played ?? total, total);
  }

  /**
   * On to the next frame, if it plays and has one. From the last frame it
   * loops to the first as a goto, so what the first frame placed stays.
   * Its cases are `advances`', which must follow them, but for a clip that
   * waits for its stream: that one is asked each frame.
   */
  advance(): void {
    if (this.fresh) {
      this.fresh = false;
      return;
    }

    if (this.stream && this.playing && this.library.sounds?.waits(this)) {
      return;
    }

    // An AVM1 clip on its last frame that does not loop, one of a single
    // frame or without an End tag, stops there, and the DoAction tags
    // after its last ShowFrame run, once (Ruffle's determine_next_frame).
    const avm1 = this.library.avm1;
    const last = this.lastPlayed;
    if (avm1 && this.playing && this.currentFrame >= last && !(this.timeline.loops && last > 1)) {
      this.playing = false;
      for (const tag of this.tailed ? [] : (this.timeline.tail ?? [])) {
        avm1.actions(this, tag);
      }

      this.tailed = true;
      return;
    }

    if (!this.playing || last <= 1) {
      // A clip of one frame plays its stream for that frame only, as Ruffle stops it.
      if (this.stream) {
        this.library.sounds?.stopStream(this);
      }

      return;
    }

    // From the last frame its ShowFrame tags end, even with frames after it
    // by its header (Timeline.played).
    if (this.currentFrame >= last) {
      if (this.timeline.loops) {
        this.gotoFrame(1, true);
      } else if (this.stream) {
        // One that stays still plays, as adl's isPlaying has it, but its
        // stream stops, as a stopped clip's does (unmeasured: adl's harness
        // has no sound).
        this.library.sounds?.stopStream(this);
      }

      return;
    }

    const from = this.currentFrame;
    const frame = from + 1;
    if (avm1) {
      this.currentFrame = frame;
      this.runFrame(frame, "frame");
      return;
    }

    // Flash is still on the frame before as the frame's tags run: a listener of a child they take
    // off finds it there, and its goto starts from there. One that sent the clip on has it stay;
    // one that sent it back has it play on to this frame all the same (`playhead-events`).
    try {
      this.runFrame(frame, "frame");
    } finally {
      if (this.currentFrame === from) {
        this.currentFrame = frame;
      }
    }

    if (this.currentFrame < from) {
      this.gotoFrame(frame, true);
    }
  }
}

/**
 * What a frame placed in its children's order, sorted in place: Flash makes
 * them alive by depth, whatever the order of their tags (`playhead-events`).
 */
function byDepth<T extends { display: DisplayObject }>(placed: T[]): T[] {
  for (let i = 1; i < placed.length; i++) {
    if ((placed[i - 1].display.depth ?? 0) > (placed[i].display.depth ?? 0)) {
      return placed.sort((a, b) => (a.display.depth ?? 0) - (b.display.depth ?? 0));
    }
  }

  return placed;
}

/**
 * How many names placing `id` takes: its own, where the place names it
 * none, and its first frame's, a clip's children's as they are placed.
 */
function namesOf(importer: Library, id: number, named: boolean, depth = 0): number {
  const character = importer.characters.get(id);
  if (!isDisplayCharacter(character)) {
    return 0;
  }

  // An imported sprite's first frame places its own SWF's characters.
  const library = importer.origins?.get(character) ?? importer;
  let count = named ? 0 : 1;
  if (character.type === "sprite" && depth < 64) {
    // What its first frame places, as runFrame places it: one place at a depth, until removed,
    // a symbol by class name the library's that bound it.
    const taken = new Set<number>();
    const timeline = character.timeline;
    const store = timeline.store;
    const places = store.places;
    for (let c = store.start(timeline, 1), end = store.end(timeline, 1); c < end; c++) {
      const kind = store.kinds[c];
      const place = store.args[c];
      if (kind === REMOVE) {
        taken.delete(place);
      } else if (kind === PLACE && !places.move(place) && !taken.has(places.depth(place))) {
        const id = places.character(place);
        const className = id < 0 && !places.hasImage(place) ? places.className(place) : null;
        const symbol = className !== null ? (library.placedSymbol?.(className) ?? null) : null;
        const from = symbol?.library ?? library;
        const placed = symbol?.character.id ?? id;
        if (placed >= 0 && isDisplayCharacter(from.characters.get(placed))) {
          taken.add(places.depth(place));
          count += namesOf(from, placed, places.name(place) !== null, depth + 1);
        }
      }
    }
  }

  return count;
}

/** The timeline depth AVM1's depths count from: a script's depths are from it, the timeline's below it. */
const AVM1_DEPTH_BIAS = 16384;

/** A timeline of one empty frame: a clip a script makes. */
export const EMPTY_TIMELINE: Timeline = {
  store: EMPTY_STORE,
  first: 0,
  frameCount: 1,
  labels: [],
  gotoLabels: [],
  frameLabels: new Map(),
  scenes: [{ name: "", frame: 1 }],
  sounds: new Map(),
  stream: null,
  loops: true,
};
