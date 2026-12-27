// A SimpleButton, and the making of its four states from DefineButton's records.
import {
  BUTTON_DOWN,
  BUTTON_HIT_TEST,
  BUTTON_OVER,
  BUTTON_UP,
  type ButtonRecord,
  type Place,
} from "@swf2es/format";
import { Container } from "./container.js";
import {
  advancing,
  BUTTON,
  CHILDREN,
  countBlends,
  type DisplayObject,
  markAdvanceDue,
  markScriptsDue,
  NO_CHILDREN,
  parentage,
  pickWork,
  scriptWork,
} from "./displayobject.js";
import { displayFor } from "./instantiate.js";
import { Places } from "./places.js";
import type { ButtonCharacter, DisplayCharacter, Library } from "./timeline.js";

/** The state a button shows, as the pointer has it. */
export type ButtonState = "up" | "over" | "down";

/**
 * Which of DefineButtonSound's sounds a change of state plays, by the
 * state before and after, as Ruffle's button events pick them; none is -1.
 * A drag off while pressed, which shows over, and back on, down again,
 * play none either, as Ruffle's DragOut and DragOver: the pointer asks
 * those quietly. A release outside plays over to up's
 * (ButtonObject.releasedOutside).
 */
const BUTTON_SOUNDS: Record<ButtonState, Record<ButtonState, number>> = {
  up: { up: -1, over: 1, down: -1 },
  over: { up: 0, over: -1, down: 2 },
  down: { up: -1, over: 3, down: -1 },
};

/**
 * A button (SimpleButton): four states, each a display object, of which it
 * shows the up, over or down one, as the pointer has it, and hit tests with
 * the fourth. AS3 keeps all four states, showing one child while each state
 * plays its frames (`frameChildren`). AVM1 keeps just the current state's
 * records as its children. Not a container to a script.
 */
export class ButtonObject extends Container {
  private up: DisplayObject | null = null;
  private over: DisplayObject | null = null;
  private down: DisplayObject | null = null;
  private hitTest: DisplayObject | null = null;
  state: ButtonState = "up";
  private firstOrder = false;
  /** The states whose stateOf names it, for a change of states to take it off those it no longer has. */
  private linked: DisplayObject[] = [];
  private avm1Made: ((display: DisplayObject, character: DisplayCharacter) => void) | null = null;
  private avm1Flag = BUTTON_UP;
  enabled = true;
  useHandCursor = true;
  trackAsMenu = false;

  constructor() {
    super();
    this.kind = BUTTON;
    this.frameChildren = NO_CHILDREN;
  }

  get upState(): DisplayObject | null {
    return this.up;
  }

  set upState(d: DisplayObject | null) {
    this.up = d;
    this.statesChanged();
  }

  get overState(): DisplayObject | null {
    return this.over;
  }

  set overState(d: DisplayObject | null) {
    this.over = d;
    this.statesChanged();
  }

  get downState(): DisplayObject | null {
    return this.down;
  }

  set downState(d: DisplayObject | null) {
    this.down = d;
    this.statesChanged();
  }

  get hitTestState(): DisplayObject | null {
    return this.hitTest;
  }

  set hitTestState(d: DisplayObject | null) {
    // Where it is hit changes with its state, and what is under it, which marks it so (hitTestOf).
    const old = this.hitTest;
    if (old !== null && old !== d && old.hitTestOf !== null) {
      const others = old.hitTestOf.filter((b) => b !== this);
      old.hitTestOf = others.length > 0 ? others : null;
    }

    if (d !== null && d !== old) {
      d.hitTestOf = d.hitTestOf === null ? [this] : [...d.hitTestOf, this];
    }

    this.hitTest = d;
    // Where it is hit, which no change in the display list tells the pointer.
    pickWork.changes++;
    this.pickChanged(true);
    this.statesChanged();
  }

