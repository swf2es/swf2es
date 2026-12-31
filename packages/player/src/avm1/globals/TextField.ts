// TextField, AS2's, as Ruffle's (https://github.com/ruffle-rs/ruffle)
// core/src/avm1/globals/text_field.rs has it: MIT OR Apache-2.0, Copyright
// (c) 2018-2022 Ruffle LLC and Ruffle contributors. A field's AVM1 object
// reads and writes the player's TextObject, its text and formats a
// TextModel (text/text.ts) as AS3's TextField's are; its properties are
// accessors on the prototype, which find the field each time, so that any
// other object given them reads undefined.
import { avm1 } from "@swf2es/runtime";
import { CONTENT, type DisplayObject, TextObject } from "../../display/display.js";
import { maxScrollH, maxScrollV, shownLines } from "../../text/layout.js";
import { applied, type CharFormat, emptyFormat, type PartialFormat } from "../../text/text.js";
import type { Builtins } from "../builtins.js";
import { scriptDepth } from "../depths.js";
import { fillPrototype } from "../prototypes.js";
import { filtersProperty } from "./filters.js";
import { stylesOf } from "./StyleSheet.js";
import { formatOf, newTextFormat, type TextFormatHost } from "./TextFormat.js";
import type { SwfHost } from "./touch.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What TextField needs of the movie. */
export interface TextFieldHost extends TextFormatHost, SwfHost {
  readonly version: number;
  /** removeTextField: `d` removed, where code of `version` may remove it. */
  remove(d: DisplayObject, version: number): void;
  /** The field's text changed by a script: the variable it is bound to takes it. */
  textChanged(field: TextObject): void;
  /** The field's variable set: bound to it from now on. */
  variableChanged(field: TextObject): void;
}

/** What a field has only for AVM1, beside what the player keeps for both VMs. */
export interface FieldState {
  html: boolean;
  /** Initial font and paragraph metrics, shared with the model until a script changes them. */
  initial: CharFormat;
  /** The default last used to parse HTML. Formats are replaced, never modified in place. */
  htmlDefault: CharFormat | null;
  /** The default as that HTML left it. */
  htmlEnd: CharFormat | null;
  variable: string | null;
  /** Its tabIndex, undefined for none. */
  tabIndex: number | undefined;
  /** The object given as its styleSheet, undefined for none. */
  styleSheet: Obj | undefined;
  /** Whether it has a selection: not until it is focused or one is set, nor after it loses the focus. */
  selected: boolean;
}

const states = new WeakMap<TextObject, FieldState>();

/** `field`'s AVM1 state, at first as its DefineEditText gives it. */
export function stateOf(field: TextObject): FieldState {
  let state = states.get(field);
  if (state === undefined) {
    const edit = field.definition?.definition;
    state = {
      html: edit?.html ?? false,
      initial: field.initialFormat,
      htmlDefault: null,
      htmlEnd: null,
      variable: edit?.variable ? edit.variable : null,
      tabIndex: undefined,
      styleSheet: undefined,
      selected: false,
    };
    states.set(field, state);
  }

  return state;
}

/** The field `self` is the AVM1 object of, where it is one's. */
function fieldOf(self: Value): TextObject | null {
  if (!(self instanceof avm1.Avm1Object) || self.display === null) {
    return null;
  }

  const d = self.display.live()?.display?.target;
  return d instanceof TextObject ? d : null;
}

/** The text or the field changed: drawn again, and fitted to its text under autoSize. */
function changed(field: TextObject): void {
  field.invalidate(CONTENT);
  field.fit();
  field.scrollTold?.(field);
}

/** Whether the field's text is read as HTML: an HTML field's, or one with a style sheet. */
const isHtml = (field: TextObject) => {
  const state = stateOf(field);
  return state.html || state.styleSheet !== undefined;
};

/** Restore the defaults Flash reads HTML with. A scripted SWF 8+ field keeps its own. */
function resetHtmlFormat(field: TextObject): boolean {
  const state = stateOf(field);
  const old = field.model.defaultFormat;
  if (state.htmlDefault === old || (!field.definition && field.swfVersion >= 8)) {
    return false;
  }

  const initial = state.initial;
  const legacy = field.swfVersion < 8;
  const layout = !legacy && field.definition?.definition.hasLayout;
  const format = {
    ...old,
    font: initial.font,
    size: initial.size,
    color: initial.color,
    bold: false,
    italic: false,
    underline: false,
    url: "",
    target: "",
    align: layout ? field.tagAlign : old.align,
    leftMargin: layout ? initial.leftMargin : old.leftMargin,
    rightMargin: layout ? initial.rightMargin : old.rightMargin,
    indent: layout ? initial.indent : old.indent,
    leading: layout ? initial.leading : old.leading,
  };
  if (legacy) {
    format.align = "left";
  }

  state.htmlDefault = format;
  field.model.defaultFormat = format;
  return true;
}

