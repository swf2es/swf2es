// SharedObject, AS1 and AS2's local kind, as Ruffle's (https://github.com/
// ruffle-rs/ruffle) core/src/avm1/globals/shared_object.rs and
// core/src/avm1/amf.rs have it: MIT OR Apache-2.0, Copyright (c) 2018-2022
// Ruffle LLC and Ruffle contributors. Its data is kept in the host's
// storage as the .sol file Flash writes for AVM1, AMF0, under the key AS3's
// SharedObject uses (playerglobal/flash/net/SharedObject.ts), so that
// one SWF's saves are found whichever AVM reads them.
//
// A .sol file: 0x00BF, the length of what follows, "TCSO", 00 04 00 00 00
// 00, the name (u16 length, UTF-8), the AMF version as a u32 (0 here), then
// each of the data's properties: its name (u16 length), its AMF0 value, a 0.
import { avm1 } from "@swf2es/runtime";
import { AMF3_KEY, type SharedObjectStorage, sharedObjectPath } from "../../hosts.js";
import { put, Reader, Writer } from "../amf.js";
import type { Builtins } from "../builtins.js";
import type { Thrown } from "./XMLNode.js";

const encoder = new TextEncoder();

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

/** What SharedObject reads of the movie. */
export interface SharedObjectHost {
  /** The main SWF's URL, used to migrate same-origin child default saves. */
  readonly url: string;
  /** The SWF whose code is running, whose URL keys its objects. */
  currentSwf(): { readonly url: string };
  /** The sandbox the host placed the main SWF in, to separate localWithNetwork saves. */
  readonly sandboxType: string;
  readonly storage: SharedObjectStorage;
  /** Whether the movie reaches nothing, not its saves either (allowNetworking "none"). */
  readonly net: { readonly offline: boolean };
  /** An XML document's text, which a .sol file writes it as, what a script throws kept in `thrown`; null or undefined for anything else. */
  xmlText(o: Obj, thrown: Thrown): string | null | undefined;
}

