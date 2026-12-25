// What SymbolClass binds: the character, and its library, a class makes
// when a script constructs it, a display object's or a resource's (bitmap,
// bytes, sound, font); the fonts scripts register; and the decodes of
// identical sounds, which the libraries alive share.
import {
  readDefinedId,
  readImports,
  readSymbolClass,
  readVideoStream,
  type Sound,
  type Swf,
  tags,
} from "@swf2es/format";
import type { avm2 } from "@swf2es/runtime";
import { symbolStore } from "../bitmap/bitmap.js";
import {
  BitmapObject,
  ButtonObject,
  Container,
  type DisplayObject,
  displayFor,
  EMPTY_TIMELINE,
  MovieClip,
  ShapeObject,
  TextObject,
  VideoObject,
} from "../display/display.js";
import type {
  AnyFontCharacter,
  BitmapCharacter,
  Character,
  DisplayCharacter,
  Library,
  SoundCharacter,
} from "../display/timeline.js";
import type { DecodedSound } from "../media/audio.js";
import type { Scripting } from "../scripting.js";
import { FontSet } from "../text/fonts.js";

type AsObject = avm2.AsObject;

/** What SymbolClass bound a class to: a character of a SWF's library. */
interface Symbol {
  character: Character;
  library: Library;
}

/**
 * The display classes whose instances a script makes of the symbol bound to
 * their class, and what it must be. Any other, a Shape, a Video or a Loader,
 * is made as one of an unbound class; a TextField takes an edit text's bounds.
 */
const DISPLAY_SYMBOLS = new Map<string, DisplayCharacter["type"]>([
  ["flash.display::Sprite", "sprite"],
  ["flash.display::SimpleButton", "button"],
  ["flash.display::Bitmap", "bitmap"],
]);

interface SharedAudio {
  definition: WeakRef<Sound>;
  decoded: DecodedSound | null;
  pending: Promise<DecodedSound> | null;
  serial: number;
}

/** The ids the tags of `swf`'s first frame define or import characters by, whether or not the player reads them. */
function firstFrameIds(swf: Swf): Set<number> {
  const ids = new Set<number>();
  for (const t of swf.tags) {
    if (t.code === tags.ShowFrame) {
      break;
    }

    if (t.code === tags.ImportAssets || t.code === tags.ImportAssets2) {
      for (const { id } of readImports(swf.bytes, t).assets) {
        ids.add(id);
      }
    } else {
      const id = readDefinedId(swf.bytes, t);
      if (id !== null) {
        ids.add(id);
      }
    }
  }

  return ids;
}

/**
 * The video stream `swf` defines as `id`, if it does: a character an AS3
 * SWF's library leaves out, as its frames are not decoded, but which a class
 * bound to it is bound to all the same.
 */
function videoStream(swf: Swf, id: number): Character | undefined {
  for (const t of swf.tags) {
    if (t.code === tags.DefineVideoStream && readDefinedId(swf.bytes, t) === id) {
      return { type: "video", ...readVideoStream(swf.bytes, t), views: new Set() };
    }
  }

  return undefined;
}

export class Symbols {
  private readonly audioEntries = new WeakMap<SoundCharacter, SharedAudio>();
  private readonly sharedAudio = new Map<number, SharedAudio[]>();
  private readonly sharedAudioGone = new FinalizationRegistry<{
    hash: number;
    entry: SharedAudio;
    serial: number;
  }>(({ hash, entry, serial }) => {
    if (entry.serial !== serial || entry.definition.deref()) {
      return;
    }

    this.removeSharedAudio(hash, entry);
  });
  /**
   * The character, and its SWF's library, each class SymbolClass bound
   * makes, for a `new` of the class from a script: by the module that
   * defines the class, as the SWF's domain found it, then its name, so a
   * class of the same name in another domain has its own; `unbound` for a
   * name nothing defined when it was bound. Weakly, by the module: a SWF
   * let go takes its symbols with it.
   */
  private readonly symbols = new WeakMap<avm2.Abc, Map<string, Symbol>>();
  private readonly unbound = new Map<string, Symbol>();
  /** The library of the SWF each loaded SWF's document class is of, by module and name as `symbols`. */
  private readonly documents = new WeakMap<avm2.Abc, Map<string, Library>>();
  /**
   * The font sets of the libraries whose embedded fonts have been made
   * visible to this player, for the fonts registered later. Weakly, so
   * that a SWF let go is not kept for them; but by the set, not the
   * library, as a text field keeps only its library's set, and a field
   * kept from a SWF otherwise let go still takes the fonts registered.
   */
  private readonly fontSets = new Set<WeakRef<FontSet>>();
  private readonly fontSetsSeen = new WeakSet<FontSet>();
  /** Font classes explicitly registered by scripts, in registration order. */
  readonly registeredFonts = new Map<AsObject, AnyFontCharacter>();