/**
 * HTML read into the field: under a style sheet, styled by it, and kept,
 * as htmlText gives it back and a new sheet styles it again.
 */
function parseHtml(field: TextObject, html: string): void {
  const { model } = field;
  const state = stateOf(field);
  const styles = stylesOf(state.styleSheet);
  if (styles === null) {
    model.setHtml(html, field.multiline);
  } else {
    field.htmlSource = html;
    model.setHtml(html, field.multiline, false, (selector) => styles.get(selector) ?? null);
  }

  state.htmlEnd = model.defaultFormat;
}

/**
 * `field`'s text set: as HTML under a style sheet. The text it has already
 * changes nothing, its formats included, unless they are to take the
 * default (retakesDefault).
 */
function setText(field: TextObject, text: string): void {
  if (!field.retakesDefault && field.model.samePlainText(text)) {
    return;
  }

  field.defaultFormatPending = false;
  if (stateOf(field).styleSheet !== undefined) {
    resetHtmlFormat(field);
    parseHtml(field, text);
  } else {
    field.model.setText(text);
  }

  changed(field);
}

/**
 * `field`'s text set as HTML, as htmlText and a bound variable set it, in
 * a field not HTML as its text. The HTML it has already changes nothing,
 * as its text.
 */
export function setHtmlText(field: TextObject, html: string): void {
  if (!isHtml(field)) {
    setText(field, html);
    return;
  }

  const state = stateOf(field);
  const { model } = field;
  const asLeft = model.defaultFormat === state.htmlEnd;
  model.unlinkDefault();
  if (
    !field.defaultFormatPending &&
    html === htmlTextOf(field) &&
    (asLeft || !resetHtmlFormat(field))
  ) {
    state.htmlEnd = model.defaultFormat;
    return;
  }

  resetHtmlFormat(field);

  field.defaultFormatPending = false;
  parseHtml(field, html);
  changed(field);
}

/** The field's text as HTML, the HTML a sheet styled as it was set, where it is HTML; else its text. */
export function htmlTextOf(field: TextObject): string {
  if (!isHtml(field)) {
    return field.model.visibleText;
  }

  const styled = stateOf(field).styleSheet !== undefined;
  return (styled ? field.htmlSource : null) ?? field.model.toHtml();
}

/** An index as Flash Player 32 takes one: wrapped to a signed 32 bits, a negative one before the text. */
const indexOf = (v: Value, version: number) => avm1.toNumber(v, version) | 0;

/** A colour as Flash keeps one: 24 bits of a u32. */
const rgbOf = (v: Value, version: number) => (avm1.toNumber(v, version) >>> 0) & 0xffffff;

/** Defines a property of a field on `proto`, over what is there. */
function accessors(realm: avm1.Realm, proto: Obj) {
  return (
    name: string,
    get: (field: TextObject, version: number) => Value,
    set: ((field: TextObject, value: Value, version: number) => void) | null,
    flags = 0,
  ): void => {
    const p = proto.define(name, undefined, flags);
    p.get = realm.method((self, _, version) => {
      const field = fieldOf(self);
      return field === null ? undefined : get(field, version);
    });
    if (set !== null) {
      p.set = realm.method((self, args, version) => {
        const field = fieldOf(self);
        if (field !== null) {
          set(field, args[0], version);
        }

        return undefined;
      });
    }
  };
}

