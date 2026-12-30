// The AVM1 objects of the display list: a clip, a button, a text field or a
// named video given its face, the object scripts see, as it is made
// (docs/avm1.md, "Hosting AVM1 objects"). A clip then has the clip actions
// of its place, and its initialize events and its construction are queued,
// as Ruffle's (https://github.com/ruffle-rs/ruffle)
// construct_as_avm1_object has it: MIT OR Apache-2.0, Copyright (c)
// 2018-2022 Ruffle LLC and Ruffle contributors.
import { ClipEvent } from "@swf2es/format";
import { avm1 } from "@swf2es/runtime";
import {
  ButtonObject,
  type DisplayObject,
  MovieClip,
  TextObject,
  VideoObject,
} from "../display/display.js";
import type { Places } from "../display/places.js";
import type { Library } from "../display/timeline.js";
import type { Avm1 } from "./avm1.js";
import type { Builtins } from "./builtins.js";
import { ClipNative, NO_SCROLL, nativeOf } from "./clip-native.js";
import { constructBlocks } from "./clips.js";
import { ON_CONSTRUCT } from "./handlers.js";
import { BLOCK, CONSTRUCT, CONSTRUCTION, HALT, INITIALIZE, Queued } from "./queue.js";
import { type Avm1Swf, handlersOf, NO_HANDLERS, stopOf } from "./swf.js";

/**
 * A place's clip actions and the events of those Flash cannot read
 * (Place.actions and corrupt), with the SWF whose timeline has the place:
 * an imported clip's is the importer's, not the clip's own.
 */
interface ClipActions {
  swf: Avm1Swf;
  actions: number[] | null;
  corrupt: number;
}

/** From this version of its SWF on, a clip made with one a script attaches sits out a frame (PlayingClips.wait). */
const WAITS_VERSION = 10;

/** What makes the AVM1 objects of a movie's display list. */
export class Faces {
  /** The clip actions of clips being placed, by their places, until they are made. */
  private readonly places = new WeakMap<MovieClip, ClipActions>();
  /** What names the next object without a name of its own: instance1, instance2... */
  private instances = 0;

  constructor(private readonly movie: Avm1) {}

  /** What a placement in `swf`'s timelines tells: the clip actions of its place, which `made` takes. */
  placing(swf: Avm1Swf): NonNullable<Library["avm1"]>["placing"] {
    const noActions: ClipActions = { swf, actions: null, corrupt: 0 };
    return (display, places, place) => {
      // Only a clip's is read, as it is made: a shape's would wait for the collector.
      if (display instanceof MovieClip) {
        const actions = places.actions(place);
        const corrupt = places.corrupt(place);
        this.places.set(
          display,
          actions === null && corrupt === 0 ? noActions : { swf, actions, corrupt },
        );
      }
    };
  }