/** What a name may not hold, white space included: getLocal then gives null (Flash Player 32 allows %, as AS3's). */
const BAD_NAME = /[~&\\;:"',<>?#\s]/;

/**
 * The .sol file of `data` under `name`: empty for no properties, as Flash
 * writes none. What a script's toString throws as an XML's text is made is
 * kept in `thrown`, the file whole all the same.
 */
function serialize(
  set: Builtins,
  host: SharedObjectHost,
  name: string,
  data: Value,
  version: number,
  thrown: Thrown = { error: null },
): Uint8Array {
  if (!(data instanceof avm1.Avm1Object)) {
    return new Uint8Array(0);
  }

  const typedName = (c: Value) => set.classes.registeredName(c);
  const xmlText = (o: Obj) => host.xmlText(o, thrown) ?? null;
  const body = new Writer(typedName, version, data, null, Infinity, xmlText);
  // Each property a name, a value and a 0, the object's own references shared across them.
  const entry = new Writer(typedName, version, data, null, Infinity, xmlText);
  for (const key of avm1.keys(data, version).reverse()) {
    const v = avm1.find(data, key, version)?.get ? undefined : avm1.get(data, key, version);
    if (v instanceof avm1.Avm1Function) {
      continue;
    }

    entry.name(key);
    entry.value(v);
    entry.bytes(0);
  }

  if (entry.size === 0) {
    return new Uint8Array(0);
  }

  const title = encoder.encode(name).subarray(0, 0xffff);
  body.bytes(0x00, 0xbf);
  body.u32(0);
  body.bytes(0x54, 0x43, 0x53, 0x4f, 0, 4, 0, 0, 0, 0);
  body.u16(title.length);
  body.push(title);
  body.u32(0);
  body.push(entry.finish());

  const file = body.finish();

  new DataView(file.buffer).setUint32(2, file.length - 6);
  return file;
}

/** Thrown to refuse a file of dates, a script's function in the place of `_global.Date`. */
const SCRIPT_DATE = Symbol("a script's Date");

/**
 * What makes a file's dates: the class `_global.Date` gives, looked up once and by a file
 * with a date alone. It is Flash's own of the time, or another native class's made of
 * nothing; undefined where it is no function or is hidden from the SWF; and the whole file
 * is refused, SCRIPT_DATE thrown, for a script's (the corpus's shared_object_deserialize_*).
 */
function datesOf(realm: avm1.Realm, version: number): (time: number) => Value {
  let constr: Value;
  let found = false;
  return (time) => {
    if (!found) {
      constr = avm1.get(realm.global, "Date", version);
      found = true;
    }

    if (constr === realm.Date.constr) {
      return realm.construct(constr, [time], version);
    }

    if (constr instanceof avm1.Avm1Function && constr.construct === null) {
      throw SCRIPT_DATE;
    }

    return realm.construct(constr, [], version);
  };
}

/**
 * The data a .sol file holds, its typed objects' constructors not yet run (the reader's
 * construct()), or null for one that is not AMF0's or whose bytes cannot be read.
 */
function deserialize(
  set: Builtins,
  bytes: Uint8Array,
  version: number,
): { data: Obj; reader: Reader } | null {
  if (bytes.length < 18 || bytes[0] !== 0x00 || bytes[1] !== 0xbf) {
    return null;
  }

  const { realm } = set;
  const reader = new Reader(bytes, realm, version, true, Infinity, {
    date: datesOf(realm, version),
    xml: (text) => set.xmlDocument(text, version),
    typed: (name) => set.classes.registeredClass(name),
  });
  const data = realm.newObject(version);
  try {
    reader.at = 16;
    reader.name();
    // An AMF3 file, AS3's, is not AS2's to read.
    if (reader.u32() !== 0) {
      return null;
    }

    while (reader.at < bytes.length) {
      const key = reader.name();
      put(data, key, reader.value(), version);
      // The 0 after each value.
      reader.at++;
    }
  } catch (error) {
    // Bytes that cannot be read, which the reader and its DataView throw as a RangeError;
    // anything else is the player's or a script's, and goes on as any script's would.
    if (error instanceof RangeError) {
      return null;
    }

    throw error;
  }

  return { data, reader };
}

const FIXED = avm1.DONT_ENUM | avm1.DONT_DELETE;
/**
 * Marker suffix recording that a child's default save no longer falls back to a same-origin
 * loader's key: a zero-length value, so a storage host must keep an empty value as present.
 */
const MIGRATED_KEY = "#migrated";
const MIGRATED = new Uint8Array(0);

/** An object getLocal made. */
interface Entry {
  /**
   * The builtins whose class names its save has: those it was first asked
   * for by, then those whose `flush` last wrote it (Flash Player 32).
   */
  set: Builtins;
  o: Obj;
  name: string;
  /** What it was last read or written as. */
  saved: Uint8Array;
  /** Whether it is a loaded child's own save, asked for by default or by the child's path. */
  childOwn: boolean;
  /** Whether that save may fall back to its loader's now. */
  migrates: boolean;
  /**
   * Whether it was asked for by a path alone and not cleared since: a default
   * lookup, which knows of older keys, may still find what that one did not.
   */
  byPath: boolean;
  /**
   * Finds its save, throwing where storage does; null once storage has told
   * what the save is, or that there is none.
   */
  unread: (() => Uint8Array | null) | null;
  /** Whether its save's dates could not be made (SCRIPT_DATE), which getLocal then gives undefined for. */
  refused: boolean;
}

/**
 * The objects a movie's scripts have open: one for each file and for each
 * remote name, whichever set of builtins asks for it again, so that what
 * SWFs of both kinds save in one file is one object's (Flash Player 32).
 */
export class OpenObjects {
  readonly local = new Map<string, Entry>();
  readonly remote = new Map<string, Obj>();

  constructor(readonly host: SharedObjectHost) {}

  entryOf(self: Obj): Entry | undefined {
    for (const entry of this.local.values()) {
      if (entry.o === self) {
        return entry;
      }
    }

    return undefined;
  }

  /** The .sol file of `entry`'s data as it is now, its classes named as `set` names them. */
  file(entry: Entry, v: number, set = entry.set, thrown?: Thrown): Uint8Array {
    return serialize(set, this.host, entry.name, avm1.get(entry.o, "data", v), v, thrown);
  }

  /** Whether a script changed an object's data since it was last read or written. */
  changed(entry: Entry, v: number): boolean {
    try {
      return !sameBytes(this.file(entry, v), entry.saved);
    } catch {
      return true;
    }
  }

  /**
   * Reads an object's save into its data, unless it was read already. False where storage
   * throws, or where it no longer does but the script has changed the data without having
   * seen the save: the save is then not to be written over or removed. Flash Player 32
   * starts such an object empty too, and leaves the file it cannot read.
   */
  readSave(entry: Entry, v: number): boolean {
    if (entry.unread === null) {
      return true;
    }

    let stored: Uint8Array | null;
    try {
      stored = entry.unread();
    } catch {
      return false;
    }

    // Bytes that are no save, Flash writes over.
    let read: ReturnType<typeof deserialize>;
    try {
      read = stored && deserialize(entry.set, stored, v);
      entry.refused = false;
    } catch (error) {
      if (error === SCRIPT_DATE) {
        entry.refused = true;
        return false;
      }

      throw error;
    }

    if (read && this.changed(entry, v)) {
      return false;
    }

    entry.unread = null;
    if (read) {
      const data = avm1.get(entry.o, "data", v) as Obj;
      for (const p of read.data.ownProperties()) {
        // Not the constructor and prototype any object is made with.
        if ((p.flags & avm1.DONT_ENUM) === 0) {
          put(data, p.name, p.value, v);
        }
      }

      // Before the typed objects' constructors run, so that one that stops the script leaves
      // the object holding all that was read, for a flush to write again.
      entry.saved = this.file(entry, v);
      read.reader.construct();
      entry.saved = this.file(entry, v);
    }

    return true;
  }

  /** `file`, of `set`'s names, kept as `entry`'s save, false where it cannot be; `known`, whether the one there was read. */
  write(entry: Entry, file: Uint8Array, set: Builtins, known: boolean): boolean {
    if (file.length === 0) {
      return true;
    }

    // Flash says true here, having written a file beside the one it cannot replace.
    if (!known) {
      return false;
    }

    const { storage } = this.host;
    for (const [key, e] of this.local) {
      if (e === entry) {
        try {
          storage.set(key, file);
        } catch {
          return false;
        }

        dropAmf3(storage, key);
        if (e.migrates) {
          markMigrated(storage, key);
        }
      }
    }

    entry.saved = file;
    entry.set = set;
    return true;
  }

  /**
   * Flash wrote each open object as its SWF went: what a script changed since it was read or
   * written. Never a removal: an object whose stored file could not be read starts empty.
   */
  flush(version: number): void {
    const { storage } = this.host;
    for (const [key, entry] of this.local) {
      try {
        const file = this.file(entry, version);
        if (file.length && !sameBytes(file, entry.saved) && this.readSave(entry, version)) {
          storage.set(key, file);
          dropAmf3(storage, key);
          if (entry.migrates) {
            markMigrated(storage, key);
          }

          entry.saved = file;
        }
      } catch {
        // One that cannot be written keeps the others from nothing.
      }
    }
  }
}

/** `_global.SharedObject`, whose natives give and take the movie's `objects`. */
export function sharedObjectClass(set: Builtins, objects: OpenObjects): Obj {
  const { realm } = set;
  const { host, local, remote } = objects;
  const proto = new avm1.Avm1Object(realm.objectProto);
  const constr = realm.nativeClassOf(
    proto,
    (self) => self,
    () => undefined,
  );

  const method = (name: string, f: avm1.Native) =>
    proto.define(name, realm.method(f), FIXED | avm1.VERSION_6);
  const stub = () => undefined;

  constr.define(
    "getLocal",
    realm.method((_, args, v) => {
      const name = avm1.stringOf(args[0], v);
      if (name === "" || BAD_NAME.test(name) || host.net.offline) {
        return null;
      }

      const currentUrl = host.currentSwf().url;
      let url: URL;
      try {
        url = new URL(currentUrl, "file:///");
      } catch {
        return null;
      }

      // `true` alone: Flash converts nothing else to it (the corpus's shared_object_secure).
      const secure = args[2] === true;
      if (secure && url.protocol !== "https:") {
        return null;
      }

      // The SWF's own path by default; a path it names must lead to the SWF, as AS3's.
      const own = url.pathname.endsWith("/") ? `${url.pathname}[swf]` : url.pathname;
      const explicitPath = args.length > 1 && typeof args[1] === "string";
      let path = own;
      if (explicitPath) {
        const normal = sharedObjectPath(own, args[1] as string);
        if (normal === null) {
          return null;
        }

        path = normal;
      }

      // Flash puts localWithNetwork saves under #localWithNet, apart from localWithFile.
      const localNet = host.sandboxType === "localWithNetwork" && !/^https?:$/i.test(url.protocol);
      const domain = localNet ? "#localWithNet" : url.host;
      const key = `${domain}${path.startsWith("/") ? "" : "/"}${path}/${name}${secure ? "#secure" : ""}`;
      if (key.split("/").some((part) => part.startsWith("."))) {
        return null;
      }

      const read = (entry: Entry): Value => {
        objects.readSave(entry, v);
        if (!entry.refused) {
          return entry.o;
        }

        // Not kept: the next call reads the save again.
        local.delete(key);
        return undefined;
      };

      const known = local.get(key);
      if (known && (explicitPath || !known.byPath)) {
        return read(known);
      }

      // Only a same-origin child's own save can fall back to its loader's key now. Whether
      // a child is same-origin is its loader's to decide, so any child's clear marks its key
      // (a same-origin loader may open it later), but only one that may fall back marks it
      // as it writes. The key is the child's however the script named it.
      const childOwn = path === own && currentUrl !== host.url;
      let mainUrl: URL | null = null;
      if (childOwn) {
        try {
          const main = new URL(host.url, "file:///");
          mainUrl = sameOrigin(main, url) ? main : null;
        } catch {
          // A malformed main URL has no save to fall back to.
        }
      }

      const named = explicitPath ? (args[1] as string) : own;
      // Any read that throws leaves the save unknown: a move or a fall back to an older one then
      // could put it in the place of the newer.
      const find = (): Uint8Array | null => {
        let stored = host.storage.get(key);
        // Desktop localWithNetwork SWFs previously wrote under their host (e.g.
        // file/<token>/x.swf/name); move only default own-path saves, never "/"
        // or directory keys, so clear() sticks.
        if (stored === null && !explicitPath && localNet) {
          const legacyKey = `${url.host}${own.startsWith("/") ? "" : "/"}${own}/${name}${secure ? "#secure" : ""}`;
          if (legacyKey !== key && !legacyKey.split("/").some((part) => part.startsWith("."))) {
            stored = host.storage.get(legacyKey);
            if (stored !== null) {
              try {
                host.storage.set(key, stored);
                host.storage.remove(legacyKey);
                dropAmf3(host.storage, legacyKey);
              } catch {
                // Keep the read bytes without deleting the old key if storage refuses writes.
              }
            }
          }
        }

        // Same-origin child SWFs loaded via loadMovie previously wrote default saves under
        // the main SWF's path; read that own-path save as a fallback until the child writes
        // or clears its own key, never "/" or directories, nor for the child's path given.
        if (
          stored === null &&
          !explicitPath &&
          mainUrl !== null &&
          host.storage.get(key + MIGRATED_KEY) === null
        ) {
          const mainOwn = mainUrl.pathname.endsWith("/")
            ? `${mainUrl.pathname}[swf]`
            : mainUrl.pathname;
          const mainSuffix = `${mainOwn.startsWith("/") ? "" : "/"}${mainOwn}/${name}${secure ? "#secure" : ""}`;
          const candidates = localNet
            ? [`${domain}${mainSuffix}`, `${mainUrl.host}${mainSuffix}`]
            : [`${mainUrl.host}${mainSuffix}`];
          for (const legacyKey of candidates) {
            if (legacyKey !== key && !legacyKey.split("/").some((part) => part.startsWith("."))) {
              stored = host.storage.get(legacyKey);
              if (stored !== null) {
                break;
              }
            }
          }
        }

        // swf2es 0.1.63 and earlier kept a directory named with a slash at its end apart, under
        // the path as named: move what it kept there.
        if (stored === null && named !== path && named.startsWith("/")) {
          const legacyKey = `${domain}${named}/${name}${secure ? "#secure" : ""}`;
          if (!legacyKey.split("/").some((part) => part.startsWith("."))) {
            stored = host.storage.get(legacyKey);
            if (stored !== null) {
              try {
                host.storage.set(key, stored);
                host.storage.remove(legacyKey);
                dropAmf3(host.storage, legacyKey);
              } catch {
                // Keep the read bytes without deleting the old key if storage refuses writes.
              }
            }
          }
        }

        return stored;
      };

      // Asked for by its path before, and now by default for the first time.
      if (known) {
        known.byPath = false;
        if (known.unread !== null || (known.saved.length === 0 && !objects.changed(known, v))) {
          known.unread = find;
        }

        return read(known);
      }

      const o = new avm1.Avm1Object(avm1.get(constr, "prototype", v));
      avm1.nativeObjects.add(o);
      const data = realm.newObject(v);
      // Read-only, as Flash's: a script that sets it leaves the data as it was.
      o.define("data", data, avm1.DONT_DELETE | avm1.READ_ONLY);
      const entry: Entry = {
        set,
        o,
        name,
        saved: serialize(set, host, name, data, v),
        childOwn,
        migrates: mainUrl !== null,
        byPath: explicitPath,
        unread: find,
        refused: false,
      };
      // Open before its save is read, whose typed objects' constructors may ask for it.
      local.set(key, entry);
      return read(entry);
    }),
    0,
  );
  // An object that never connects, no server's here: the same each time for one name, address
  // and persistence.
  constr.define(
    "getRemote",
    realm.method((_, args, v) => {
      if (host.net.offline) {
        return null;
      }

      const [name, address, persistence = false] = args;
      const key = JSON.stringify([name, address, persistence].map((a) => avm1.stringOf(a, v)));
      const known = remote.get(key);
      if (known !== undefined) {
        return known;
      }

      const o = new avm1.Avm1Object(avm1.get(constr, "prototype", v));
      avm1.nativeObjects.add(o);
      o.define("data", realm.newObject(v), avm1.DONT_DELETE | avm1.READ_ONLY);
      remote.set(key, o);
      return o;
    }),
    0,
  );
  constr.define("deleteAll", realm.method(stub), avm1.DONT_ENUM);
  constr.define("getDiskUsage", realm.method(stub), avm1.DONT_ENUM);

  // Written now: true, or false where storage refuses it, a full quota say, or where the save
  // there could not be read. Flash writes no empty one, and says it did.
  method("flush", (self, _, v) => {
    const entry = objects.entryOf(self);
    if (!entry) {
      return undefined;
    }

    const known = objects.readSave(entry, v);
    // Data nested too deep to write fails as a refused write does.
    const thrown: Thrown = { error: null };
    let file: Uint8Array;
    try {
      file = objects.file(entry, v, set, thrown);
    } catch {
      return false;
    }

    // What a script threw meanwhile is thrown once the file is written.
    const written = objects.write(entry, file, set, known);
    if (thrown.error !== null) {
      throw thrown.error;
    }

    return written;
  });
  // The file's size, header and all; 0 for none.
  method("getSize", (self, _, v) => {
    const entry = objects.entryOf(self);
    if (!entry) {
      return undefined;
    }

    try {
      return objects.file(entry, v, set).length;
    } catch {
      return 0;
    }
  });
  // Every property of the data deleted, and the file with them, but for one never read: a
  // script that found no save may clear what it takes to be an old one.
  method("clear", (self, _, v) => {
    const entry = objects.entryOf(self);
    const data = avm1.get(self, "data", v);
    if (data instanceof avm1.Avm1Object) {
      for (const key of avm1.keys(data, v)) {
        avm1.removeOwn(data, key, v);
      }
    }

    for (const [key, e] of local) {
      if (e === entry) {
        e.saved = new Uint8Array(0);
        e.byPath = false;
        if (e.unread !== null) {
          continue;
        }

        try {
          host.storage.remove(key);
        } catch {
          // Storage the host refuses keeps nothing to remove.
        }

        dropAmf3(host.storage, key);
        if (e.childOwn) {
          markMigrated(host.storage, key);
        }
      }
    }

    return undefined;
  });
  for (const name of ["connect", "send", "close", "setFps"]) {
    method(name, stub);
  }

  return constr;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }

  return true;
}

/** Whether two SWF URLs share an origin (for same-origin loader migration). */
function sameOrigin(a: URL, b: URL): boolean {
  if (/^https?:$/i.test(a.protocol) || /^https?:$/i.test(b.protocol)) {
    return a.origin === b.origin;
  }

  return a.protocol === b.protocol && a.host === b.host;
}

/** The AMF3 file AS3 may have kept for `key`, which the AMF0 one written there now replaces. */
function dropAmf3(storage: SharedObjectStorage, key: string): void {
  try {
    storage.remove(key + AMF3_KEY);
  } catch {
    // Storage the host refuses keeps nothing to remove.
  }
}

/** Record that a child's default save no longer falls back to a same-origin loader's key. */
function markMigrated(storage: SharedObjectStorage, key: string): void {
  try {
    storage.set(key + MIGRATED_KEY, MIGRATED);
  } catch {
    // Storage the host refuses keeps nothing to mark.
  }
}