/** `_global.TextField`, its prototype, and what a field's prototype gets as the field is made. */
export function textFieldClass(
  set: Builtins,
  host: TextFieldHost,
): {
  constr: avm1.Avm1Function;
  proto: Obj;
  fill: (proto: Obj) => void;
} {
  const { realm } = set;
  const proto = new avm1.Avm1Object(realm.objectProto);
  const fill = (o: Obj) => fieldProperties(realm, host, o);
  // A SWF 5 sees no TextField.prototype, though its fields have it (adl).
  const constr = realm.classOf(
    proto,
    (self, _, version) => {
      fillPrototype(self.proto, fill);
      avm1.ownListeners(self, realm, version);
      return self;
    },
    () => undefined,
    avm1.VERSION_6,
  );

  /** `_global.TextFormat.prototype`, as it is now. */
  const formatProto = (version: number): Value => {
    const textFormat = avm1.get(realm.global, "TextFormat", version);
    return textFormat instanceof avm1.Avm1Object
      ? avm1.get(textFormat, "prototype", version)
      : undefined;
  };
  const textFormat = (format: PartialFormat, version: number): Value => {
    const p = formatProto(version);
    return p instanceof avm1.Avm1Object ? newTextFormat(realm, host, p, format) : undefined;
  };

  const method = (
    name: string,
    flags: number,
    fn: (field: TextObject, args: Value[], version: number) => Value,
  ) => {
    proto.define(
      name,
      realm.method((self, args, version) => {
        const field = fieldOf(self);
        return field === null ? undefined : fn(field, args, version);
      }),
      avm1.DONT_ENUM | avm1.DONT_DELETE | flags,
    );
  };
  const property = accessors(realm, proto);

  // The selection replaced, at the start where there is none, the caret after what came in.
  method("replaceSel", avm1.VERSION_6, (field, args, version) => {
    const text = avm1.stringOf(args[0], version);
    const state = stateOf(field);
    const begin = field.replaceSelected(text, state.selected);
    if (begin === null) {
      return undefined;
    }

    state.selected = true;
    // Scrolled to where it went in, not to the caret after it (Flash Player).
    field.select(begin + text.length, begin + text.length, begin);
    changed(field);
    host.textChanged(field);
    return undefined;
  });
  // [begin, end), one character from begin, or the whole text.
  method("getTextFormat", avm1.VERSION_6, (field, args, version) => {
    let begin = 0;
    let end = 0x7fffffff;
    if (args.length > 0) {
      begin = indexOf(args[0], version);
      end = args.length > 1 ? indexOf(args[1], version) : begin + 1;
    }

    // Of the text as the arguments' valueOf left it.
    begin = Math.max(0, begin);
    end = Math.min(end, field.model.text.length);
    if (begin >= end) {
      return textFormat(emptyFormat(), version);
    }

    return textFormat(field.model.formatOf(begin, end), version);
  });
  method("setTextFormat", avm1.VERSION_6, (field, args, version) => {
    let begin = 0;
    let end = 0x7fffffff;
    let format: Value;
    let thrown: avm1.Avm1Throw | null = null;
    if (args.length >= 3) {
      begin = indexOf(args[0], version);
      end = indexOf(args[1], version);
      format = args[2];
    } else if (args.length === 2) {
      // Flash Player 32 goes on with 0 for an index whose valueOf throws, and throws at the end.
      try {
        begin = indexOf(args[0], version);
      } catch (e) {
        if (!(e instanceof avm1.Avm1Throw)) {
          throw e;
        }

        thrown = e;
      }

      end = begin + 1;
      format = args[1];
    } else if (args.length === 1) {
      format = args[0];
    } else {
      return undefined;
    }

    const change = formatOf(format);
    begin = Math.max(0, begin);
    end = Math.min(end, field.model.text.length);
    if (change !== null && begin < end) {
      field.model.setFormat(change, begin, end);
      changed(field);
    }

    if (thrown !== null) {
      throw thrown;
    }

    return undefined;
  });
  method("removeTextField", avm1.VERSION_6, (field, _, version) => {
    host.remove(field, version);
    return undefined;
  });
  method("getNewTextFormat", avm1.VERSION_6, (field, _, version) =>
    textFormat(field.model.defaultFormat, version),
  );
  method("setNewTextFormat", avm1.VERSION_6, (field, args) => {
    const change = formatOf(args[0]);
    if (change !== null) {
      field.model.defaultFormat = applied(field.model.defaultFormat, change);
      field.defaultFormatPending = true;
    }

    return undefined;
  });
  method("getDepth", avm1.READ_ONLY | avm1.VERSION_6, (field) =>
    field.depth === null ? undefined : scriptDepth(field.depth),
  );
  // The indices as Rust casts them to usize, NaN and below 0 to 0; a range backwards is none.
  method("replaceText", avm1.VERSION_7, (field, args, version) => {
    const model = field.model;
    const usize = (v: Value) => Math.max(0, Math.trunc(avm1.toNumber(v, version)) || 0);
    const from = usize(args[0]);
    const to = usize(args[1]);
    const text = avm1.stringOf(args[2], version);
    if (to < from) {
      return undefined;
    }

    const { length } = model.text;
    field.replaceText(Math.min(from, length), Math.min(to, length), text);
    // Scrolled back to its start, as adl does.
    field.scrollV = 1;
    field.scrollH = 0;
    changed(field);
    return undefined;
  });
  avm1.initializeBroadcaster(proto, realm, set.version);

  // An unknown one is left as it was.
  property(
    "gridFitType",
    (field) => field.gridFitType,
    (field, value, version) => {
      const type = avm1.stringOf(value, version);
      if (type === "pixel" || type === "subpixel" || type === "none") {
        field.gridFitType = type;
        field.invalidate(CONTENT);
      }
    },
    avm1.VERSION_8,
  );
  property(
    "antiAliasType",
    (field) => field.antiAliasType,
    (field, value, version) => {
      const type = avm1.stringOf(value, version);
      if ((type === "normal" || type === "advanced") && type !== field.antiAliasType) {
        field.antiAliasType = type;
        changed(field);
      }
    },
    avm1.VERSION_8,
  );
  property(
    "thickness",
    (field) => field.thickness,
    (field, value, version) => {
      field.thickness = Math.fround(avm1.toNumber(value, version));
      field.invalidate(CONTENT);
    },
    avm1.VERSION_8,
  );
  property(
    "sharpness",
    (field) => field.sharpness,
    (field, value, version) => {
      field.sharpness = Math.fround(avm1.toNumber(value, version));
      field.invalidate(CONTENT);
    },
    avm1.VERSION_8,
  );
  filtersProperty(
    realm,
    proto,
    avm1.DONT_DELETE | avm1.VERSION_8,
    (self) => fieldOf(self),
    () => set.filterFaces,
    host,
  );
  return { constr, proto, fill };
}