  constructor(private readonly s: Scripting) {}

  /** SymbolClass: bind the SWF's characters to their classes, in its library. */
  bind(swf: Swf, library: Library): void {
    const domain = library.domain ?? this.s.mainDomain;
    const inFirstFrame = firstFrameIds(swf);
    let firstFrame = true;
    for (const t of swf.tags) {
      if (t.code === tags.ShowFrame) {
        firstFrame = false;
      } else if (t.code === tags.SymbolClass) {
        for (const [id, name] of readSymbolClass(swf.bytes, t)) {
          const qualified = qualify(name);
          const character = library.characters.get(id) ?? videoStream(swf, id);
          // A character keeps the class first bound to it, as in Flash: a later
          // frame's SymbolClass that binds the id again, as a preloader's second
          // frame binding its program's own document class to 0, changes neither
          // the root's class nor what places of it make (the symbol-class-rebound
          // case). The class is still bound to the character, for a script's new.
          if (!library.classes.has(id)) {
            library.classes.set(id, qualified);
          }

          // An id the first frame defines nothing by binds the root, as 0
          // does: Flash Player 32 and adl make the first class bound to 0 or
          // to such an id the document class, one before 0 included (the
          // corpus's symbol_class_root_not_zero), also where a later frame
          // defines the id. The ids are the tags', not the library's, which
          // has no character for a tag the player reads none of.
          if (firstFrame && !inFirstFrame.has(id) && !library.classes.has(0)) {
            library.classes.set(0, qualified);
          }

          if (character) {
            const abc = this.s.rt.definingAbc(qualified, domain);
            let byName = abc ? this.symbols.get(abc) : this.unbound;
            if (!byName) {
              byName = new Map();
              this.symbols.set(abc as avm2.Abc, byName);
            }

            // A class keeps the symbol first bound to it: another SWF that
            // binds it, one that finds it in a parent's domain, makes its own
            // timeline's instances of it but not a script's (the corpus's
            // loader_duplicate_class).
            if (!byName.has(qualified)) {
              byName.set(qualified, { character, library });
            }
          }
        }
      }
    }

    if (library !== this.s.library && !this.s.air) {
      this.bindDocument(library, domain);
    }
  }

  /**
   * A loaded SWF's document class, which a script's `new` gives that SWF's
   * main timeline in Flash Player (displayFor); in AIR, a clip of no frames.
   */
  private bindDocument(library: Library, domain: avm2.Domain): void {
    const name = library.classes.get(0);
    const abc = name === undefined ? null : this.s.rt.definingAbc(name, domain);
    if (name === undefined || !abc) {
      return;
    }

    let byName = this.documents.get(abc);
    if (!byName) {
      byName = new Map();
      this.documents.set(abc, byName);
    }

    if (!byName.has(name)) {
      byName.set(name, library);
    }
  }

  /** What `traits` or its nearest bound base was bound to, if any is. */
  private nearest(traits: SymbolTraits): Symbol | null {
    for (let t: SymbolTraits | null = traits; t; t = t.base as SymbolTraits | null) {
      const symbol = this.symbolOf(t);
      if (symbol) {
        return symbol;
      }
    }

    return null;
  }

  /**
   * Error #2136, with which Flash refuses to make an instance of a class
   * bound to a character of another kind than its own, a ByteArray's to a
   * video's: naming the SWF whose code runs, not the class's (adl;
   * tests/unit/player/scripting/symbols.test.ts).
   */
  private mismatched(): avm2.Value {
    return this.s.rt.error("Error", 2136, this.s.code.runningUrl() ?? this.s.url);
  }