  /**
   * Its frame children made again from the states it has now, each once,
   * as Ruffle orders them, the hit test state first, whichever it shows: a
   * new list, so that none it let go of stays held.
   */
  private statesChanged(): void {
    advancing.watch?.states(this, this.frameChildren);
    if (this.avm1Made) {
      this.frameChildren = this.children;
      return;
    }

    // A state that holds the button plays as its parent's child, not as the button's.
    const states = [this.hitTest, this.up, this.down, this.over].filter(
      (o, i, all): o is DisplayObject => o !== null && all.indexOf(o) === i && !o.encloses(this),
    );
    this.frameChildren = states.length > 0 ? states : NO_CHILDREN;
    scriptWork.changes++;
    this.link();
  }

  /**
   * Its states linked to it (stateOf), as the rounds of frame scripts walk
   * them from it, whatever their parent: one not shown has none. One with a
   * script due marks it.
   */
  private link(): void {
    const states = [this.hitTest, this.up, this.down, this.over].filter(
      (o, i, all): o is DisplayObject => o !== null && all.indexOf(o) === i,
    );
    for (const old of this.linked) {
      if (!states.includes(old) && old.stateOf !== null) {
        const others = old.stateOf.filter((b) => b !== this);
        old.stateOf = others.length > 0 ? others : null;
      }
    }

    let due = false;
    let advances = false;
    for (const state of states) {
      if (!this.linked.includes(state)) {
        state.stateOf = state.stateOf === null ? [this] : [...state.stateOf, this];
      }

      due ||= state.scriptsDue;
      advances ||= state.advanceDue;
    }

    this.linked = states;
    if (due) {
      markScriptsDue(this);
    }

    if (advances) {
      markAdvanceDue(this);
    }
  }

  /**
   * Its frame children but any that has since come to hold it, as a state
   * off the list a script then put the button in: a walk down them would
   * come back to it.
   */
  playingStates(): readonly DisplayObject[] {
    const states = this.frameChildren;
    for (let i = 0; i < states.length; i++) {
      if (states[i].encloses(this)) {
        return states.filter((o) => !o.encloses(this));
      }
    }

    return states;
  }

  /** Whether any of its states is marked for a frame script due (markScriptsDue). */
  get statesDue(): boolean {
    const states = this.linked;
    for (let i = 0; i < states.length; i++) {
      if (states[i].scriptsDue) {
        return true;
      }
    }

    return false;
  }

  /** Whether any of its states is marked for a clip whose advance does something (markAdvanceDue). */
  get statesAdvance(): boolean {
    const states = this.linked;
    for (let i = 0; i < states.length; i++) {
      if (states[i].advanceDue) {
        return true;
      }
    }

    return false;
  }

  /** Its states' next frame scripts run up, over, down, hit: the first, in a SWF after 9 (Scripting.construct). */
  get firstScripts(): boolean {
    return this.firstOrder;
  }

  set firstScripts(first: boolean) {
    if (first !== this.firstOrder) {
      this.firstOrder = first;
      scriptWork.changes++;
      // Marked, so that the next round walks it to run them, which takes the flag off.
      if (first) {
        markScriptsDue(this);
      }
    }
  }

  /** The display object of state `state`. */
  stateObject(state: ButtonState): DisplayObject | null {
    return state === "up" ? this.upState : state === "over" ? this.overState : this.downState;
  }

  /** The state it shows, its one child; null while it shows none. AVM1's shows its records instead. */
  get shown(): DisplayObject | null {
    return this.children[0] ?? null;
  }

  /** Whether `d` is one of its states. */
  holds(d: DisplayObject): boolean {
    return this.up === d || this.over === d || this.down === d || this.hitTest === d;
  }

  /** Show no state, until `show`. */
  hide(): void {
    const shown = this.shown;
    if (shown !== null) {
      this.removeChild(shown);
    }
  }

  /** Show state `state`, with the sound DefineButtonSound gives the change. */
  setState(state: ButtonState, sound = true): void {
    this.enter(state, sound);
    this.show();
  }

  /** Be in state `state`, with its change's sound, but show what it did until it is shown (Scripting.showState). */
  enter(state: ButtonState, sound = true): void {
    if (sound) {
      this.playSound(BUTTON_SOUNDS[this.state][state]);
    }

    this.state = state;
  }

  /** The sound of a press on it released elsewhere: over to up's, as Ruffle's ReleaseOutside plays. */
  releasedOutside(): void {
    this.playSound(0);
  }