/** What a field's prototype gets as the field is made: each property of every version. */
function fieldProperties(realm: avm1.Realm, host: TextFieldHost, proto: Obj): void {
  const property = accessors(realm, proto);
  const flag = (
    name: string,
    get: (field: TextObject) => boolean,
    set: (field: TextObject, value: boolean) => void,
  ) =>
    property(name, get, (field, value, version) => {
      set(field, avm1.toBoolean(value, version));
      changed(field);
    });

  property(
    "scroll",
    (field) => field.scrollV,
    // NaN, a negative line and one past where Flash's count overflows are the first (Ruffle).
    (field, value, version) => {
      const n = avm1.toNumber(value, version);
      const line = Number.isNaN(n) || n < 0 || n >= 767100486418433 ? 1 : Math.trunc(n);
      field.scrollV = Math.max(1, Math.min(line, maxScrollV(field)));
      field.invalidate(CONTENT);
      field.scrollTold?.(field);
    },
  );
  property("maxscroll", (field) => maxScrollV(field), null);
  property(
    "borderColor",
    (field) => field.borderColor,
    (field, value, version) => {
      field.borderColor = rgbOf(value, version);
      changed(field);
    },
  );
  property(
    "backgroundColor",
    (field) => field.backgroundColor,
    (field, value, version) => {
      field.backgroundColor = rgbOf(value, version);
      changed(field);
    },
  );
  // The new text's colour, and every character's.
  property(
    "textColor",
    (field) => field.model.defaultFormat.color,
    (field, value, version) => {
      const color = rgbOf(value, version);
      const model = field.model;
      const change = emptyFormat();
      change.color = color;
      model.setFormat(change, 0, model.text.length);
      model.defaultFormat = { ...model.defaultFormat, color };
      changed(field);
    },
  );
  // A u32, kept as an int; nothing and -1 are none.
  property(
    "tabIndex",
    (field) => {
      const index = stateOf(field).tabIndex;
      return index === undefined ? undefined : index >>> 0;
    },
    (field, value, version) => {
      const none = value === undefined || value === null;
      const index = none ? -1 : avm1.toNumber(value, version) | 0;
      stateOf(field).tabIndex = index === -1 ? undefined : index;
    },
  );
  property(
    "autoSize",
    (field) => field.autoSize,
    (field, value, version) => {
      let mode = "none";
      if (typeof value === "boolean") {
        mode = value ? "left" : "none";
      } else {
        const name = avm1.stringOf(value, version).toLowerCase();
        mode = name === "left" || name === "center" || name === "right" ? name : "none";
      }

      field.autoSize = mode;
      field.fit();
    },
  );
  property(
    "text",
    (field) => field.model.visibleText,
    (field, value, version) => {
      setText(field, avm1.stringOf(value, version));
      host.textChanged(field);
    },
  );
  // Anything but input or dynamic, in any case, leaves it.
  property(
    "type",
    (field) => field.type,
    (field, value, version) => {
      const type = avm1.stringOf(value, version).toLowerCase();
      if (type === "input" || type === "dynamic") {
        field.type = type;
        changed(field);
      }
    },
  );
  // Read as HTML only in an HTML field; it does not change a bound variable.
  property(
    "htmlText",
    (field) => htmlTextOf(field),
    (field, value, version) => setHtmlText(field, avm1.stringOf(value, version)),
  );
  // None is null.
  property(
    "variable",
    (field) => stateOf(field).variable,
    (field, value, version) => {
      const name = value === undefined || value === null ? null : avm1.stringOf(value, version);
      stateOf(field).variable = name === "" ? null : name;
      host.variableChanged(field);
    },
  );
  // In twips for a field of embedded fonts, pixels for one of device fonts, as Flash Player gives them.
  property(
    "hscroll",
    (field) => (field.embedFonts ? Math.round(field.scrollH * 20) : Math.trunc(field.scrollH)),
    (field, value, version) => {
      const units = field.embedFonts ? 20 : 1;
      const max = maxScrollH(field) / (20 / units);
      field.scrollH = Math.max(0, Math.min(avm1.toNumber(value, version) | 0, max)) / units;
      field.invalidate(CONTENT);
      field.scrollTold?.(field);
    },
  );
  property(
    "maxhscroll",
    (field) => (field.embedFonts ? maxScrollH(field) : Math.trunc(maxScrollH(field) / 20)),
    null,
  );
  // None is null.
  property(
    "maxChars",
    (field) => (field.maxChars === 0 ? null : field.maxChars),
    (field, value, version) => {
      field.maxChars = avm1.toNumber(value, version) | 0;
    },
  );
  flag(
    "embedFonts",
    (field) => field.embedFonts,
    (field, v) => {
      field.embedFonts = v;
    },
  );
  property(
    "html",
    (field) => stateOf(field).html,
    (field, value, version) => {
      stateOf(field).html = avm1.toBoolean(value, version);
    },
  );
  flag(
    "border",
    (field) => field.border,
    (field, v) => {
      field.border = v;
    },
  );
  flag(
    "background",
    (field) => field.background,
    (field, v) => {
      field.background = v;
    },
  );
  flag(
    "wordWrap",
    (field) => field.wordWrap,
    (field, v) => {
      field.wordWrap = v;
    },
  );
  flag(
    "password",
    (field) => field.displayAsPassword,
    (field, v) => {
      field.displayAsPassword = v;
    },
  );
  flag(
    "multiline",
    (field) => field.multiline,
    (field, v) => {
      field.multiline = v;
    },
  );
  flag(
    "selectable",
    (field) => field.selectable,
    (field, v) => {
      field.selectable = v;
    },
  );
  property("length", (field) => field.model.text.length, null);
  property(
    "bottomScroll",
    (field) => field.scrollV + shownLines(field, field.scrollV - 1) - 1,
    null,
  );
  // In whole pixels, cut.
  property("textWidth", (field) => Math.trunc(field.layout.width / 20), null);
  property("textHeight", (field) => Math.trunc(field.layout.height / 20), null);
  // None, and an empty one, is null.
  property(
    "restrict",
    (field) => field.restrict,
    (field, value, version) => {
      const restrict = value === undefined || value === null ? "" : avm1.stringOf(value, version);
      field.restrict = restrict === "" ? null : restrict;
    },
  );
  flag(
    "condenseWhite",
    (field) => field.condenseWhite,
    (field, v) => {
      field.condenseWhite = v;
    },
  );
  flag(
    "mouseWheelEnabled",
    (field) => field.mouseWheelEnabled,
    (field, v) => {
      field.mouseWheelEnabled = v;
    },
  );
  // Any object but a clip, and nothing for anything else (Ruffle, whose clips are values of
  // their own). The HTML a sheet styled, or what the first one found, is kept with none and
  // styled again by a new one, in place of what was set since (Flash Player 32).
  property(
    "styleSheet",
    (field) => stateOf(field).styleSheet,
    (field, value) => {
      const sheet = value instanceof avm1.Avm1Object && value.typeOf() !== "movieclip";
      stateOf(field).styleSheet = sheet ? value : undefined;
      if (sheet) {
        resetHtmlFormat(field);
        parseHtml(field, field.htmlSource ?? field.model.toHtml());
      }

      changed(field);
    },
  );
}