  /** The bitmap a class SymbolClass bound is of, if `traits` or a base is one's. */
  bitmapSymbol(traits: SymbolTraits): BitmapCharacter | null {
    const character = this.nearest(traits)?.character;
    if (character && character.type !== "bitmap") {
      throw this.mismatched();
    }

    return character ?? null;
  }

  /**
   * The bytes of the DefineBinaryData a class SymbolClass bound, if
   * `traits` or a base is one's: one buffer for all its instances, which
   * see each other's writes, as Flash's.
   */
  binarySymbol(traits: SymbolTraits): Uint8Array<ArrayBuffer> | null {
    const character = this.nearest(traits)?.character;
    if (!character) {
      return null;
    }

    if (character.type !== "binary") {
      throw this.mismatched();
    }

    character.shared ??= new Uint8Array(character.data);
    return character.shared;
  }

  /** A DefineSound a class or one of its bases was bound to. */
  soundSymbol(traits: SymbolTraits): SoundCharacter | null {
    const character = this.nearest(traits)?.character;
    if (character && character.type !== "sound") {
      throw this.mismatched();
    }

    return character ?? null;
  }

  /** The DefineFont a Font a script makes is of, as fontSymbol finds it. */
  madeFont(traits: SymbolTraits): AnyFontCharacter | null {
    const font = this.fontSymbol(traits);
    if (!font && this.nearest(traits)) {
      throw this.mismatched();
    }

    return font;
  }

  /** A DefineFont a class or one of its bases was bound to. */
  fontSymbol(traits: SymbolTraits): AnyFontCharacter | null {
    const character = this.nearest(traits)?.character;
    return character?.type === "font" || character?.type === "fontCff" ? character : null;
  }

  /**
   * The font a field's font class names: the one the class registered, as
   * Font.registerFont from another SWF makes it, else the font SymbolClass
   * bound the class to where `domain` defines it; null for neither.
   */
  classFont(name: string, domain: avm2.Domain): AnyFontCharacter | null {
    const qualified = qualify(name);
    for (const [cls, font] of this.registeredFonts) {
      if (cls.$it?.name === qualified) {
        return font;
      }
    }

    if (!this.s.rt.definingAbc(qualified, domain)) {
      return null;
    }

    const traits = this.s.rt.classNamed(qualified, domain).$it as SymbolTraits | undefined;
    return traits ? this.fontSymbol(traits) : null;
  }

  /**
   * What a timeline's place by class name (PlaceObject3's HasClassName)
   * makes: the character, and its library, SymbolClass bound the class or
   * its nearest bound base to, from whichever SWF bound it, the class as
   * `domain` finds it. Its instance is of the class bound to that
   * character, a base's for an unbound subclass, as in Flash
   * (`placed-by-class`). Null for a class no domain defines, or one bound
   * to no display character, where Flash places nothing.
   */
  placedSymbol(
    name: string,
    domain: avm2.Domain,
  ): { character: DisplayCharacter; library: Library } | null {
    const qualified = qualify(name);
    if (!this.s.rt.definingAbc(qualified, domain)) {
      return null;
    }

    const traits = this.s.rt.classNamed(qualified, domain).$it as SymbolTraits | undefined;
    const symbol = traits && this.nearest(traits);
    if (!symbol) {
      return null;
    }

    const character = symbol.character;
    return character.type === "binary" ||
      character.type === "font" ||
      character.type === "fontCff" ||
      character.type === "sound"
      ? null
      : { character, library: symbol.library };
  }

  /** Keep a SWF's own fonts and fonts registered elsewhere available to its fields. */
  addFontLibrary(library: Library): void {
    if (this.fontSetsSeen.has(library.fonts)) {
      return;
    }

    for (const ref of this.fontSets) {
      if (!ref.deref()) {
        this.fontSets.delete(ref);
      }
    }

    this.fontSetsSeen.add(library.fonts);
    this.fontSets.add(new WeakRef(library.fonts));
    for (const font of this.registeredFonts.values()) {
      if (font.type === "font") {
        library.fonts.add(font.font);
      }
    }
  }

