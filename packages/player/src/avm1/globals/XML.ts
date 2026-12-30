// XML, AS1 and AS2's document, as Ruffle's (https://github.com/ruffle-rs/
// ruffle) core/src/avm1/globals/xml.rs has it: MIT OR Apache-2.0, Copyright
// (c) 2018-2022 Ruffle LLC and Ruffle contributors; where adl parts from
// Ruffle, as adl has it. An XML is an XMLNode, its document's root, with no
// name; parseXML replaces the root's children with what it reads, and on
// an error keeps what it read before, `status` the error's number. load
// and sendAndLoad go as LoadVars' do.
import { avm1 } from "@swf2es/runtime";
import { bytesFor, type NetRequest } from "../net.js";
import { fillPrototype } from "../prototypes.js";
import { integer } from "./fills.js";
import {
  addRequestHeader,
  FORM,
  headersOf,
  type LoadHost,
  postRequest,
  startLoad,
} from "./LoadVars.js";
import {
  bindNode,
  ELEMENT_NODE,
  nodeOf,
  serialize,
  TEXT_NODE,
  type Thrown,
  XmlNode,
  type XmlNodes,
} from "./XMLNode.js";

type Value = avm1.Value;
type Obj = avm1.Avm1Object;

// parseXML's statuses, as Flash 8 lists them.
const OK = 0;
const CDATA_NOT_TERMINATED = -2;
const DECL_NOT_TERMINATED = -3;
const DOCTYPE_NOT_TERMINATED = -4;
const COMMENT_NOT_TERMINATED = -5;
const ELEMENT_MALFORMED = -6;
const ATTRIBUTE_NOT_TERMINATED = -8;
const MISMATCHED_START = -9;
const MISMATCHED_END = -10;

/** The entities Flash knows by name, nbsp among them (adl). */
const NAMED: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  apos: "'",
  quot: '"',
  nbsp: " ",
};