  /**
   * A display object made alive: its AS2 face, and a clip among those that
   * play, with the clip actions of its place, its initialize events and its
   * construction queued where the timeline placed it.
   */
  made(d: DisplayObject): void {
    if (d.avm1 !== null) {
      return;
    }

    const { movie } = this;
    // Shapes, morphs, bitmaps and static text have none: a script reaches their parent by their name.
    const clip = d instanceof MovieClip;
    if (
      !clip &&
      !(d instanceof ButtonObject) &&
      !(d instanceof TextObject) &&
      !(d instanceof VideoObject && d.name !== "")
    ) {
      return;
    }

    // Flash assigns names to clips, buttons and text fields. An unnamed video
    // has no script object (adl and the corpus's place_and_lookup).
    if (d.name === "" && movie.levels.levelOf(d) === null) {
      d.rename(`instance${++this.instances}`);
    }

    const set = this.builtinsMaking(d);
    // A registered class's prototype comes as it is constructed: its initialize
    // events see MovieClip's (adl; Ruffle gives the class's at once).
    const face = new avm1.Avm1Object(
      clip
        ? set.clipPrototype()
        : d instanceof ButtonObject
          ? set.buttonPrototype()
          : d instanceof TextObject
            ? set.fieldPrototype()
            : set.videoPrototype(),
    );
    const native = new ClipNative(movie, d);
    face.display = native;
    d.avm1 = face;
    // A test's hook on the path that leads here now finds it (hooks.ts).
    d.parent?.names?.changed?.(d.name);
    if (d instanceof TextObject) {
      movie.fields.made(d, face, set);
    }

    movie.bindings.retry(d);

    if (!clip) {
      if (d instanceof ButtonObject) {
        movie.handlers.button(d);
      }

      return;
    }

    movie.clips.add(d);
    // The SWF that places or makes it, whose clip actions it runs.
    native.swf = movie.swfOf(d);
    const place = this.places.get(d);
    const source = movie.scriptClips.handed.get(d);
    if (place !== undefined) {
      this.places.delete(d);
      native.swf = place.swf;
      native.corrupt = place.corrupt;
      native.handlers = handlersOf(place.actions, native.swf);
      this.corruptPlace(d, place.corrupt);
    } else if (source !== undefined) {
      movie.scriptClips.handed.delete(d);
      native.swf = source.swf;
      native.corrupt = source.corrupt;
      native.handlers = source.handlers;
    }

    // Without clip actions it has no load on its first frame, only its class's once
    // constructed (ScriptClips.constructed), until a load fills it (Flash Player 32 and adl).
    native.loaded = !native.acts;

    // Its initialize events wait for the queue's first pass, before its children's.
    for (const h of native.handlers ?? NO_HANDLERS) {
      if (h.events & ClipEvent.initialize) {
        movie.queue.enqueue(INITIALIZE, new Queued(BLOCK, d, native.swf, h.block));
      }
    }

    // What a clip a script makes has in its first frame is made with it (ScriptClips.scriptPlace).
    const { scripted } = movie.scriptClips;
    if (scripted !== null && d !== scripted && movie.swfOf(d).version >= WAITS_VERSION) {
      movie.clips.wait(d);
    }

    // Placed by a timeline, its class's constructor and its construct events wait too;
    // a script constructs what it makes itself, and a level's root nothing does, not even
    // for MovieClip.prototype's onConstruct (Flash Player 32).
    if (d === movie.scriptClips.scripted || movie.levels.levelOf(d) !== null) {
      return;
    }

    // Its class is the one registered as it is constructed: a first frame's
    // DoInitAction blocks run after its places are made, before the queue.
    const { version } = movie.swfOf(d);
    if (
      this.exported(d) ||
      constructBlocks(native).length > 0 ||
      (version > 5 && movie.handlers.has(d, ON_CONSTRUCT))
    ) {
      movie.queue.enqueue(CONSTRUCT, new Queued(CONSTRUCTION, d));
    }
  }

  /**
   * A rewind kept `d`, which record `place` of `places` has placed again.
   * Before SWF 9 it loses what a script gave it of what Flash Player 8
   * brought, though a script has moved it and its matrix and colours stay:
   * its blend mode, filters, cacheAsBitmap and opaque background are the
   * place's, and a scrollRect goes (Flash Player 32).
   */
  rewound(d: DisplayObject, places: Places, place: number): void {
    const { movie } = this;
    const native = nativeOf(d);
    if (native === null || movie.swfOf(d).version >= 9) {
      return;
    }

    if (d.transformed) {
      d.applyRare(places, place, false);
    }

    native.scrollRect = NO_SCROLL;
    if (d.scrollRect !== null) {
      d.scrollRect = null;
      movie.scrollsSet.add(d);
    }
  }

  /**
   * The builtins `d` is made of: those of the SWF it is in, whoever makes
   * it, but for a field createTextField makes in a SWF, which has those of
   * SWF 7 on where the main SWF has them too (Flash Player 32).
   */
  private builtinsMaking(d: DisplayObject): Builtins {
    const { movie } = this;
    if (movie.sets.length === 1) {
      return movie.sets[0];
    }

    const swf = movie.swfOf(d);
    const created = d instanceof TextObject && d.character === null && swf.version > 0;
    return movie.builtinsOf(created && movie.main.late ? movie.main : swf);
  }

  /** Whether `d`'s character has an export name, which a class may be registered by. */
  private exported(d: DisplayObject): boolean {
    const id = d.character?.id;
    return id !== undefined && this.movie.swfOf(d).exportNames.has(id);
  }

  /**
   * A place in a sprite whose clip actions Flash cannot read: the SWF stops
   * as it places the clip for load and initialize, after the frame's
   * initializations for construct, at the next frame for enterFrame. A
   * root's place stops it as the root enters the frame (Events.entered).
   */
  private corruptPlace(d: DisplayObject, events: number): void {
    const { movie } = this;
    if (events === 0 || d.parent === movie.root) {
      return;
    }

    switch (stopOf(events)) {
      case "place":
        movie.halted = true;
        break;
      case "construct":
        movie.queue.enqueue(CONSTRUCT, new Queued(HALT, d));
        break;
      case "enterFrame":
        movie.frames.stopNext();
        break;
    }
  }
}
