// What AS3's and AVM1's imports share (ImportAssets and ImportAssets2): the
// imports a SWF asks for, and the importer given the characters it takes,
// each made with its own SWF's library.
import { isAs3, readImports, readSwf, type Swf, tags } from "@swf2es/format";
import type { Character, Library } from "./display/timeline.js";
import { resolve } from "./scripting/loads.js";

/** An imported SWF, with its library. */
export interface Imported {
  url: string;
  swf: Swf;
  library: Library;
}

/** A character an importer takes: the id it gives it, and the library it is made with. */
export interface Taken {
  id: number;
  character: Character;
  library: Library;
}

/** One ImportAssets tag: the SWF's URL, resolved, and the characters taken, each the exporter's name under an id of the importer's. */
export interface ImportTag {
  url: string;
  assets: { id: number; name: string }[];
  /** Where the tag's body is in the importer's bytes, which its #initclip is ordered by. */
  at: number;
}

/**
 * The imports of `swf`, at `base`, in tag order; one of no URL fetches
 * nothing (the corpus's empty_url). An AVM1 SWF up to 7 imports by
 * ImportAssets and one from 8 by ImportAssets2, and neither by the other's
 * tag (Flash Player 32's projector and adl).
 */
function importsOf(swf: Swf, base: string): ImportTag[] {
  const wanted: ImportTag[] = [];
  const skipped = isAs3(swf)
    ? null
    : swf.header.version < 8
      ? tags.ImportAssets2
      : tags.ImportAssets;
  for (const tag of swf.tags) {
    if (
      tag.code !== skipped &&
      (tag.code === tags.ImportAssets || tag.code === tags.ImportAssets2)
    ) {
      const { url, assets } = readImports(swf.bytes, tag);
      if (url !== "") {
        wanted.push({ url: resolve(base, url), assets, at: tag.offset });
      }
    }
  }

  return wanted;
}

/** One import of a SWF: what was made of the SWF it names, the characters it takes and where its tag is. */
export interface ImportEdge<T> {
  from: T;
  assets: ImportTag["assets"];
  at: number;
}

/**
 * Every SWF the imports of `swf`, at `url`, reach, each read once by
 * `read`, by URL; `known` names one already made, whose imports are not
 * followed. A read waits on nothing but its own fetch, never on another
 * import's being made; one that fails is left out. An import's URL resolves
 * against `base`, or without one against that of the SWF that asks.
 */
export async function readImportGraph<R extends { swf: Swf }>(
  swf: Swf,
  url: string,
  read: (url: string) => Promise<R | null>,
  known: (url: string) => boolean,
  base?: string,
): Promise<Map<string, R>> {
  const found = new Map<string, R>();
  const seen = new Set([url]);
  const follow = async (from: Swf, at: string): Promise<void> => {
    await Promise.all(
      importsOf(from, base ?? at).map(async (asked) => {
        if (seen.has(asked.url) || known(asked.url)) {
          return;
        }

        seen.add(asked.url);

        const next = await read(asked.url);
        if (next) {
          found.set(asked.url, next);
          await follow(next.swf, asked.url);
        }
      }),
    );
  };

  await follow(swf, url);

  return found;
}

/**
 * The imports of `swf`, at `url`, made in dependency order from the graph
 * readImportGraph read: each SWF once, by `make`, from what its own
 * imports made, or taken from `made`, where it already is. An import of a
 * SWF up the chain, which imports the one importing it, is left out. URLs
 * resolve against `base` as readImportGraph's do.
 *
 * The walk is synchronous, so `make` is called for a SWF only once its
 * imports' have been, and what it returns, a promise where making waits,
 * can wait only on what was made before it. No wait reaches back to a
 * SWF still being made, in this walk or another sharing `made`'s cache, so
 * a cycle of imports cannot deadlock.
 */
export function walkImports<R extends { swf: Swf }, T>(
  swf: Swf,
  url: string,
  graph: ReadonlyMap<string, R>,
  made: (url: string) => T | undefined,
  make: (url: string, read: R, imports: ImportEdge<T>[]) => T,
  base?: string,
): ImportEdge<T>[] {
  const chain = new Set([url]);
  const done = new Map<string, T>();
  const visit = (from: Swf, at: string): ImportEdge<T>[] => {
    const edges: ImportEdge<T>[] = [];

    for (const asked of importsOf(from, base ?? at)) {
      if (chain.has(asked.url)) {
        continue;
      }

      let it = done.get(asked.url) ?? made(asked.url);
      if (it === undefined) {
        const read = graph.get(asked.url);
        if (!read) {
          continue;
        }

        chain.add(asked.url);
        it = make(asked.url, read, visit(read.swf, asked.url));
        chain.delete(asked.url);
      }

      done.set(asked.url, it);
      edges.push({ from: it, assets: asked.assets, at: asked.at });
    }

    return edges;
  };

  return visit(swf, url);
}

/** An imported SWF's bytes read; null for no SWF, which Flash plays on without (the corpus's avm1_non_swf_import). */
export function readImported(bytes: Uint8Array): Swf | null {
  try {
    return readSwf(bytes);
  } catch {
    return null;
  }
}

/**
 * The importer given what it takes from one SWF: every font, which its
 * fields find by name, and each character it names under its own id, made
 * with the library it came from, a field of it that names an imported font
 * by id shown in that font. An id the importer defines itself stays its own.
 */
export function take(library: Library, from: Library, taken: Taken[]): void {
  for (const character of from.characters.values()) {
    if (character.type === "font") {
      library.fonts.add(character.font);
    }
  }

  for (const { id, character, library: own } of taken) {
    if (library.characters.has(id)) {
      continue;
    }

    library.characters.set(id, character);
    library.origins ??= new Map();
    library.origins.set(character, own);
  }

  for (const character of library.characters.values()) {
    if (character.type !== "text" || character.font || character.definition.fontId === null) {
      continue;
    }

    const font = library.characters.get(character.definition.fontId);
    if (font?.type === "font") {
      character.font = font;
    }
  }
}
