// What timelines place made alive: a placed child's AS3 object, of the
// class SymbolClass binds its character to, constructed with the display
// object as its other face, in the frame's construct phase, as a goto
// places it, or once the frame script that asked for the goto returns;
// and the hooks a library calls as its timeline places and removes.

import type { Swf } from "@swf2es/format";
import { avm2 } from "@swf2es/runtime";
import {
  BitmapObject,
  ButtonObject,
  Container,
  type DisplayObject,
  MovieClip,
  takeSerial,
} from "../display/display.js";
import { type DisplayCharacter, type Library, libraryOf } from "../display/timeline.js";
import type { Scripting } from "../scripting.js";

type AsObject = avm2.AsObject;

/** AS3 classes placed children are instances of when SymbolClass binds none. */
const DEFAULT_CLASS = {
  shape: "flash.display::Shape",
  morph: "flash.display::MorphShape",
  sprite: "flash.display::MovieClip",
  button: "flash.display::SimpleButton",
  bitmap: "flash.display::Bitmap",
  text: "flash.text::TextField",
  static: "flash.text::StaticText",
  video: "flash.media::Video",
};

/** SymbolClass: bind the SWF's characters to their classes, in its library, and the library to this. */
export function bindLibrary(s: Scripting, swf: Swf, library: Library): void {
  s.symbols.bind(swf, library);

  library.construct = (display, character) => s.construct(display, character, library);
  library.uncaught = (error) => s.reportUncaught(error, library);
  library.constructLater = (display, character) => {
    // Its class is ready as the frame plays, its script run, as the frame's
    // tags have it in Flash; only the instance waits (`delayed_symbolclass`).
    const own = libraryOf(character, library);
    boundClass(s, own, character.id, own.domain ?? null);

    s.toConstruct.push({ display, character, library: own });
  };
  library.constructPlaced = (placed) => {
    const goto = { placed, library };
    // Before version 10, what another frame script's goto places is made
    // once that script returns, as adl has it (`late-scripts-9`).
    if (s.inFrameScript !== null && (library.version ?? 10) <= 9) {
      s.scriptPlaced.push(goto);
      return;
    }

    // With what other clips' frames placed and is not made yet: Flash walks the display list
    // once for all of it, not the goto's own first (`child-errors`).
    if (placed.length > 0 && s.toConstruct.length > 0) {
      for (const { display, character } of placed.splice(0)) {
        s.toConstruct.push({ display, character, library });
      }

      constructPending(s);
      return;
    }

    s.placing.push(goto);
    try {
      constructGoto(s, goto);
    } finally {
      s.placing.splice(s.placing.indexOf(goto), 1);
    }
  };
  // Flash names what a timeline places as it places it, before any
  // constructor runs, a field's initializer's among them, and what a
  // clip's first frame places, depth first: instance1, instance2, ... in
  // that order, the named ones taking none: a clip has its own first
  // frame placed then, as Flash Player 32 numbered them.
  library.placed = (display) => {
    if (display.name === "") {
      display.name = `instance${++s.instances}`;
    }

    if (display instanceof MovieClip) {
      display.timelineChild = true;
      display.madeAt = takeSerial();
      display.placeFirstFrame();
    }
  };
  library.passedOver = (count) => {
    s.instances += count;
  };
  library.removing = (display, byTimeline) => s.lifecycle.removing(display, byTimeline);
  library.placedSymbol = (className) =>
    s.symbols.placedSymbol(className, library.domain ?? s.mainDomain);
  library.classFont = (className) => s.symbols.classFont(className, library.domain ?? s.mainDomain);
  library.sounds = s.timelineSounds;
}

/**
 * The class SymbolClass binds `id` to, or null for none. For one that is
 * not defined, or whose script's initializer throws, Flash traces the
 * error, dispatches no event, and has the symbol of no class from then on.
 */
function boundClass(
  s: Scripting,
  library: Library,
  id: number,
  domain: avm2.Domain | null,
): AsObject | null {
  const name = library.classes.get(id);
  if (name === undefined) {
    return null;
  }

  try {
    const cls = s.rt.classNamed(name, domain) as AsObject | null | undefined;
    // None: its script threw before, and runs again, as for getDefinition; still none while
    // that script runs, where this is asked from within it.
    return cls ?? (s.rt.definitionNamed(name, domain ?? s.rt.root, null) as AsObject | null);
  } catch (error) {
    library.classes.delete(id);
    s.uncaughtErrors.hostAlone(error);
    return null;
  }
}