  /** DefineButtonSound's sound `index`, if it has one. */
  private playSound(index: number): void {
    const sounds = this.character?.type === "button" ? this.character.sounds : null;
    const sound = sounds?.[index];
    const library = this.library;
    if (sound && library) {
      library.sounds?.start(this, library, sound.id, sound.info);
    }
  }

  /**
   * Have the state it is in be its one child, as it is now. The states it
   * does not show are parented to nothing, as Flash has them once made.
   */
  show(): void {
    if (this.avm1Made) {
      this.showAvm1();
      return;
    }

    const current = this.stateObject(this.state);
    for (const child of [...this.children]) {
      if (child !== current) {
        this.removeChild(child);
      }
    }

    for (const state of [this.upState, this.overState, this.downState, this.hitTestState]) {
      if (state && state !== current && state.parent === this && !this.children.includes(state)) {
        advancing.watch?.parent(state, this);
        state.parent = null;
        parentage.changes++;
      }
    }

    // One that holds the button cannot be its child, as Flash refuses it (#2150): the button
    // shows nothing, and it stays where it is.
    if (current && !this.children.includes(current) && !current.encloses(this)) {
      if (current.parent !== this) {
        current.parent?.removeChild(current);
      }

      this.children.splice(0, 0, current);
      this.inDepthOrder = false;
      advancing.watch?.children(this, 0, current, null);
      current.listed = true;
      countBlends(this, current.blendsWithin);
      this.puts++;
      this.names?.put(current);
      advancing.watch?.parent(current, current.parent);
      current.parent = this;
      parentage.changes++;
      this.relist(current);
      this.invalidate(CHILDREN);
      scriptWork.changes++;
      if (current.scriptsDue) {
        markScriptsDue(this);
      }

      if (current.advanceDue) {
        markAdvanceDue(this);
      }
    }
  }

  /** AVM1 keeps only the current state's records alive, reusing records shared by both states. */
  makeAvm1States(made: (display: DisplayObject, character: DisplayCharacter) => void): void {
    this.avm1Made = made;
    advancing.watch?.states(this, this.frameChildren);
    this.frameChildren = this.children;
    this.show();
  }

  private showAvm1(): void {
    const character = this.character;
    const library = this.library;
    if (character?.type !== "button" || !library) {
      return;
    }

    const flag =
      this.state === "up" ? BUTTON_UP : this.state === "over" ? BUTTON_OVER : BUTTON_DOWN;
    const records = character.records;
    for (let i = this.children.length - 1; i >= 0; i--) {
      const child = this.children[i];
      let keep = false;
      for (let j = 0; j < records.length; j++) {
        const record = records[j];
        if (
          record.states & flag &&
          record.states & this.avm1Flag &&
          record.depth === child.depth &&
          child.character !== null &&
          library.characters.get(record.character) === child.character
        ) {
          keep = true;
          break;
        }
      }

      if (!keep && child.depth !== null && child.depth >= 0) {
        this.removeAtDepth(child.depth);
      }
    }

    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      const c = record.states & flag ? library.characters.get(record.character) : undefined;
      if (
        !c ||
        c.type === "binary" ||
        c.type === "font" ||
        c.type === "fontCff" ||
        c.type === "sound"
      ) {
        continue;
      }

      const previous = this.depths.get(record.depth);
      const display = previous?.character === c ? previous : displayFor(c, library);
      display.applyPlace(placesOf(character), 2 * i);
      if (display !== previous) {
        this.placeAtDepth(display, record.depth);
        this.avm1Made?.(display, c);
      }
    }

    if (this.hitTest?.parent === this) {
      advancing.watch?.parent(this.hitTest, this);
      this.hitTest.parent = null;
      parentage.changes++;
    }

    this.avm1Flag = flag;
  }
}

/** A button's states in the order Flash makes them. */
const STATES = [BUTTON_UP, BUTTON_OVER, BUTTON_DOWN, BUTTON_HIT_TEST] as const;

/** What a button's states tell as they are made. */
export interface StateMaker {
  /** Bring a character to life, placed, under the button; false where its constructor threw. */
  made(display: DisplayObject, character: DisplayCharacter): boolean;
  /** Bring to life the container of a state of other than one character. */
  holderMade?(holder: Container): void;
  /** One of a holder's characters is in it now. */
  held?(display: DisplayObject): void;
}