  /** Make a registered font available to fields made by every loaded SWF. */
  registerFont(cls: AsObject, font: AnyFontCharacter): void {
    if (
      this.registeredFonts.has(cls) ||
      [...this.registeredFonts.values()].some(
        (registered) =>
          registered.name.toLowerCase() === font.name.toLowerCase() &&
          registered.type === font.type &&
          registered.bold === font.bold &&
          registered.italic === font.italic,
      )
    ) {
      return;
    }

    this.registeredFonts.set(cls, font);
    for (const ref of this.fontSets) {
      const fonts = ref.deref();
      if (!fonts) {
        this.fontSets.delete(ref);
      } else if (font.type === "font") {
        fonts.add(font.font);
      }
    }
  }

  /** Decode a sound on first play; live libraries can share an identical decode. */
  soundClip(character: SoundCharacter): Promise<DecodedSound> | null {
    if (!this.s.audio) {
      return null;
    }

    const own = this.audioEntries.get(character);
    if (own?.pending) {
      return own.pending;
    }

    const ownDecoded = own?.decoded;
    if (ownDecoded) {
      return Promise.resolve(ownDecoded);
    }

    const definition = character.definition;
    const hash = soundHash(definition);
    for (const entry of this.sharedAudio.get(hash) ?? []) {
      const prior = entry.definition.deref();
      if (!prior || !sameSound(prior, definition)) {
        continue;
      }

      const decoded = entry.decoded;
      const clip = entry.pending ?? (decoded ? Promise.resolve(decoded) : null);
      if (clip) {
        entry.definition = new WeakRef(definition);
        this.sharedAudioGone.register(definition, {
          hash,
          entry,
          serial: ++entry.serial,
        });
        this.audioEntries.set(character, entry);
        return clip;
      }
    }

    const entry: SharedAudio = {
      definition: new WeakRef(definition),
      decoded: null,
      pending: null,
      serial: 1,
    };
    const audio = this.s.audio;
    const clip = Promise.resolve().then(() => audio.decode(definition));
    entry.pending = clip;
    const matches = this.sharedAudio.get(hash) ?? [];
    matches.push(entry);
    this.sharedAudio.set(hash, matches);
    this.sharedAudioGone.register(definition, { hash, entry, serial: 1 });
    void clip.then(
      (decoded) => {
        entry.decoded = decoded;
        entry.pending = null;
      },
      () => this.removeSharedAudio(hash, entry),
    );
    this.audioEntries.set(character, entry);
    return clip;
  }

  private removeSharedAudio(hash: number, entry: SharedAudio): void {
    const matches = this.sharedAudio.get(hash)?.filter((candidate) => candidate !== entry) ?? [];
    if (matches.length > 0) {
      this.sharedAudio.set(hash, matches);
    } else {
      this.sharedAudio.delete(hash);
    }
  }

  /** What SymbolClass bound the class of `traits` to, if anything: by its defining module, then its name. */
  private symbolOf(traits: SymbolTraits): Symbol | undefined {
    const abc = traits.abc as avm2.Abc | null | undefined;
    return (abc && this.symbols.get(abc)?.get(traits.name)) ?? this.unbound.get(traits.name);
  }

  /** A new plain BitmapData of a bitmap's pixels, as a Bitmap of the bitmap gets. */
  bitmapDataOf(character: BitmapCharacter): AsObject {
    const data = this.s.rt.construct(
      this.s.rt.classNamed("flash.display::BitmapData"),
      1,
      1,
    ) as AsObject;
    data.$store = symbolStore(character);
    return data;
  }

  /**
   * `character` where an instance a script makes of the class of `traits`,
   * bound to it, is made of it (DISPLAY_SYMBOLS); #2136 where its class
   * takes one of another kind.
   */
  private displayedBy(traits: SymbolTraits, character: Character): DisplayCharacter | null {
    for (let t: SymbolTraits | null = traits; t; t = t.base as SymbolTraits | null) {
      if (t.name === "flash.text::TextField") {
        return character.type === "text" ? character : null;
      }

      const kind = DISPLAY_SYMBOLS.get(t.name);
      if (kind) {
        if (character.type !== kind) {
          throw this.mismatched();
        }

        return character;
      }
    }

    return null;
  }