/** The class a timeline's `character` is made as: its own, else its type's. */
function classOf(s: Scripting, library: Library, character: DisplayCharacter): AsObject {
  const domain = library.domain ?? null;
  return (
    boundClass(s, library, character.id, domain) ??
    s.rt.classNamed(DEFAULT_CLASS[character.type], domain)
  );
}

/**
 * The AS3 object of a timeline child the player just made: an instance
 * of the class SymbolClass binds its character to, else of MovieClip or
 * Shape, constructed with `display` as its other face. A clip's first
 * frame is entered by Sprite's constructChildren on the way.
 *
 * A constructor that throws is told here, and false returned: the child
 * stays as far as it got, without its events or its property, and what
 * made it goes on, a parent's constructor or a frame. Only a property its
 * parent refuses is thrown, which does end that parent's constructor, in
 * Flash too (`child-errors`).
 */
export function constructChild(
  s: Scripting,
  display: DisplayObject,
  character: DisplayCharacter,
  timeline: Library,
): boolean {
  // An imported character is its own SWF's: its class is bound by its id
  // there, and its states are of that SWF's characters.
  const library = libraryOf(character, timeline);
  // Flash exposes placed metadata only after the child's constructor returns.
  const bytes = display.metaData;
  display.metaData = null;
  const metaData = bytes === null ? null : readMetaData(s, bytes);

  // Its first frame's children are there before its constructor runs, made alive in its
  // super(), and named after it, as what a button's states hold is (library.placed).
  if (display instanceof MovieClip) {
    if (display.name === "") {
      display.name = `instance${++s.instances}`;
    }

    display.timelineChild = true;
    display.placeFirstFrame();
  }

  // A clip whose super() makes its first frame's children has the property of each, wherever a
  // constructor or a listener moved the child meanwhile; one a later frame or a goto placed gives
  // it to the parent it has by then (`first-frame-moved`).
  const holder = display.parent;
  const maker = holder instanceof MovieClip && holder.makingChildren ? holder : null;
  // Flash gives the parent a property of the child's instance name, which
  // a sealed class without it refuses: ReferenceError #1056, as Flash.
  const named = (object: avm2.AsObject) => {
    const parent = (maker ?? display.parent)?.object;
    if (parent && display.timelineNamed) {
      s.rt.setProperty(parent, avm2.qname(avm2.publicNs, display.name), object);
    }
  };
  // A button's states are made before its constructor runs, as Flash has
  // them; in a SWF after 9, one whose up state has a clip has a frame run
  // then too: the frame scripts due on the display list, the orphans and
  // what scripts made, the button's states up, over, down, hit among them
  // (`button-frame-order`, Ruffle's frame_script_button_order). Its parent
  // has its property by then, as scripts there find it (`simplebutton_symbolclass`).
  if (display instanceof ButtonObject && character.type === "button") {
    // Named before its states, as Flash names an object when it is made.
    if (display.name === "") {
      display.name = `instance${++s.instances}`;
    }

    s.makeButtonStates(display, character, library);
    if ((library.version ?? 10) > 9 && hasClip(display.upState)) {
      const cls = classOf(s, library, character);
      s.pending = display;
      let object: avm2.AsObject | null;
      try {
        object = s.rt.allocate(cls);
      } finally {
        s.pending = null;
      }

      // A name the parent refuses is thrown once the button is constructed, as another child's is.
      let refused: { error: unknown } | null = null;
      if (object) {
        try {
          named(object);
        } catch (error) {
          refused = { error };
        }
      }

      display.firstScripts = true;
      // What is placed and not yet alive is made first, as a frame's
      // construct phase makes it: the frame's other children, and those
      // of the gotos under way, which their parents' listeners look for.
      constructPending(s);
      for (const goto of [...s.placing]) {
        constructGoto(s, goto);
      }

      s.broadcast("frameConstructed");
      s.runFrameScripts(s.stage ?? display, display);
      s.broadcast("exitFrame");
      if (object) {
        try {
          s.rt.constructSuper(cls, object);
        } catch (error) {
          s.reportUncaught(error, timeline);
          return false;
        }

        if (bytes !== null) {
          object.$metaData = metaData;
        }

        if (refused) {
          throw refused.error;
        }

        s.lifecycle.added(display, true);
        return true;
      }
    }
  }

  const cls = classOf(s, library, character);
  let object: AsObject;
  try {
    object =
      character.type === "bitmap" && display instanceof BitmapObject
        ? constructBitmap(s, display, cls)
        : s.constructAs(display, cls);
    if (!display.object) {
      throw notDisplayed(s, cls);
    }
  } catch (error) {
    if (display instanceof MovieClip) {
      display.constructorThrew();
    }

    s.reportUncaught(error, timeline);
    return false;
  }

  if (bytes !== null) {
    object.$metaData = metaData;
  }

  s.lifecycle.added(display, true);
  // After its events, whose listeners do not find the property yet (`playhead-events`).
  named(object);
  return true;
}

