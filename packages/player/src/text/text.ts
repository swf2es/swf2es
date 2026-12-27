// A TextField's text and formatting, as Flash keeps them: the characters,
// each with its own format, and a default format for text that comes with
// none. Its htmlText is written as Flash writes it, a P for each paragraph
// with a FONT of the run's five font attributes and a FONT inside it for
// each later run's changes, and read as Flash reads it, a paragraph's end
// and a BR a line only in a multiline field.

/** Every attribute a character's format has. */
export interface CharFormat {
  font: string;
  size: number;
  color: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  url: string;
  target: string;
  align: string;
  leftMargin: number;
  rightMargin: number;
  indent: number;
  leading: number;
  blockIndent: number;
  letterSpacing: number;
  kerning: boolean;
  bullet: boolean;
  tabStops: number[];
  display: string;
  /** The IMG whose space this formats, as htmlText writes it. No TextFormat reads or sets it. */
  image?: string;
}

/** A TextFormat's values: null where it sets nothing, or where a range's characters differ. */
export type PartialFormat = { [K in keyof CharFormat]: CharFormat[K] | null };

/** A new TextField's defaultTextFormat, as adl gives it. */
export const DEFAULT_FORMAT: CharFormat = {
  font: "Times New Roman",
  size: 12,
  color: 0,
  bold: false,
  italic: false,
  underline: false,
  url: "",
  target: "",
  align: "left",
  leftMargin: 0,
  rightMargin: 0,
  indent: 0,
  leading: 0,
  blockIndent: 0,
  letterSpacing: 0,
  kerning: false,
  bullet: false,
  tabStops: [],
  display: "block",
};

