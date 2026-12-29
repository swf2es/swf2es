// What a clip queues as it enters a frame or an event comes to it
// (docs/avm1.md, "The frame"): the DoAction blocks of the frame, the
// #initclip of a root's frame, and an event's clip actions and AS2 method,
// as Ruffle's (https://github.com/ruffle-rs/ruffle)
// MovieClip::event_dispatch has them: MIT OR Apache-2.0, Copyright (c)
// 2018-2022 Ruffle LLC and Ruffle contributors.
import { ClipEvent } from "@swf2es/format";
import type { DisplayObject, MovieClip } from "../display/display.js";
import type { Avm1 } from "./avm1.js";
import { nativeOf } from "./clip-native.js";
import { METHODS } from "./handlers.js";
import {
  BLOCK,
  CONSTRUCT,
  FRAME,
  HALT,
  INIT,
  INITIALIZE,
  METHOD,
  NORMAL,
  Queued,
} from "./queue.js";
import { type Avm1Swf, NO_HANDLERS, type RootFrame } from "./swf.js";

/** The frames a movie's clips enter and the events that come to them. */
export class Events {
  /** How many entries there have been: a clip's of a frame, and a load's that filled one. */
  private entries = 0;

  constructor(private readonly movie: Avm1) {}

  /** A clip entered a frame: its load on its first; the root's frames have their exports, inits, limits and stops. */
  entered(clip: MovieClip, frame: number): void {
    const { movie } = this;
    this.newEntry(clip);
    const native = nativeOf(clip);
    if (native !== null && !native.loaded) {
      native.loaded = true;
      // The main movie's root gets its load once its first frame's actions run (`startScripts`).
      if (clip !== movie.root) {
        this.dispatch(clip, ClipEvent.load);
      }
    }

    const swf = movie.swfOf(clip);
    if (clip !== swf.root) {
      return;
    }

    const actions = swf.frames.get(frame);
    if (actions === undefined) {
      return;
    }

    if (actions.stop === "place") {
      movie.halted = true;
      return;
    }

    if (actions.limits !== null) {
      [movie.rt.maxRecursion, movie.rt.scriptTimeout] = actions.limits;
    }

    this.frameDefinitions(clip, swf, frame);

    if (actions.stop === "construct") {
      movie.queue.enqueue(CONSTRUCT, new Queued(HALT, clip));
    }

    if (actions.stop === "enterFrame") {
      movie.frames.stopNext();
    }
  }

  /** What `clip` queues from now on is of another entry than what it queued before. */
  newEntry(clip: MovieClip): void {
    clip.avm1Entry = ++this.entries;
  }

  /** A goto took `clip` past the frames from `first` to `last`, whose tags it does not play. */
  skipped(clip: MovieClip, first: number, last: number): void {
    const swf = this.movie.swfOf(clip);
    if (clip === swf.root) {
      for (let frame = first; frame <= last; frame++) {
        this.frameDefinitions(clip, swf, frame);
      }
    }
  }

  /** A skipped root frame still registers its exports and queues its #initclip (adl). */
  private frameDefinitions(clip: MovieClip, swf: Avm1Swf, frame: number): void {
    const actions = swf.frames.get(frame);
    if (actions !== undefined) {
      swf.name(actions);
      this.queueInits(clip, swf, actions);
    }
  }

  /** A root frame's #initclip queued on `clip`, each sprite's once. */
  queueInits(clip: MovieClip, swf: Avm1Swf, { inits }: RootFrame): void {
    for (const { sprite, block } of inits) {
      if (!swf.initialized.has(sprite)) {
        swf.initialized.add(sprite);
        this.movie.queue.enqueue(INIT, new Queued(BLOCK, clip, swf, block));
      }
    }
  }

  /** A DoAction tag a clip's frame reached: its blocks wait for the queue. */
  queueTag(clip: MovieClip, tag: number): void {
    this.movie.queue.enqueue(
      NORMAL,
      new Queued(FRAME, clip, this.movie.swfOf(clip), tag, clip.avm1Entry),
    );
  }

  /**
   * An event of `clip`'s: from SWF 5 its clip actions for it queued, an
   * initialize's among the initializations, and from SWF 6 the AS2
   * method it calls after them. One whose place's clip actions Flash
   * cannot read stops the SWF instead.
   */
  dispatch(clip: MovieClip, event: number, methods = true): void {
    const native = nativeOf(clip);
    // Its clip actions are the SWF's that placed it, whatever a load put in it since.
    if (native === null || (native.swf ?? this.movie.swfOf(clip)).version < 5) {
      return;
    }

    if (native.corrupt & event) {
      this.movie.halted = true;
      return;
    }

    const unload = event === ClipEvent.unload;
    for (const h of native.handlers ?? NO_HANDLERS) {
      if (h.events & event) {
        this.movie.queue.enqueue(
          event === ClipEvent.initialize ? INITIALIZE : NORMAL,
          new Queued(BLOCK, clip, native.swf, h.block, 0, unload),
        );
      }
    }

    if (methods) {
      this.method(clip, event, unload);
    }
  }

  /**
   * The version that decides whether a clip's AS2 event methods run: the
   * SWF it shows (Ruffle's movie version), but where a load left an image,
   * the error state or nothing, which have none, the SWF that made it.
   */
  methodVersion(clip: DisplayObject): number {
    const shown = this.movie.swfOf(clip);
    const made = nativeOf(clip)?.swf ?? null;
    return shown.library === null && made !== null ? made.version : shown.version;
  }

  /**
   * From SWF 6, the AS2 method of `event` on `clip`'s object, queued where
   * the clip has one as the event comes: one that an earlier clip's gives
   * it first runs at the next event, while one put in another's place runs
   * at once, a prototype's in the place of its own deleted among them. The
   * load of a movie, a loaded one's too, or of a clip with clip actions is
   * looked up as it runs instead, by its version's case (Flash Player 32).
   */
  method(clip: DisplayObject, event: number, unload: boolean): void {
    const asked = METHODS.get(event);
    if (
      asked !== undefined &&
      this.methodVersion(clip) >= 6 &&
      (event === ClipEvent.load || this.movie.handlers.has(clip, asked))
    ) {
      this.movie.queue.enqueue(
        NORMAL,
        new Queued(METHOD, clip, null, 0, 0, unload, asked.names[0]),
      );
    }
  }

  /** A clip's enterFrame, which most have nothing for. */
  enterFrame(clip: MovieClip): void {
    if (this.movie.handlers.entersFrame(clip)) {
      this.dispatch(clip, ClipEvent.enterFrame);
    }
  }
}