/** Flash's refusal of a symbol's class that is no DisplayObject, once an instance of it was made. */
function notDisplayed(s: Scripting, cls: AsObject): unknown {
  return s.rt.error("TypeError", 2022, `${localName(cls)}$`);
}

/** A class's name without its package, as an error's text has it. */
function localName(cls: AsObject): string {
  return (cls.$it as { name: string }).name.replace(/^.*::/, "");
}

function readMetaData(s: Scripting, raw: Uint8Array): avm2.Value {
  const bytes = new avm2.Bytes(s.rt, {});
  bytes.write(raw);
  bytes.position = 0;

  return new avm2.Amf3Reader(s.rt, bytes).value();
}

/**
 * A bitmap a timeline placed: a Bitmap, or the Bitmap subclass bound to
 * it. A class extending BitmapData bound to it is its data's, made with
 * (1, 1) where PlaceObject3 has HasImage; without it Flash constructs
 * the class as a display object's and refuses it, TypeError 2022.
 */
function constructBitmap(s: Scripting, display: BitmapObject, cls: AsObject): AsObject {
  if (!extendsClass(cls, "flash.display::BitmapData")) {
    return s.constructAs(display, cls);
  }

  if (!display.hasImage) {
    s.rt.construct(cls);
    throw notDisplayed(s, cls);
  }

  const data = s.rt.construct(cls, 1, 1);
  return s.constructAs(display, s.rt.classNamed("flash.display::Bitmap"), data);
}

/** What gotos placed as a frame script ran, from `from` on, made alive now that it returned. */
export function constructScriptPlaced(s: Scripting, from: number): void {
  while (s.scriptPlaced.length > from) {
    const goto = s.scriptPlaced.splice(from, 1)[0];
    s.placing.push(goto);
    try {
      constructGoto(s, goto);
    } finally {
      s.placing.splice(s.placing.indexOf(goto), 1);
    }
  }
}

type Pending = Scripting["toConstruct"][number];

/** One of a container's children that is pending or, without a character, holds one that is. */
interface Listed {
  display: DisplayObject;
  character?: DisplayCharacter;
}

/** Whether `pending` are all one container's, in its children's order, as a clip's tags mostly have them. */
function inOrder(pending: readonly Pending[]): boolean {
  const parent = pending[0].display.parent;
  if (parent === null) {
    return false;
  }

  let last = parent.placeOf(pending[0].display);
  for (let i = 1; i < pending.length; i++) {
    const { display } = pending[i];
    if (display.parent !== parent) {
      return false;
    }

    const place = parent.placeOf(display);
    if (place < last) {
      return false;
    }

    last = place;
  }

  return true;
}

/**
 * `pending` in the display list's order, which Flash walks to make alive
 * what a tick's frames placed, however the clips advanced and their tags
 * came (`advance-order`, `playhead-events`); what is off the list after
 * it, the newest first. The walk goes only where one is.
 */