const NON_HTML_SPACE = /[^ \t\n\r]/;
const LEADING_HTML_SPACE = /^[ \t\n\r]+/;
const HTML_SPACE_RUN = /[ \t\n\r]{2,}|[\t\n\r]/g;
// As Flash Player 32 reads them: each attribute has a quoted value, or the tag is
// incomplete, and a name goes on to white space, an attribute's to its "=" too.
const HTML_TAG =
  /<(\/?)([^ \t\n\r/>]+(?:\/(?!>)[^ \t\n\r/>]*)*)(?=[ \t\n\r/>])((?:[ \t\n\r]*[^ \t\n\r=<>]+[ \t\n\r]*=[ \t\n\r]*(?:"[^"<]*"|'[^'<]*'))*)[ \t\n\r]*\/?>/y;
const HTML_ATTRIBUTE = /([^ \t\n\r=]+)[ \t\n\r]*=[ \t\n\r]*(?:"([^"]*)"|'([^']*)')/g;
const HTML_DECLARATION = /<(?:!(?:[^>"']|"[^"]*"|'[^']*')*|\?[^>]*\?)>/y;
const HTML_TAGS = new Set(["p", "font", "b", "i", "u", "a", "textformat", "li", "span"]);

const FORMAT_KEYS = Object.keys(DEFAULT_FORMAT) as (keyof CharFormat)[];
// Flash compares the whole-pixel sizes exposed to ActionScript across a range.
const RANGE_KEYS = FORMAT_KEYS.filter((key) => key !== "size");

/** A TextFormat that sets nothing. */
export function emptyFormat(): PartialFormat {
  const out = {} as PartialFormat;
  for (const k of FORMAT_KEYS) {
    (out as Record<string, unknown>)[k] = null;
  }

  out.display = "block";
  return out;
}

/** Truncating a negative fraction still exposes a positive zero to ActionScript. */
function wholePixels(value: number | null): number | null {
  return value === null ? null : Math.trunc(value) + 0;
}

/** A field hands scripts whole-pixel measurements and their own tab stops. */
export function scriptFormat(format: PartialFormat): PartialFormat {
  return {
    ...format,
    size: wholePixels(format.size),
    leftMargin: wholePixels(format.leftMargin),
    rightMargin: wholePixels(format.rightMargin),
    indent: wholePixels(format.indent),
    leading: wholePixels(format.leading),
    blockIndent: wholePixels(format.blockIndent),
    tabStops: format.tabStops === null ? null : [...format.tabStops],
  };
}

/** `base` with what `change` sets. */
export function applied(base: CharFormat, change: PartialFormat): CharFormat {
  const out = { ...base };
  for (const k of FORMAT_KEYS) {
    const v = change[k];
    if (v !== null) {
      (out as Record<string, unknown>)[k] = v;
    }
  }

  // An empty face on a TextFormat leaves the field's font in place.
  out.font ||= base.font;
  return out;
}

function same(a: CharFormat, b: CharFormat): boolean {
  if (a === b) {
    return true;
  }

  // Most neighboring runs already differ in one of these font attributes.
  if (a.font !== b.font || a.size !== b.size || a.color !== b.color || a.image !== b.image) {
    return false;
  }

  return FORMAT_KEYS.every((k) =>
    k === "tabStops"
      ? a.tabStops === b.tabStops || a.tabStops.join() === b.tabStops.join()
      : a[k] === b[k],
  );
}

/** The character format `font` with the layout of `paragraph`. */
export function inParagraph(font: CharFormat, paragraph: CharFormat): CharFormat {
  if (
    font.align === paragraph.align &&
    font.leftMargin === paragraph.leftMargin &&
    font.rightMargin === paragraph.rightMargin &&
    font.indent === paragraph.indent &&
    font.leading === paragraph.leading &&
    font.blockIndent === paragraph.blockIndent &&
    font.bullet === paragraph.bullet &&
    font.tabStops === paragraph.tabStops &&
    font.display === paragraph.display
  ) {
    return font;
  }

  return {
    ...font,
    align: paragraph.align,
    leftMargin: paragraph.leftMargin,
    rightMargin: paragraph.rightMargin,
    indent: paragraph.indent,
    leading: paragraph.leading,
    blockIndent: paragraph.blockIndent,
    bullet: paragraph.bullet,
    tabStops: paragraph.tabStops,
    display: paragraph.display,
  };
}

/** Text as a field keeps it: Flash's line ends are \r. */
function normalize(text: string): string {
  // Flash counts CR and LF separately, including the two in CRLF.
  return text.replaceAll("\n", "\r");
}

export class TextModel {
  condenseWhite = false;
  /** Whether HTML keeps its images: AIR's application sandbox drops them. */
  images = true;

  constructor(
    private readonly swfVersion = 8,
    private readonly legacyHtmlFontCap = false,
  ) {}

  text = "";
  // For HTML and scripted replacements a literal CR occupies a layout index
  // but is absent from the text getter. Keep the source only when it contains one.
  private literalReturns: { source: string; visible?: string } | null = null;

  private get takesImages(): boolean {
    return this.images && this.swfVersion >= 7;
  }

  samePlainText(text: string): boolean {
    return this.literalReturns === null && this.text === text;
  }

  /** Only the serializer's three block openings can start this field's nonempty htmlText. */
  sameHtml(html: string): boolean {
    if (!this.text.length || !html.length) {
      return !this.text.length && !html.length;
    }

    return (
      (html.startsWith('<P ALIGN="') ||
        html.startsWith("<LI>") ||
        html.startsWith("<TEXTFORMAT ")) &&
      html === this.toHtml()
    );
  }

  get visibleText(): string {
    const returns = this.literalReturns;
    if (!returns) {
      return this.text;
    }

    returns.visible ??= normalize(returns.source.replaceAll("\r", ""));
    return returns.visible;
  }

  /** An empty line exposes its original terminator, LF for an ordinary line break. */
  lineText(begin: number, end: number): string {
    if (end === begin + 1 && this.text.charCodeAt(begin) === 13) {
      return this.literalReturns?.source[begin] === "\r" ? "\r" : "\n";
    }

    return this.text.slice(begin, end);
  }

  /** Each character's format; runs share one object. */
  formats: CharFormat[] = [];
  /** Counts the changes, text, formats or the default, for a layout to know it is current. */
  revision = 0;
  /** Told after the text or its formats change, not the default format: the field keeps its scroll within them. */
  changed: (() => void) | null = null;
  /** A link may be present after an edit; plain text skips pointer layout entirely. */
  mayHaveLinks = false;
  private fallback: CharFormat = { ...DEFAULT_FORMAT };

  /** The format of text set as a whole, and of an empty field's line. */
  get defaultFormat(): CharFormat {
    return this.fallback;
  }

  set defaultFormat(format: CharFormat) {
    this.fallback = format;
    this.revision++;
  }

  /** The text, all in the default format, as `text` sets it. */
  setText(text: string): void {
    this.revision++;
    this.literalReturns = null;
    this.text = normalize(text);
    this.mayHaveLinks = !!this.defaultFormat.url;
    this.formats = new Array(this.text.length).fill(this.defaultFormat);
    this.changed?.();
  }

  /** The default without the link an HTML left open, as any HTML set next has it, the same one too. */
  unlinkDefault(): void {
    if (this.fallback.url) {
      this.defaultFormat = { ...this.fallback, url: "", target: "" };
    }
  }

  /** The default `format`, kept where it is the same, for a layout to stay current. */
  adoptDefault(format: CharFormat): void {
    if (!same(format, this.fallback)) {
      this.defaultFormat = format;
    }
  }

  /**
   * `text` in place of [begin, end), as typed: in the format of the
   * character before, else of the one it replaces, else the default; or, a
   * script's, in `given`.
   */
  replace(begin: number, end: number, text: string, given: CharFormat | null = null): void {
    const scripted = given !== null;
    this.revision++;
    const inserted = normalize(text);
    if (this.literalReturns || (scripted && text.includes("\r"))) {
      const previous = this.literalReturns?.source ?? this.text.replaceAll("\r", "\n");
      const source =
        previous.slice(0, begin) +
        (scripted ? text : inserted.replaceAll("\r", "\n")) +
        previous.slice(end);
      this.literalReturns = source.includes("\r") ? { source } : null;
    }

    const format = given ?? this.formats[begin - 1] ?? this.formats[begin] ?? this.defaultFormat;
    this.mayHaveLinks ||= !!format.url;
    this.text = this.text.slice(0, begin) + inserted + this.text.slice(end);
    // Not splice with the formats spread: a long text would be more arguments than a call takes.
    this.formats = this.formats
      .slice(0, begin)
      .concat(new Array(inserted.length).fill(format), this.formats.slice(end));
    this.changed?.();
  }

  /** What [begin, end) has in common: each value null where its characters differ; the default's for none. */
  formatOf(begin: number, end: number): PartialFormat {
    const first = this.formats[begin] ?? this.defaultFormat;
    const out = { ...first, size: Math.trunc(first.size) } as PartialFormat;
    let previous: CharFormat | undefined;
    for (let i = begin + 1; i < end; i++) {
      const f = this.formats[i];
      if (f === previous) {
        continue;
      }

      previous = f;
      if (out.size !== Math.trunc(f.size)) {
        out.size = null;
      }

      for (const k of RANGE_KEYS) {
        const v = out[k];
        if (
          v !== null &&
          (k === "tabStops"
            ? v !== f.tabStops && (v as number[]).join() !== f.tabStops.join()
            : v !== f[k])
        ) {
          (out as Record<string, unknown>)[k] = null;
        }
      }
    }

    return out;
  }

  /** [begin, end) cut where the format changes: each run's [from, to). */
  runs(begin: number, end: number): [number, number][] {
    const out: [number, number][] = [];
    for (let i = begin; i < end; i++) {
      const last = out[out.length - 1];
      if (last && same(this.formats[i - 1], this.formats[i])) {
        last[1] = i + 1;
      } else {
        out.push([i, i + 1]);
      }
    }

    return out;
  }

  /** [begin, end) given what `change` sets, as setTextFormat does. */
  setFormat(change: PartialFormat, begin: number, end: number): void {
    this.revision++;
    this.mayHaveLinks ||= !!change.url;
    const made = new Map<CharFormat, CharFormat>();
    for (let i = begin; i < end; i++) {
      const old = this.formats[i];
      let next = made.get(old);
      if (!next) {
        next = applied(old, change);
        made.set(old, next);
      }

      this.formats[i] = next;
    }

    this.changed?.();
  }

  /** The runs of each paragraph: its text up to a \r, in runs of one format. */
  private paragraphs(): { format: CharFormat; text: string }[][] {
    const out: { format: CharFormat; text: string }[][] = [];
    let runs: { format: CharFormat; text: string }[] = [];
    let start = 0;
    for (let i = 0; i < this.text.length; i++) {
      const format = this.formats[i];
      const first = this.formats[start];
      // Only the first run writes paragraph attributes. A change to a margin
      // or bullet mid-line does not close and reopen its inline HTML tags.
      if (
        first !== format &&
        format !== this.formats[i - 1] &&
        (fontDifference(first, format) || styleDifference(first, format))
      ) {
        runs.push({ format: first, text: this.text.slice(start, i) });
        start = i;
      }

      if (this.text.charCodeAt(i) === 13) {
        runs.push({ format: this.formats[start], text: this.text.slice(start, i) });
        out.push(runs);
        runs = [];
        start = i + 1;
      }
    }

    if (start < this.text.length) {
      runs.push({ format: this.formats[start], text: this.text.slice(start) });
      out.push(runs);
    }

    return out;
  }

  /** The text as htmlText gives it. */
  toHtml(): string {
    const out: string[] = [];
    for (const runs of this.paragraphs()) {
      const first = runs[0].format;
      const block: string[] = [];
      const extra: string[] = [];
      for (const [key, name] of [
        ["leftMargin", "LEFTMARGIN"],
        ["rightMargin", "RIGHTMARGIN"],
        ["indent", "INDENT"],
        ["leading", "LEADING"],
        ["blockIndent", "BLOCKINDENT"],
      ] as const) {
        if (first[key] !== 0) {
          extra.push(`${name}="${Math.trunc(first[key])}"`);
        }
      }

      if (first.tabStops.length) {
        extra.push(`TABSTOPS="${first.tabStops.join(",")}"`);
      }

      // A bullet's paragraph is an LI alone, with no P.
      block.push(first.bullet ? "<LI>" : `<P ALIGN="${first.align.toUpperCase()}">`);

      block.push(`<FONT ${fontAttributes(first, null)}>`);
      let current = first;
      let fonts: OpenFonts | undefined;
      for (const { format, text } of runs) {
        const difference = format === current ? null : fontDifference(format, current);
        if (difference) {
          fonts ??= new OpenFonts(first, difference);
          const closed = fonts.enter(format);
          block.push(
            closed ? "</FONT>".repeat(closed) : `<FONT ${fontAttributes(format, current)}>`,
          );
        }

        current = format;
        let run = escapeHtml(text);
        if (format.underline) {
          run = `<U>${run}</U>`;
        }

        if (format.italic) {
          run = `<I>${run}</I>`;
        }

        if (format.bold) {
          run = `<B>${run}</B>`;
        }

        // From SWF 8 an image is inside its link.
        const image = format.image ?? "";
        if (this.swfVersion >= 8) {
          run = image + run;
        }

        if (format.url) {
          run = `<A HREF="${escapeHtml(format.url)}" TARGET="${escapeHtml(format.target)}">${run}</A>`;
        }

        block.push(this.swfVersion < 8 ? image + run : run);
      }

      block.push("</FONT>".repeat(fonts?.stack.length ?? 1));
      block.push(first.bullet ? "</LI>" : "</P>");
      out.push(
        extra.length
          ? `<TEXTFORMAT ${extra.join(" ")}>${block.join("")}</TEXTFORMAT>`
          : block.join(""),
      );
    }

    return out.join("");
  }

  /**
   * htmlText set: tags read as Flash reads them, each run in the format
   * its tags give over the default; a paragraph's end and a BR end a line
   * only in a multiline field. With `styles`, a style sheet's, each tag
   * takes its tag's and class's styles. From SWF 7 an IMG with a SRC is a
   * space of size 2 that keeps its attributes. The format at the HTML's
   * end, which tags left open still tell, is the default from then on.
   */
  setHtml(
    html: string,
    multiline: boolean,
    trimTrailingBreak = false,
    styles: ((selector: string) => PartialFormat | null) | null = null,
    legacyFontCap: boolean | (() => boolean) = this.legacyHtmlFontCap,
  ): void {
    this.revision++;
    this.unlinkDefault();
    let text = "";
    const condense = this.condenseWhite;
    const legacy = this.swfVersion < 8;
    multiline ||= this.swfVersion < 7;
    const acrossTags = condense && !legacy;
    let skipSpace = true;
    let links = false;
    let lastFont = this.defaultFormat;
    let paragraph: "closed" | "plain" | "styled" = "closed";
    const formats: CharFormat[] = [];
    const stack: CharFormat[] = [this.defaultFormat];
    const top = () => stack[stack.length - 1];
    const add = (s: string, format: CharFormat) => {
      text += s;
      if (acrossTags) {
        const last = s.charCodeAt(s.length - 1);
        skipSpace = last === 32 || last === 9 || last === 10 || last === 13;
      }

      links ||= !!format.url;
      for (let k = 0; k < s.length; k++) {
        formats.push(format);
      }
    };
    const line = () => {
      if (multiline) {
        add("\n", top());
      }
    };
    // Under a sheet, the elements a style displays: a tag of the sheet's
    // own is a block unless inline, ending its line when closed by name, as
    // adl has it (the corpus's `edittext_stylesheet_display`); one displayed
    // as none hides what it holds until then.
    type StyledTag = { name: string; block: boolean; hides: boolean; carry: boolean };
    const open: (string | StyledTag)[] = [];
    let hidden = 0;

    let at = 0;
    while (at < html.length) {
      const start = html.indexOf("<", at);
      const end = start < 0 ? html.length : start;
      if (hidden === 0 && at < end) {
        let part = html.slice(at, end);
        // Flash condenses literal whitespace before expanding entities.
        // Through SWF 7 a node made entirely of literal whitespace disappears.
        if (!legacy || NON_HTML_SPACE.test(part)) {
          if (condense) {
            part = part.replace(HTML_SPACE_RUN, " ");
          }

          part = unescapeHtml(part);
          if (acrossTags && skipSpace) {
            part = part.replace(LEADING_HTML_SPACE, "");
          }

          if (part.length) {
            add(part, top());
          }
        }
      }

      if (start < 0) {
        break;
      }

      if (html.startsWith("<!--", start) || html.startsWith("<![CDATA[", start)) {
        const close = html.startsWith("<!--", start) ? "-->" : "]]>";
        const end = html.indexOf(close, start + 4);
        if (end < 0) {
          break;
        }

        at = end + close.length;
        continue;
      }

      if (html[start + 1] === "!" || html[start + 1] === "?") {
        HTML_DECLARATION.lastIndex = start;
        if (!HTML_DECLARATION.test(html)) {
          break;
        }

        at = HTML_DECLARATION.lastIndex;
        continue;
      }

      // Flash passes over unknown elements, but stops reading at an incomplete tag.
      HTML_TAG.lastIndex = start;
      const m = HTML_TAG.exec(html);
      if (!m) {
        break;
      }

      at = HTML_TAG.lastIndex;
      const closing = m[1] === "/";
      const name = m[2].toLowerCase();
      if (name === "br") {
        if (!closing) {
          line();
        }

        continue;
      }

      if (name === "img") {
        const image = closing || hidden || !this.takesImages ? null : imageOf(attributesOf(m[3]));
        if (image) {
          add(" ", { ...top(), size: 2, image });
        }

        continue;
      }

      const custom = !HTML_TAGS.has(name);
      if (custom && !styles) {
        continue;
      }

      const current = open[open.length - 1];
      const style = typeof current === "string" ? undefined : current;
      if (closing) {
        if (name === "span" || name === "font") {
          lastFont = top();
        }

        const matches = (style?.name ?? current) === name;
        // A crossed P end terminates the current paragraph and carries its
        // break format forward. The intervening element keeps its own end tag.
        if (name === "p" && paragraph !== "closed") {
          if (paragraph === "styled") {
            lastFont = top();
          }

          if (multiline || !matches) {
            // A paragraph break carries its paragraph's layout and the last FONT, SPAN
            // or styled block's character format.
            const end = inParagraph(lastFont, top());
            if (multiline) {
              add("\n", end);
            }

            if (!matches) {
              stack[stack.length - 1] = end;
            }
          }

          paragraph = "closed";
        }

        if (!matches) {
          continue;
        }

        open.pop();
        if (style) {
          hidden -= style.hides ? 1 : 0;
          if (style.carry) {
            lastFont = top();
          }

          if (style.block && !text.endsWith("\n") && !text.endsWith("\r")) {
            add("\n", top());
          }
        }

        if (name === "li" && !style?.hides) {
          line();
        }

        stack.pop();
        continue;
      }

      const attributes = attributesOf(m[3]);
      let f = { ...top() };
      if (name === "p") {
        paragraph = "plain";
      }

      if (styles) {
        // P, LI and A accept tag and class selectors. A SPAN takes only its
        // class, and a custom element only its tag.
        const named = name === "p" || name === "li" || name === "a";
        const selectors: string[] = [];
        if (custom || named) {
          selectors.push(name);
        }
        if (name === "a") {
          selectors.push("a:link");
        }
        if ((named || name === "span") && attributes.class) {
          selectors.push(`.${attributes.class.toLowerCase()}`);
        }

        let display = "block";
        let matched = false;
        for (const selector of selectors) {
          const style = styles(selector);
          if (style) {
            f = applied(f, { ...style, display: null });
            display = style.display ?? display;
            matched = true;
          }
        }

        if (custom && !matched) {
          continue;
        }

        if (matched && name === "p") {
          paragraph = "styled";
        }

        const hides = display === "none";
        open.push({
          name,
          block: custom && matched && display !== "inline",
          hides,
          carry: matched && (name === "li" || custom),
        });
        hidden += hides ? 1 : 0;
      } else {
        open.push(name);
      }

      switch (name) {
        case "p":
          if (attributes.align !== undefined) {
            const align = attributes.align.toLowerCase();
            f.align =
              align === "center" || align === "right" || align === "justify" ? align : "left";
          }
          break;
        case "font":
          if (attributes.face) {
            f.font = attributes.face;
          }

          if (attributes.size) {
            const size = htmlSize(attributes.size, f.size);
            if (size !== null) {
              if (size > 127 && typeof legacyFontCap === "function") {
                legacyFontCap = legacyFontCap();
              }
              f.size = size > 127 && legacyFontCap ? 127 : size;
            }
          }

          if (attributes.color) {
            f.color = htmlColor(attributes.color, f.color);
          }

          if (!legacy && attributes.letterspacing) {
            f.letterSpacing = Number(attributes.letterspacing) || 0;
          }

          if (!legacy && attributes.kerning) {
            f.kerning = attributes.kerning !== "0";
          }
          break;
        case "b":
          f.bold = true;
          break;
        case "i":
          f.italic = true;
          break;
        case "u":
          f.underline = true;
          break;
        case "a":
          f.url = attributes.href ?? "";
          f.target = attributes.target ?? "";
          break;
        case "li":
          if (!style?.hides && text.length && !text.endsWith("\n") && !text.endsWith("\r")) {
            line();
          }

          f.bullet = true;
          break;
        case "textformat":
          for (const [attribute, key] of [
            ["leftmargin", "leftMargin"],
            ["rightmargin", "rightMargin"],
            ["indent", "indent"],
            ["leading", "leading"],
            ["blockindent", "blockIndent"],
          ] as const) {
            if (attributes[attribute] !== undefined) {
              f[key] = Number(attributes[attribute]) || 0;
            }
          }

          if (attributes.tabstops) {
            f.tabStops = attributes.tabstops.split(",").map(Number);
          }
          break;
      }

      stack.push(f);
    }

    if (trimTrailingBreak && (text.endsWith("\n") || text.endsWith("\r"))) {
      text = text.slice(0, -1);
      formats.pop();
    }

    this.literalReturns = text.includes("\r") ? { source: text } : null;
    this.text = normalize(text);
    this.formats = formats;
    this.mayHaveLinks = links;
    this.adoptDefault(top());
    this.changed?.();
  }
}

type FontField =
  | "font"
  | "size"
  | "color"
  | "letterSpacing"
  | "kerning"
  | "bold"
  | "italic"
  | "underline"
  | "image"
  | "url"
  | "target";
type FontValue = CharFormat[FontField];

function fontDifference(a: CharFormat, b: CharFormat): FontField | null {
  if (a.font !== b.font) {
    return "font";
  }
  if (a.size !== b.size && !(Number.isNaN(a.size) && Number.isNaN(b.size))) {
    return "size";
  }
  if (a.color !== b.color && !(Number.isNaN(a.color) && Number.isNaN(b.color))) {
    return "color";
  }
  if (
    a.letterSpacing !== b.letterSpacing &&
    !(Number.isNaN(a.letterSpacing) && Number.isNaN(b.letterSpacing))
  ) {
    return "letterSpacing";
  }
  if (a.kerning !== b.kerning) {
    return "kerning";
  }

  return null;
}

function styleDifference(a: CharFormat, b: CharFormat): FontField | null {
  for (const key of ["bold", "italic", "underline", "url", "target", "image"] as const) {
    if (a[key] !== b[key]) {
      return key;
    }
  }

  return null;
}

/** Each index splits open FONTs by one differing attribute. Even a paragraph
 * with thousands of distinct styles takes at most eleven lookups per transition. */
interface FontIndex {
  key: FontField;
  entries: Map<FontValue, number | FontIndex>;
}

class OpenFonts {
  readonly stack: CharFormat[];
  private readonly root: FontIndex;

  constructor(first: CharFormat, key: FontField) {
    this.stack = [first];
    this.root = { key, entries: new Map([[first[key], 0]]) };
  }

  /** Reuse an ancestor opened with this font, style, link and image, or push a new FONT. */
  enter(format: CharFormat): number {
    let node = this.root;
    for (;;) {
      const value = format[node.key];
      const entry = node.entries.get(value);
      if (entry === undefined) {
        node.entries.set(value, this.stack.length);
        break;
      }

      if (typeof entry !== "number") {
        node = entry;
        continue;
      }

      const other = this.stack[entry];
      const key =
        format === other ? null : (fontDifference(format, other) ?? styleDifference(format, other));
      if (key) {
        node.entries.set(value, {
          key,
          entries: new Map([
            [other[key], entry],
            [format[key], this.stack.length],
          ]),
        });
        break;
      }

      const closed = this.stack.length - entry - 1;
      for (let i = this.stack.length - 1; i > entry; i--) {
        this.remove(this.root, this.stack[i]);
      }
      this.stack.length = entry + 1;

      return closed;
    }

    this.stack.push(format);
    return 0;
  }

  private remove(node: FontIndex, format: CharFormat): void {
    const value = format[node.key];
    const entry = node.entries.get(value);
    if (typeof entry === "object") {
      this.remove(entry, format);
      if (entry.entries.size > 0) {
        return;
      }
    }

    node.entries.delete(value);
  }
}

/** A FONT's attributes for `format`: all five for a paragraph's first run, else those that differ from `current`; "" for none. */
function fontAttributes(format: CharFormat, current: CharFormat | null): string {
  const out: string[] = [];
  if (!current || current.font !== format.font) {
    out.push(`FACE="${escapeHtml(format.font)}"`);
  }

  if (!current || current.size !== format.size) {
    out.push(`SIZE="${Math.trunc(format.size)}"`);
  }

  if (!current || current.color !== format.color) {
    out.push(
      `COLOR="#${(format.color >>> 0).toString(16).toUpperCase().padStart(6, "0").slice(-6)}"`,
    );
  }

  if (!current || current.letterSpacing !== format.letterSpacing) {
    out.push(`LETTERSPACING="${format.letterSpacing}"`);
  }

  if (!current || current.kerning !== format.kerning) {
    out.push(`KERNING="${format.kerning ? 1 : 0}"`);
  }

  return out.join(" ");
}

/** A leading sign makes the size relative only when it starts the attribute. */
function htmlSize(value: string, inherited: number): number | null {
  let i = 0;
  let c = value.charCodeAt(i);
  while (c === 32 || c === 9 || c === 10 || c === 13) {
    c = value.charCodeAt(++i);
  }

  const signed = c === 43 || c === 45;
  const relative = signed && i === 0;
  const negative = c === 45;
  if (signed) {
    i++;
  }

  const first = i;
  let size = 0;
  for (; i < value.length; i++) {
    const digit = value.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) {
      break;
    }

    size = (size * 10 + digit) | 0;
  }

  if (i === first) {
    return null;
  }

  // Flash wraps the size in signed 32-bit twips before applying the pixel limits.
  const twips = (relative ? Math.round(inherited * 20) : 0) + (negative ? -size : size) * 20;
  return Math.max(1, (twips | 0) / 20);
}

/** Flash reads a signed hexadecimal prefix after #, keeping its low 24 bits. */
function htmlColor(value: string, inherited: number): number {
  if (value.charCodeAt(0) !== 35) {
    return inherited;
  }

  let i = 1;
  let c = value.charCodeAt(i);
  while (c === 32 || (c >= 9 && c <= 13)) {
    c = value.charCodeAt(++i);
  }

  const negative = c === 45;
  if (negative || c === 43) {
    i++;
  }

  const first = i;
  let rgb = 0;
  for (; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const lower = code | 32;
    if (code >= 48 && code <= 57) {
      rgb = (rgb << 4) + code - 48;
    } else if (lower >= 97 && lower <= 102) {
      rgb = (rgb << 4) + lower - 87;
    } else {
      break;
    }
  }

  return i === first ? inherited : (negative ? -rgb : rgb) & 0xffffff;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeHtml(text: string): string {
  if (!text.includes("&")) {
    return text;
  }

  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number(name.slice(1));
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }

    const named: Record<string, string> = {
      amp: "&",
      lt: "<",
      gt: ">",
      quot: '"',
      apos: "'",
      nbsp: " ",
    };
    return named[name.toLowerCase()] ?? whole;
  });
}

/**
 * An IMG as Flash writes it, or null without a SRC, which drops the tag:
 * the attributes in this order, nothing in them escaped, and each number
 * the whole one its attribute begins with.
 */
function imageOf(attributes: Record<string, string>): string | null {
  const { src, id, align } = attributes;
  if (src === undefined) {
    return null;
  }

  const out = [`<IMG SRC="${src}"`];
  const number = (name: string) => {
    const value = Number.parseInt(attributes[name.toLowerCase()] ?? "", 10);
    if (!Number.isNaN(value)) {
      out.push(`${name}="${value | 0}"`);
    }
  };
  number("WIDTH");
  number("HEIGHT");
  if (id !== undefined) {
    out.push(`ID="${id}"`);
  }

  if (align !== undefined) {
    out.push(`ALIGN="${align === "right" ? "right" : "left"}"`);
  }

  number("VSPACE");
  number("HSPACE");
  if (attributes.checkpolicyfile?.toLowerCase() === "true") {
    out.push('CHECKPOLICYFILE="true"');
  }

  return `${out.join(" ")}>`;
}

/** A tag's attributes by lower-case name, the last of each. */
function attributesOf(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (source.length) {
    HTML_ATTRIBUTE.lastIndex = 0;
    for (let m = HTML_ATTRIBUTE.exec(source); m; m = HTML_ATTRIBUTE.exec(source)) {
      out[m[1].toLowerCase()] = unescapeHtml(m[2] ?? m[3]);
    }
  }

  return out;
}