/** An entity, `&...;`, decoded; null for one that is none, which is kept as it is. */
function entity(text: string): string | null {
  const body = text.slice(1, -1);
  if (Object.hasOwn(NAMED, body)) {
    return NAMED[body];
  }

  let digits: string;
  let radix: number;
  if (body.startsWith("#x")) {
    digits = body.slice(2);
    radix = 16;
  } else if (body.startsWith("#")) {
    digits = body.slice(1);
    radix = 10;
  } else {
    return null;
  }

  if (!(radix === 16 ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(digits)) {
    return null;
  }

  const code = Number.parseInt(digits, radix);
  return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? null : String.fromCodePoint(code);
}

/**
 * Text or an attribute's value with its entities decoded, each alone: a
 * bare `&` before one is kept, and `&&amp;` is `&&`, as Flash has them
 * (Ruffle's avm1_unescape); `&#X41;`, an unknown name, are kept as written.
 * `&#0;` ends the text, what follows it lost (Flash 32).
 */
function unescapeXml(text: string): string {
  if (!text.includes("&")) {
    return text;
  }

  const decoded = text.replace(/&[^;&]*;/g, (e) => entity(e) ?? e);
  const end = decoded.indexOf("\0");
  return end < 0 ? decoded : decoded.slice(0, end);
}

const isWhite = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";
const allWhite = (text: string) => /^[ \t\n\r]*$/.test(text);

/** What parsing found besides the tree. */
interface Parsed {
  status: number;
  xmlDecl: string | null;
  docTypeDecl: string | null;
}

/**
 * `text` read into `root`'s children as Flash reads it (adl): elements,
 * text, and CDATA as text; the XML declaration and DOCTYPE, in any case,
 * kept aside; comments dropped; text written as whitespace alone too where
 * `ignoreWhite`, though not CDATA nor entities of it. Empty CDATA makes a
 * node of no text (Flash 32). Any other `<?` is malformed, and any other
 * `<!` an element whose name starts with `!`. Attributes need no space between
 * them, and a name's first value is kept. An end tag that is not the open
 * element's is an error, of an unmatched start where it is the one's
 * around it. It stops at the first error, what it read before kept. `id` gets each
 * element with an `id` attribute.
 */
function parseXml(
  text: string,
  root: XmlNode,
  ignoreWhite: boolean,
  id: (value: string, node: XmlNode) => void,
  version: number,
): Parsed {
  const parsed: Parsed = { status: OK, xmlDecl: null, docTypeDecl: null };
  const open: XmlNode[] = [root];
  const top = () => open[open.length - 1];
  const addText = (value: string) => top().adopt(new XmlNode(TEXT_NODE, value), version);
  const fail = (status: number): Parsed => {
    parsed.status = status;
    return parsed;
  };
  const startsCaseless = (s: string, at: number) =>
    text.slice(at, at + s.length).toLowerCase() === s.toLowerCase();

  let i = 0;
  while (i < text.length) {
    if (text[i] !== "<") {
      let next = text.indexOf("<", i);
      if (next < 0) {
        next = text.length;
      }

      const written = text.slice(i, next);
      if (!(ignoreWhite && allWhite(written))) {
        addText(unescapeXml(written));
      }

      i = next;
      continue;
    }

    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end < 0) {
        return fail(COMMENT_NOT_TERMINATED);
      }

      i = end + 3;
      continue;
    }

    if (text.startsWith("<![CDATA[", i)) {
      const end = text.indexOf("]]>", i + 9);
      if (end < 0) {
        return fail(CDATA_NOT_TERMINATED);
      }

      addText(text.slice(i + 9, end));
      i = end + 3;
      continue;
    }

    if (startsCaseless("<!DOCTYPE", i)) {
      // Up to its >, past any <...> within it.
      let depth = 0;
      let end = -1;
      for (let j = i + 9; j < text.length && end < 0; j++) {
        if (text[j] === "<") {
          depth++;
        } else if (text[j] === ">") {
          if (depth === 0) {
            end = j;
          }

          depth--;
        }
      }

      if (end < 0) {
        return fail(DOCTYPE_NOT_TERMINATED);
      }

      parsed.docTypeDecl = text.slice(i, end + 1);
      i = end + 1;
      continue;
    }

    if (text.startsWith("<?", i)) {
      if (!startsCaseless("<?xml", i) || !isWhite(text[i + 5])) {
        return fail(ELEMENT_MALFORMED);
      }

      const end = text.indexOf("?>", i + 5);
      if (end < 0) {
        return fail(DECL_NOT_TERMINATED);
      }

      parsed.xmlDecl = text.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    if (text.startsWith("</", i)) {
      const end = text.indexOf(">", i + 2);
      if (end < 0) {
        return fail(ELEMENT_MALFORMED);
      }

      const name = text.slice(i + 2, end).replace(/[ \t\n\r]+$/, "");
      if (top().value !== name || open.length === 1) {
        // Of the element around the open one, it is that one's end tag that is missing.
        return fail(open.at(-2)?.value === name ? MISMATCHED_START : MISMATCHED_END);
      }

      open.pop();
      i = end + 1;
      continue;
    }

    // An element: its name, up to whitespace, > or />, then its attributes.
    let j = i + 1;
    while (j < text.length && !isWhite(text[j]) && text[j] !== ">" && !text.startsWith("/>", j)) {
      j++;
    }

    if (j === i + 1 || j >= text.length) {
      return fail(ELEMENT_MALFORMED);
    }

    const element = new XmlNode(ELEMENT_NODE, text.slice(i + 1, j));
    const names: string[] = [];
    const seen = new Set<string>();
    const values: string[] = [];
    let empty = false;
    for (;;) {
      while (isWhite(text[j])) {
        j++;
      }

      if (j >= text.length) {
        return fail(ELEMENT_MALFORMED);
      }

      if (text[j] === ">") {
        j++;
        break;
      }

      if (text.startsWith("/>", j)) {
        empty = true;
        j += 2;
        break;
      }

      const start = j;
      while (j < text.length && !isWhite(text[j]) && text[j] !== "=" && text[j] !== ">") {
        j++;
      }

      const name = text.slice(start, j);
      while (isWhite(text[j])) {
        j++;
      }

      if (name === "" || text[j] !== "=") {
        return fail(ELEMENT_MALFORMED);
      }

      j++;
      while (isWhite(text[j])) {
        j++;
      }

      const quote = text[j];
      if (quote !== '"' && quote !== "'") {
        return fail(ELEMENT_MALFORMED);
      }

      const close = text.indexOf(quote, j + 1);
      if (close < 0) {
        return fail(ATTRIBUTE_NOT_TERMINATED);
      }

      if (!seen.has(name)) {
        seen.add(name);
        names.push(name);
        values.push(unescapeXml(text.slice(j + 1, close)));
      }

      j = close + 1;
    }

    // Added last first, so that for..in, which lists the newest first, has them as written.
    for (let a = names.length - 1; a >= 0; a--) {
      element.attributes.define(names[a], values[a], 0);
    }

    for (let a = 0; a < names.length; a++) {
      if (names[a] === "id") {
        id(values[a], element);
      }
    }

    top().adopt(element, version);
    if (!empty) {
      open.push(element);
    }

    i = j;
  }

  return open.length > 1 ? fail(MISMATCHED_START) : parsed;
}

