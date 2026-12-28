// One set of AVM1's builtins with the player's classes on its `_global`
// (docs/avm1.md, "Two sets of builtins"). Flash Player keeps two for as
// long as it runs, one for the SWFs up to version 6 and one for those from
// 7: what a script puts on `_global`, Object.prototype or a class's
// prototype is there for the SWFs of its own set alone. The movie makes
// one as a SWF first needs it (Avm1.builtinsFor), so a movie whose SWFs
// are all of one kind has one.
import { avm1 } from "@swf2es/runtime";
import type { Avm1 } from "./avm1.js";
import { RegisteredClasses } from "./classes.js";
import { accessibilityObject } from "./globals/Accessibility.js";
import { bitmapDataClass, bitmapObject, storeOf } from "./globals/BitmapData.js";
import { buttonClass } from "./globals/Button.js";
import { colorClass } from "./globals/Color.js";
import { contextMenuClasses } from "./globals/ContextMenu.js";
import { externalInterfaceClass } from "./globals/ExternalInterface.js";
import { fileReferenceClasses } from "./globals/FileReference.js";
import { type FilterFaces, filtersPackage } from "./globals/filters.js";
import { flashPackage } from "./globals/geom.js";
import { keyObject, mouseObject } from "./globals/Key.js";
import { loadVarsClass } from "./globals/LoadVars.js";
import { localConnectionClass } from "./globals/LocalConnection.js";
import { movieClipClass } from "./globals/MovieClip.js";
import { movieClipLoaderClass } from "./globals/MovieClipLoader.js";
import { cameraClass, microphoneClass, netStreamClass, videoClass } from "./globals/media.js";
import { netConnectionClass } from "./globals/NetConnection.js";
import { selectionObject } from "./globals/Selection.js";
import { sharedObjectClass } from "./globals/SharedObject.js";
import { soundClass } from "./globals/Sound.js";
import { type StageHost, stageObject } from "./globals/Stage.js";
import { styleSheetClass } from "./globals/StyleSheet.js";
import { systemObject } from "./globals/System.js";
import { textFieldClass } from "./globals/TextField.js";
import { textFormatClass } from "./globals/TextFormat.js";
import { textPackage } from "./globals/TextRenderer.js";
import { textSnapshotClass } from "./globals/TextSnapshot.js";
import { videoPrototype } from "./globals/Video.js";
import { xmlClass } from "./globals/XML.js";
import { xmlNodeClass } from "./globals/XMLNode.js";
import { xmlSocketClass } from "./globals/XMLSocket.js";
import { fillPrototype } from "./prototypes.js";

type Value = avm1.Value;

/** A class whose objects the player makes, whose prototype its constructor fills. */
interface FaceClass {
  readonly constr: avm1.Avm1Function;
  readonly proto: avm1.Avm1Object;
  readonly fill?: (proto: avm1.Avm1Object) => void;
}

export class Builtins {
  /** Object.registerClass's classes, which clips of their symbols are constructed as. */
  readonly classes: RegisteredClasses;
  /** The filter objects a display object's `filters` reads. */
  readonly filterFaces: FilterFaces;
  /** Its broadcasters, whose listeners the player tells of the keys, the pointer, the stage and the focus. */
  readonly keyFace: avm1.Avm1Object;
  readonly mouseFace: avm1.Avm1Object;
  readonly stageFace: avm1.Avm1Object;
  readonly selectionFace: avm1.Avm1Object;
  readonly textField: FaceClass;
  private readonly movieClip: FaceClass;
  private readonly button: FaceClass;
  private readonly video: FaceClass;
  private readonly xml: avm1.Avm1Function;
  private readonly sharedObjects: { flush(version: number): void };

