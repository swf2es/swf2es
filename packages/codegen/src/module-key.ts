/**
 * The texts whose SHA-256 names a compiled module in a cache, the player's
 * and the swf2es command's alike: an ABC's, and a SWF's action blocks'
 * (docs/architecture/modules.md, "Caching modules").
 */
import { isAirApiVersion } from "@swf2es/format";
import type { ActionBlocks, Codegen } from "./api.js";

/** The ABCs added to a compiler, by their indices: each one's hash, and whether it was added as a library. */
export interface AddedAbcs {
  readonly hashes: readonly string[];
  readonly builtins: readonly boolean[];
}

/**
 * The log's entries made while only the first `count` ABCs, the libraries,
 * were added, as a key names them: by the SHA-256 of libraryLog's text,
 * taken once, since they are the same in every later module's context.
 */
export interface LibraryDigest {
  count: number;
  digest: string;
}

/** The text whose SHA-256 is a LibraryDigest's, for ABC `index`, any added after the first `count`. */
export function libraryLog(codegen: Codegen, index: number, count: number): string {
  return codegen.context(index, 0, count)?.log ?? "";
}

/**
 * The text of ABC `index`'s module cache key, whose UTF-8's SHA-256 is the
 * key: what the module depends on, the compiler's identity, the API
 * version (only its series for a module whose domain sees libraries alone,
 * whose names take their versions from their marks and the series, so that
 * SWFs of several versions share the libraries' modules), every ABC its
 * domain sees, by hash and whether it is a library, those added after it
 * included, its own place among them, and the compiler's log about them
 * (see Codegen.context), the libraries' part by its digest once taken and
 * the rest by the chained digests of its blocks of entries but the last
 * few (see Codegen.keyContext). The player's module cache and the swf2es
 * command both key by it, so that the command's modules are the cache's.
 * Null where there is no context.
 */
export function moduleKey(
  codegen: Codegen,
  index: number,
  abcs: AddedAbcs,
  libraries: LibraryDigest | null,
): string | null {
  const context = codegen.keyContext(index, libraries?.count ?? 0);
  if (!context) {
    return null;
  }

  const version = codegen.apiVersion;
  const ofLibraries = context.abcs.every((i) => abcs.builtins[i]);
  return JSON.stringify({
    compiler: codegen.identity,
    api: ofLibraries ? (isAirApiVersion(version) ? "AIR" : "Flash Player") : version,
    abcs: context.abcs.map((i) => `${abcs.builtins[i] ? "builtin " : ""}${abcs.hashes[i]}`),
    own: context.own,
    libraries,
    blocks: context.blocks,
    log: context.rest,
  });
}

/**
 * The text of the module cache key of a SWF's AVM1 module, whose UTF-8's
 * SHA-256 is the key: the compiler's identity, the SWF's version, which
 * picks the operations its code calls, `hash`, the SHA-256 of the SWF's
 * decompressed bytes, which hold its blocks, and the blocks' ranges, by
 * which the module's entries are numbered: format's readActions lists
 * them, not the compiler, so a reader that lists them otherwise finds no
 * module whose entries are other blocks'. An AVM1 module links to nothing,
 * so nothing else goes in.
 */
export function actionsKey(codegen: Codegen, hash: string, actions: ActionBlocks): string {
  const blocks = actions.blocks.map(({ offset, length }) => `${offset}+${length}`).join(",");
  return JSON.stringify({ compiler: codegen.identity, avm1: actions.version, swf: hash, blocks });
}