/**
 * Make a button's states from its records: up, over, down, then hit test,
 * or the last alone for AVM1, which makes the state it shows as it shows
 * it. Each state is the one character it shows, else a container of its
 * characters by depth, one for none too. A character in several states is
 * made once for each. The first record's are made for all its states before
 * the next one's, and the containers once every character is, as Flash
 * names them (`button-states`). The hit test state takes only the records'
 * transforms. The button shows none of them yet (ButtonObject.show).
 */
export function buttonStates(
  button: ButtonObject,
  character: ButtonCharacter,
  library: Library,
  maker: StateMaker,
): void {
  const flags = library.avm1 ? [BUTTON_HIT_TEST] : STATES;
  if (library.avm1) {
    button.makeAvm1States((display, c) => maker.made(display, c));
  }

  const parts: { display: DisplayObject; depth: number }[][] = flags.map(() => []);
  const counts = flags.map(() => 0);
  const places = placesOf(character);
  for (let i = 0; i < character.records.length; i++) {
    const record = character.records[i];
    const c = library.characters.get(record.character);
    if (
      !c ||
      c.type === "binary" ||
      c.type === "font" ||
      c.type === "fontCff" ||
      c.type === "sound"
    ) {
      continue;
    }

    let failed = false;
    for (let k = 0; k < flags.length; k++) {
      if (!(record.states & flags[k])) {
        continue;
      }

      counts[k]++;
      // Flash leaves one whose constructor threw out of its state, and the record's other
      // states have none made (`child-errors`).
      if (failed) {
        continue;
      }

      const display = displayFor(c, library);
      display.applyPlace(places, flags[k] === BUTTON_HIT_TEST ? 2 * i + 1 : 2 * i);
      // Made as the button's, under it, though in no container's list: a
      // script sees the stage from them, and no parent above them.
      setParent(display, button);
      if (maker.made(display, c) === false) {
        setParent(display, null);
        failed = true;
      } else {
        parts[k].push({ display, depth: record.depth });
      }
    }
  }

  for (let k = 0; k < flags.length; k++) {
    const own = parts[k];
    let state = own[0]?.display;
    if (counts[k] !== 1 || own.length !== 1) {
      const holder = new Container();
      maker.holderMade?.(holder);
      for (const { display, depth } of own) {
        // One its constructor put in another container leaves it for its state (`button-made`).
        if (display.parent !== button) {
          display.parent?.removeChild(display);
        }

        holder.placeAtDepth(display, depth);
        maker.held?.(display);
      }

      state = holder;
    }

    switch (flags[k]) {
      case BUTTON_UP:
        button.upState = state;
        break;
      case BUTTON_OVER:
        button.overState = state;
        break;
      case BUTTON_DOWN:
        button.downState = state;
        break;
      default:
        button.hitTestState = state;
    }
  }
}

/** `display` under `parent`, but in no list of its. */
function setParent(display: DisplayObject, parent: Container | null): void {
  advancing.watch?.parent(display, display.parent);
  display.parent = parent;
  parentage.changes++;
}

/**
 * A button's records as places, made once: record k's at 2k, and at 2k + 1
 * as the hit test state places it.
 */
function placesOf(character: ButtonCharacter): Places {
  if (!character.places) {
    const places = new Places();
    for (const record of character.records) {
      places.add(recordPlace(record, true));
      places.add(recordPlace(record, false));
    }

    places.seal();
    character.places = places;
  }

  return character.places;
}

/** A button record as a place of its character: its transform, and, but in the hit test state, its look. */
function recordPlace(record: ButtonRecord, look: boolean): Place {
  return {
    depth: record.depth,
    move: false,
    character: record.character,
    matrix: record.matrix,
    colorTransform: look ? record.colorTransform : null,
    ratio: null,
    name: null,
    clipDepth: null,
    className: null,
    hasImage: false,
    blendMode: look ? record.blendMode : null,
    cacheAsBitmap: null,
    visible: null,
    opaqueBackground: null,
    filters: look ? record.filters : null,
    metaData: null,
    actions: null,
    corrupt: 0,
  };
}