  constructor(
    private readonly movie: Avm1,
    readonly realm: avm1.Realm,
    /** Whether it is the set of the SWFs from version 7, not of those up to 6. */
    readonly late: boolean,
    /** The version its classes are made for. */
    readonly version: number,
    stage: StageHost,
  ) {
    const g = realm.global;
    const { capture, input } = movie;
    this.classes = new RegisteredClasses(late);
    this.movieClip = movieClipClass(this, movie);
    g.define("MovieClip", this.movieClip.constr, avm1.DONT_ENUM);
    this.button = buttonClass(this);
    g.define("Button", this.button.constr, avm1.DONT_ENUM);
    this.textField = textFieldClass(this, movie);
    g.define("TextField", this.textField.constr, avm1.DONT_ENUM);
    this.textField.constr.define(
      "StyleSheet",
      styleSheetClass(realm, movie),
      avm1.DONT_ENUM | avm1.VERSION_7,
    );
    g.define("TextFormat", textFormatClass(realm, movie), avm1.DONT_ENUM);
    this.keyFace = keyObject(realm, input, version);
    g.define("Key", this.keyFace, avm1.DONT_ENUM);
    this.mouseFace = mouseObject(realm, input, version);
    g.define("Mouse", this.mouseFace, avm1.DONT_ENUM);
    this.stageFace = stageObject(realm, stage);
    g.define("Stage", this.stageFace, avm1.DONT_ENUM);
    this.selectionFace = selectionObject(realm, movie, version);
    g.define("Selection", this.selectionFace, avm1.DONT_ENUM);
    g.define("Color", colorClass(realm, movie), avm1.DONT_ENUM);
    const sharedObjects = sharedObjectClass(this, movie);
    this.sharedObjects = sharedObjects;
    g.define("SharedObject", sharedObjects.constr, avm1.DONT_ENUM);
    g.define("Sound", soundClass(realm, movie.media), avm1.DONT_ENUM);
    const xmlNodes = xmlNodeClass(realm);
    g.define("XMLNode", xmlNodes.constr, avm1.DONT_ENUM);
    this.xml = xmlClass(realm, movie, xmlNodes);
    g.define("XML", this.xml, avm1.DONT_ENUM);
    g.define("LocalConnection", localConnectionClass(this, movie), avm1.DONT_ENUM);
    g.define("LoadVars", loadVarsClass(realm, movie), avm1.DONT_ENUM);
    g.define("XMLSocket", xmlSocketClass(realm, movie, this.xml), avm1.DONT_ENUM);
    g.define("NetConnection", netConnectionClass(this, movie, movie.remoting), avm1.DONT_ENUM);
    g.define("NetStream", netStreamClass(realm, movie.remoting), avm1.DONT_ENUM);
    g.define("Camera", cameraClass(realm, capture), avm1.DONT_ENUM);
    g.define("Microphone", microphoneClass(realm, capture), avm1.DONT_ENUM);
    this.filterFaces = this.flashClasses();
    realm.Object.define(
      "registerClass",
      realm.method((_, args, v) => this.classes.registerClass(args, v)),
      avm1.DONT_ENUM | avm1.DONT_DELETE | avm1.READ_ONLY,
    );
    g.define("MovieClipLoader", movieClipLoaderClass(realm, movie, version), avm1.DONT_ENUM);
    g.define("PrintJob", movie.printing.printJobClass(realm), avm1.DONT_ENUM);
    const menus = contextMenuClasses(realm);
    g.define("ContextMenu", menus.ContextMenu, avm1.DONT_ENUM);
    g.define("ContextMenuItem", menus.ContextMenuItem, avm1.DONT_ENUM);
    this.video = videoClass(realm, capture);
    g.define("Video", this.video.constr, avm1.DONT_ENUM);
    g.define("Accessibility", accessibilityObject(realm), avm1.DONT_ENUM);
    const { platform, screen, sandboxType } = movie;
    g.define(
      "System",
      systemObject(realm, platform, screen, movie.debugger, version, sandboxType, (url) =>
        movie.policyFile(url),
      ),
      avm1.DONT_ENUM,
    );
    // Last, as Flash defines it: _global's names are enumerated from the last defined.
    g.define("TextSnapshot", textSnapshotClass(realm, movie), avm1.DONT_ENUM);
  }

  /** `_global.flash`, its packages and their classes: what reads a display object's filters back. */
  private flashClasses(): FilterFaces {
    const { movie, realm, version } = this;
    const flash = flashPackage(realm, movie);
    flash.define("text", textPackage(realm), 0);
    flash.define("net", fileReferenceClasses(this, movie), 0);
    const external = new avm1.Avm1Object(realm.objectProto);
    external.define("ExternalInterface", externalInterfaceClass(realm, movie.external), 0);
    flash.define("external", external, 0);
    const display = avm1.get(flash, "display", version);
    const bitmapData = bitmapDataClass(realm, movie);
    if (display instanceof avm1.Avm1Object) {
      display.define("BitmapData", bitmapData, 0);
    }

    const bitmapProto = bitmapData.own("prototype", version)?.value;
    const filters = new avm1.Avm1Object(realm.objectProto);
    flash.define("filters", filters, 0);

    return filtersPackage(
      { realm, bitmapObject: (store) => bitmapObject(bitmapProto, store), storeOf },
      filters,
    );
  }

  /** The prototype a clip gets as it is made or a load fills it. */
  clipPrototype(): Value {
    return this.prototypeOf("MovieClip", this.movieClip);
  }

  buttonPrototype(): Value {
    return this.prototypeOf("Button", this.button);
  }

  fieldPrototype(): Value {
    return this.prototypeOf("TextField", this.textField);
  }

  videoPrototype(): Value {
    return videoPrototype(this.realm, this.video, this.version);
  }

  /**
   * The prototype a placed or created object of the class `name` gets:
   * `_global[name].prototype` as it is now (Flash Player 32), `own`'s where
   * a script left no object there. The class's own constructor fills it, as
   * Flash calls it for the object; one a script put in its place does not.
   */
  private prototypeOf(name: string, own: FaceClass): Value {
    const constr = this.realm.global.exact(name)?.value;
    const current =
      constr instanceof avm1.Avm1Function ? constr.exact("prototype")?.value : undefined;
    const proto = current instanceof avm1.Avm1Object ? current : own.proto;
    if (own.fill !== undefined && (constr === own.constr || proto === own.proto)) {
      fillPrototype(proto, own.fill);
    }

    return proto;
  }

  /** `self` made an XML document of `text` by the player's own XML class. */
  documentOf(self: avm1.Avm1Object, text: string, version: number): Value {
    return this.xml.callConstructor(self, [text], version, 0);
  }

  /** An XML document of `text`, of the player's own XML class whatever a script made `_global.XML`. */
  xmlDocument(text: string, version: number): Value {
    return this.realm.construct(this.xml, [text], version);
  }

  /**
   * The version the player tells its listeners at: the main SWF's where it
   * is of this set, as a SWF 5's movie tells the SWF 6s it loads; else one
   * of its own SWFs', by whose rules of case they are found.
   */
  get broadcastVersion(): number {
    const { version } = this.movie;
    return this.movie.builtins === this ? avm1.broadcastVersion(version) : this.late ? 8 : 6;
  }

  /** SharedObject writes what the scripts of its SWFs changed. */
  saveSharedObjects(): void {
    this.sharedObjects.flush(this.version);
  }
}