/**
 * The document of an XML object, whose root keeps the declarations: each
 * value of the kind its property is, whatever a script sets (Flash Player
 * 32).
 */
interface Document {
  root: XmlNode;
  status: number;
  ignoreWhite: boolean;
  contentType: string;
  /** Undefined until a load or a script sets it. */
  loaded: boolean | undefined;
}

/** Each XML object's document, whichever set of builtins made it, a subclass's through super() too. */
const documents = new WeakMap<Obj, Document>();

/** Whether XML's constructor made `o` a document. */
function isDocument(o: Obj): boolean {
  return documents.has(o);
}

/**
 * An XML document's text, which a message writes it as: its toString's,
 * but for what `thrown` keeps; undefined for an XMLNode that is none, null
 * for anything else.
 */
export function documentText(o: Obj, version: number, thrown: Thrown): string | null | undefined {
  const node = nodeOf(o);
  if (node === null) {
    return null;
  }

  return isDocument(o) ? serialize(node, version, thrown) : undefined;
}

/** `_global.XML`, given XMLNode's class. */
export function xmlClass(realm: avm1.Realm, host: LoadHost, nodes: XmlNodes): avm1.Avm1Function {
  const proto = new avm1.Avm1Object(nodes.proto);

  /**
   * An element of `id` read from code of SWF 8 on: on `self`'s idMap, an
   * object made for the first, or whatever object a script put there
   * (Flash Player 32).
   */
  const identified = (self: Obj, id: string, node: XmlNode, v: number) => {
    if (v < 8) {
      return;
    }

    const own = self.own("idMap", v) ?? self.define("idMap", new avm1.Avm1Object(), 0);
    if (own.value instanceof avm1.Avm1Object) {
      own.value.define(id, nodes.objectOf(node, v), 0);
    }
  };

  /** `text` read into the document of `self`, by its ignoreWhite. */
  const parse = (self: Obj, doc: Document, text: string, v: number) => {
    const parsed = parseXml(
      text,
      doc.root,
      doc.ignoreWhite,
      (id, node) => identified(self, id, node, v),
      v,
    );
    doc.status = parsed.status;
    if (parsed.xmlDecl !== null) {
      doc.root.xmlDecl = parsed.xmlDecl;
    }

    if (parsed.docTypeDecl !== null) {
      doc.root.docTypeDecl = parsed.docTypeDecl;
    }
  };

  /** The properties a new document's prototype gets, in Flash's order, which for..in reverses. */
  const properties = (o: Obj) => {
    /** `o[name]` given a getter and a setter over the value stored there, which new documents read. */
    const property = (
      name: string,
      get: (doc: Document) => Value,
      set: (doc: Document, value: Value, v: number) => void,
    ) => {
      const p = o.exact(name) ?? o.add(name, undefined, 0);
      p.flags = 0;
      p.get = realm.method((self) => {
        const doc = documents.get(self);
        return doc === undefined ? undefined : get(doc);
      });
      p.set = realm.method((self, args, v) => {
        const doc = documents.get(self);
        // Set to undefined, each stays as it is.
        if (doc !== undefined && args[0] !== undefined) {
          set(doc, args[0], v);
        }

        return undefined;
      });
    };

    property(
      "contentType",
      (doc) => doc.contentType,
      (doc, value, v) => {
        doc.contentType = avm1.stringOf(value, v);
      },
    );
    property(
      "docTypeDecl",
      (doc) => doc.root.docTypeDecl ?? undefined,
      (doc, value, v) => {
        doc.root.docTypeDecl = avm1.stringOf(value, v);
      },
    );
    property(
      "ignoreWhite",
      (doc) => doc.ignoreWhite,
      (doc, value, v) => {
        doc.ignoreWhite = avm1.toBoolean(value, v);
      },
    );
    property(
      "loaded",
      (doc) => doc.loaded,
      (doc, value, v) => {
        doc.loaded = avm1.toBoolean(value, v);
      },
    );
    property(
      "status",
      (doc) => doc.status,
      (doc, value, v) => {
        doc.status = integer(avm1.toNumber(value, v));
      },
    );
    property(
      "xmlDecl",
      (doc) => doc.root.xmlDecl ?? undefined,
      (doc, value, v) => {
        doc.root.xmlDecl = avm1.stringOf(value, v);
      },
    );
  };

  const constr = realm.classOf(
    proto,
    (self, args, v) => {
      // First, as the two are read as scripts stored them, no getter asked: that is still
      // there under the property on this prototype, and hidden by it on one further up.
      fillPrototype(self.proto, properties);
      const contentType = avm1.find(self, "contentType", v)?.value;
      const doc: Document = {
        root: new XmlNode(ELEMENT_NODE, null),
        status: OK,
        ignoreWhite: avm1.toBoolean(avm1.find(self, "ignoreWhite", v)?.value, v),
        contentType: contentType === undefined ? FORM : avm1.stringOf(contentType, v),
        loaded: undefined,
      };
      bindNode(self, doc.root);
      documents.set(self, doc);
      // No text, undefined or null, is no parse (adl: new XML(undefined) is empty).
      if (args[0] !== undefined && args[0] !== null) {
        parse(self, doc, avm1.stringOf(args[0], v), v);
      }

      return self;
    },
    () => undefined,
  );

  // In Flash's order, which for..in lists reversed (adl).
  const method = (name: string, fn: avm1.Native) => proto.define(name, realm.method(fn), 0);
  method("createElement", (self, args, v) => {
    if (!documents.has(self) || args.length === 0) {
      return undefined;
    }

    return nodes.objectOf(new XmlNode(ELEMENT_NODE, avm1.stringOf(args[0], v)), v);
  });
  method("createTextNode", (self, args, v) => {
    if (!documents.has(self) || args.length === 0) {
      return undefined;
    }

    return nodes.objectOf(new XmlNode(TEXT_NODE, avm1.stringOf(args[0], v)), v);
  });
  method("parseXML", (self, args, v) => {
    const doc = documents.get(self);
    if (doc === undefined) {
      return undefined;
    }

    doc.root.clear(v);

    if (args.length > 0) {
      parse(self, doc, avm1.stringOf(args[0], v), v);
    }

    return undefined;
  });
  method("load", (self, args, v) => {
    if (args[0] === null || !documents.has(self)) {
      return false;
    }

    const url = avm1.stringOf(args[0], v);
    startLoad(host, self, { url, method: "GET", headers: [], body: null }, v);
    return true;
  });
  // Flash 8's send: the document posted, its answer dropped; no window shows it.
  method("send", (self, args, v) => {
    const doc = documents.get(self);
    if (args.length === 0 || doc === undefined) {
      return false;
    }

    // True whatever becomes of it, as sendAndLoad's is (the corpus's allow_networking).
    host.net.send(postOf(self, args[0], doc.root, v));
    return true;
  });
  method("sendAndLoad", (self, args, v) => {
    const doc = documents.get(self);
    const target = args[1];
    if (args[0] === null || doc === undefined || !(target instanceof avm1.Avm1Object)) {
      return undefined;
    }

    startLoad(host, target, postOf(self, args[0], doc.root, v), v);
    return true;
  });
  method("onLoad", () => undefined);
  method("onData", (self, args, v) => {
    const src = args[0];
    if (src === undefined) {
      realm.callHandler(self, "onLoad", [false], v);
    } else {
      avm1.callMember(self, "parseXML", [avm1.stringOf(src, v)], v);
      avm1.set(self, "loaded", true, v);
      realm.callHandler(self, "onLoad", [true], v);
    }

    return undefined;
  });
  method("getBytesLoaded", (self, _, v) => avm1.get(self, "_bytesLoaded", v));
  method("getBytesTotal", (self, _, v) => avm1.get(self, "_bytesTotal", v));
  method("addRequestHeader", (self, args, v) => addRequestHeader(self, args, v));

  /** `self`'s document posted to `url` as its contentType, with its request headers. */
  const postOf = (self: Obj, url: Value, root: XmlNode, v: number): NetRequest => {
    const type = avm1.stringOf(avm1.get(self, "contentType", v), v);
    return postRequest(
      avm1.stringOf(url, v),
      [...headersOf(self), ["Content-Type", type]],
      bytesFor(serialize(root, v), v),
    );
  };

  return constr;
}