  /**
   * The display object for an instance a script makes with `new`: the
   * character of a class SymbolClass bound, if the class or a base of it
   * is one, else an empty clip, shape or container by the nearest base;
   * #2012 for a class only the player makes, as Flash refuses it.
   */
  displayFor(traits: SymbolTraits): DisplayObject {
    const library: Library = this.s.library ?? {
      characters: new Map(),
      root: EMPTY_TIMELINE,
      classes: new Map(),
      construct: null,
      constructLater: null,
      constructPlaced: null,
      uncaught: null,
      removing: null,
      fonts: new FontSet(this.s.deviceFonts),
    };
    for (let t: SymbolTraits | null = traits; t; t = t.base as SymbolTraits | null) {
      const symbol = this.symbolOf(t);
      const character = symbol && this.displayedBy(t, symbol.character);
      if (symbol && character) {
        if (character.type === "text") {
          // A new linked TextField has its symbol's bounds, but not its timeline's initial text.
          const creator = this.s.code.codeLibrary() ?? library;
          return new TextObject(character, false, symbol.library, creator.version);
        }

        const display = displayFor(character, symbol.library, false, "script");
        // A bound button a script makes has its states, as a timeline's does.
        if (display instanceof ButtonObject && character.type === "button") {
          // Named before them, as a timeline's is.
          display.name = `instance${++this.s.instances}`;
          this.s.makeButtonStates(display, character, symbol.library);
        }

        return display;
      }

      const abc = t.abc as avm2.Abc | null | undefined;
      const document = abc ? this.documents.get(abc)?.get(t.name) : undefined;
      if (document) {
        return new MovieClip(document.root, document, "script");
      }

      switch (t.name) {
        case "flash.display::SimpleButton":
          return new ButtonObject();
        case "flash.display::MovieClip":
          return new MovieClip(EMPTY_TIMELINE, library, "script");
        case "flash.display::Shape":
          return new ShapeObject(null, "script");
        case "flash.display::Sprite":
        case "flash.display::Loader":
          return new Container("script");
        // What reaches it past the classes above only the player makes: DisplayObject,
        // InteractiveObject, DisplayObjectContainer, Stage and TextLine; a timeline's
        // MorphShape and StaticText; an AVM1 SWF's load's AVM1Movie (requestLoad). A
        // script's subclass of one is refused before this, as restricted
        // (abstract-classes.ts), or cannot be, the class being final.
        case "flash.display::DisplayObject":
        case "flash.display::MorphShape":
        case "flash.text::StaticText":
        case "flash.display::AVM1Movie":
          throw this.s.rt.cantInstantiate(traits.name);
        case "flash.display::Bitmap":
          return new BitmapObject(null);
        case "flash.media::Video":
          return new VideoObject();
        case "flash.text::TextField":
          return new TextObject(null, true, this.s.code.codeLibrary() ?? library);
      }
    }

    return new Container("script");
  }
}

/** Compare the bytes too: a 32-bit hash only narrows a bucket, never decides identity. */
function sameSound(a: Sound, b: Sound): boolean {
  if (
    a.format !== b.format ||
    a.sampleRate !== b.sampleRate ||
    a.sampleSize !== b.sampleSize ||
    a.channels !== b.channels ||
    a.sampleCount !== b.sampleCount ||
    a.seekSamples !== b.seekSamples ||
    a.data.length !== b.data.length
  ) {
    return false;
  }

  for (let i = 0; i < a.data.length; i++) {
    if (a.data[i] !== b.data[i]) {
      return false;
    }
  }

  return true;
}

function soundHash(sound: Sound): number {
  let hash = 0x811c9dc5;
  for (const value of [
    sound.format,
    sound.sampleRate,
    sound.sampleSize,
    sound.channels,
    sound.sampleCount,
    sound.seekSamples,
  ]) {
    hash = Math.imul(hash ^ value, 0x01000193);
  }

  // By index: a sound's data runs to megabytes.
  const data = sound.data;
  for (let i = 0; i < data.length; i++) {
    hash = Math.imul(hash ^ data[i], 0x01000193);
  }

  return hash >>> 0;
}

/** A class's traits as the symbol lookups read them: its name, its module, its base's. */
interface SymbolTraits {
  name: string;
  abc?: unknown;
  base: unknown;
}

/** "pkg.Name", as SymbolClass writes a class, as "pkg::Name". */
function qualify(name: string): string {
  const i = name.lastIndexOf(".");
  return i < 0 ? name : `${name.slice(0, i)}::${name.slice(i + 1)}`;
}
