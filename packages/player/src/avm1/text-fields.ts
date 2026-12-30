// The AVM1 objects of a movie's text fields as they are made, and the
// onScroller of those that scrolled, told once a frame.
import { avm1 } from "@swf2es/runtime";
import { scrollMoved, type TextObject } from "../display/display.js";
import type { Avm1 } from "./avm1.js";
import type { Builtins } from "./builtins.js";

/** The text fields of a movie. */
export class TextFields {
  /** Those whose scroll a script, new text or a caret may have moved since the frame began. */
  private readonly scrolled = new Set<TextObject>();
  private readonly scrollTold = (field: TextObject) => {
    this.scrolled.add(field);
  };

  constructor(private readonly movie: Avm1) {}

  /**
   * A text field's AVM1 object made: a listener of its own, the first, so
   * that its onChanged and onScroller come before the others'. A constructor
   * a script put in TextField's place runs for a field of a script's, which
   * then has no listeners but the prototype's (Flash Player 32).
   */
  made(field: TextObject, face: avm1.Avm1Object, set: Builtins): void {
    const { movie } = this;
    movie.bindings.made(field);
    field.scrollTold = this.scrollTold;
    // A timeline's field tells only what moves from the text it was placed with.
    if (field.definition && field.model.text !== "") {
      field.toldScroll = field.scrollState();
    }

    const { realm } = set;
    const { version } = movie.swfOf(field);
    const constr = realm.global.exact("TextField")?.value;
    if (
      field === movie.scriptClips.scripted &&
      constr instanceof avm1.Avm1Function &&
      constr !== set.textField.constr
    ) {
      avm1.invoke(constr, face, [], version);
      return;
    }

    // A SWF 5 field hears none of its own changes or scrolls in Flash.
    avm1.ownListeners(face, realm, avm1.broadcastVersion(movie.version), version >= 6);
  }

  /**
   * Once a frame's scripts have run, before the next frame's, each field
   * whose scrollV, maxScrollV, scrollH or maxScrollH moved since its
   * onScroller last came calls it, once, with its listeners (adl), and what
   * that queues runs.
   */
  tellScrollers(): void {
    if (this.scrolled.size === 0) {
      return;
    }

    const fields = [...this.scrolled];
    this.scrolled.clear();
    for (const field of fields) {
      const now = field.scrollState();
      if (!scrollMoved(now, field.toldScroll)) {
        continue;
      }

      field.toldScroll = now;
      if (field.avm1 && !this.movie.removed(field)) {
        this.movie.callbacks.broadcast(field.avm1, "onScroller", [field.avm1]);
      }
    }

    this.movie.queue.run();
  }
}