function inListOrder(s: Scripting, pending: Pending[]): void {
  if (inOrder(pending)) {
    return;
  }

  const under = new Map<DisplayObject, Listed[]>();
  const roots: Listed[] = [];
  /** The list `o` goes in, its parent's, itself put in its own parent's as it is made. */
  const siblingsOf = (o: DisplayObject): Listed[] => {
    const parent = o.parent;
    if (parent === null) {
      return roots;
    }

    let siblings = under.get(parent);
    if (siblings === undefined) {
      siblings = [];
      under.set(parent, siblings);
      siblingsOf(parent).push({ display: parent });
    }

    return siblings;
  };

  // A clip's own come in a row.
  let siblings = siblingsOf(pending[0].display);
  for (let i = 0; i < pending.length; i++) {
    const { display } = pending[i];
    if (i > 0 && display.parent !== pending[i - 1].display.parent) {
      siblings = siblingsOf(display);
    }

    siblings.push(pending[i]);
  }

  let count = 0;
  const visit = (listed: Listed[]) => {
    for (const one of listed) {
      if (one.character !== undefined) {
        pending[count++] = one as Pending;
        continue;
      }

      const children = under.get(one.display) as Listed[];
      (one.display as Container).sortByPlace(children);
      visit(children);
    }
  };
  roots.sort(({ display: a }, { display: b }) =>
    a === s.stage ? -1 : b === s.stage ? 1 : b.serial - a.serial,
  );
  visit(roots);
}

/**
 * Whether what a frame placed is made alive: still in a parent, and that
 * no clip whose own constructor never made its first frame's children,
 * for which Flash makes none later either (`child-errors`).
 */
function awaited(display: DisplayObject): boolean {
  const parent = display.parent;
  return !display.object && parent !== null && !(parent instanceof MovieClip && parent.childless);
}

/**
 * The construct phase: what the frames placed is made alive after
 * ENTER_FRAME, before frameConstructed, or as a goto's cycle begins;
 * until then a script finds it in numChildren but getChildAt gives null
 * (`instantiation_on_enter_frame`). One taken off since is never made,
 * and one at a time: one whose constructor throws, or whose name its
 * parent refuses, is reported, and the rest are still made.
 */
export function constructPending(s: Scripting): void {
  if (s.toConstruct.length > 1) {
    inListOrder(s, s.toConstruct);
  }

  for (let next = s.toConstruct.shift(); next; next = s.toConstruct.shift()) {
    if (awaited(next.display)) {
      try {
        s.construct(next.display, next.character, next.library);
      } catch (error) {
        s.reportUncaught(error, next.library);
      }
    }
  }
}

/**
 * The children a goto placed made alive, in order, each once: taken off
 * the list as it is made, so that a button's early frame among them that
 * makes the rest first leaves none to make again. One that fails is
 * reported, and the rest are still made, as in the construct phase.
 */
function constructGoto(s: Scripting, goto: (typeof s.placing)[number]): void {
  for (let next = goto.placed.shift(); next; next = goto.placed.shift()) {
    if (!awaited(next.display)) {
      continue;
    }

    try {
      s.construct(next.display, next.character, goto.library);
    } catch (error) {
      s.reportUncaught(error, goto.library);
    }
  }
}

/**
 * The class a SWF's root is made as: its document class, linked, which
 * runs its script, or MovieClip for none. One that is no Sprite cannot be
 * a root: Flash Player 32's projectors, release and debug, run its script
 * and then trace TypeError #2023 with the class's local name, call no
 * constructor, dispatch no UncaughtErrorEvent, and stop, a SWF a Loader
 * loads as the main one (measured). So the error is the host's alone, the
 * movie halts, and null is returned. One that is not there, or whose
 * initializer throws, leaves the root a MovieClip that plays, as any
 * symbol's does (boundClass).
 */
export function rootClass(s: Scripting, library: Library, domain: avm2.Domain): AsObject | null {
  const cls = boundClass(s, library, 0, domain);
  if (cls === null) {
    return s.rt.classNamed("flash.display::MovieClip", domain);
  }

  if (extendsClass(cls, "flash.display::Sprite")) {
    return cls;
  }

  s.halt();
  s.tellHost(s.rt.error("TypeError", 2023, `${localName(cls)}$`));
  return null;
}

/** Whether `cls` is the class named `name` or extends it. */
function extendsClass(cls: AsObject, name: string): boolean {
  for (let t: { name: string; base: unknown } | null = cls.$it; t; t = t.base as typeof t) {
    if (t.name === name) {
      return true;
    }
  }

  return false;
}

/** Whether a button's state is a clip or holds one among its own children. */
function hasClip(state: DisplayObject | null): boolean {
  return (
    state instanceof MovieClip ||
    (state instanceof Container && state.children.some((c) => c instanceof MovieClip))
  );
}
