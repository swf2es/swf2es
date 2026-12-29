// What the SWFs of an AVM1 movie import given to them, once it is gathered
// (imports.ts): each SWF imported from joins the movie as a part of the
// importer's, the importer takes the characters it names there, and their
// #initclip runs as Flash reads an imported SWF whole, where the importer's
// tags reach its ImportAssets (docs/avm1.md, "Loading movies").
import type { Swf } from "@swf2es/format";
import type { MovieClip } from "../display/display.js";
import type { Library } from "../display/timeline.js";
import { readImported, type Taken, take } from "../imports.js";
import type { Avm1 } from "./avm1.js";
import type { Avm1Imported, Gathered } from "./imports.js";
import { asciiLower } from "./paths.js";
import { BLOCK, INIT, Queued } from "./queue.js";
import { Avm1Swf, readRootFrames } from "./swf.js";

/** Gives the SWFs of a movie what they import. */
export class ImportLinks {
  constructor(private readonly movie: Avm1) {}

  /**
   * What `library`'s SWF imports, gathered, given to it before its first
   * frame (link), and the #initclip of the SWFs it takes from
   * queued (queueInits). `root` is its root clip, which that runs on.
   */
  install(library: Library, gathered: Gathered[], root: MovieClip): void {
    const importer = this.movie.swfByLibrary(library);
    if (importer) {
      this.link(importer, gathered);
      this.queueInits(importer, gathered, root);
    }
  }

  /**
   * `importer` given the characters its imports name: each SWF they come
   * from adopted once, with its blocks, as part of the importer's movie,
   * and what that one imports, but no root of it made. What a name finds
   * there attachMovie would (Avm1Swf.find): a character exported under it
   * in any case, or one it imports in turn. A SWF with none of an import's
   * names is no source of the importer's: Flash uses nothing of it, not its
   * #initclip either.
   */
  private link(importer: Avm1Swf, gathered: Gathered[]): void {
    for (const { from, assets, at } of gathered) {
      const source = this.movie.swfByLibrary(from.library) ?? this.importedSwf(from, importer);
      const taken: Taken[] = [];
      for (const { id, name } of assets) {
        const found = source.find(asciiLower(name));
        if (found !== null) {
          taken.push({ id, character: found.character, library: found.library });
        }
      }

      if (taken.length > 0 && importer.library !== null) {
        take(importer.library, from.library, taken);
        importer.sources.set(at, source);
      }
    }
  }

  /** The record of a SWF `importer` imports, given its own imports and every frame's names, none of which plays. */
  private importedSwf(from: Avm1Imported, importer: Avm1Swf): Avm1Swf {
    const { movie } = this;
    const { swf: file, library, url } = from;
    const list = library.actions ?? null;
    const { version, fileLength } = file.header;
    const swf = new Avm1Swf(library, list, version, url, fileLength, file.bytes.length);
    swf.movie = importer.movie;
    swf.late = importer.late;

    movie.code.prepare(swf, file.bytes);

    movie.adopt(swf);
    movie.capture.imported(swf, importer);
    readRootFrames(file, swf);
    this.link(swf, from.imports);
    for (const frame of swf.framesInOrder()) {
      swf.name(frame);
    }

    return swf;
  }

  /**
   * The #initclip of the SWFs `importer` takes from, queued on `root` as
   * Flash reads an imported SWF whole where the importer's tags reach its
   * ImportAssets, before it goes on (the corpus's do_init_action_child):
   * the importer's first-frame #initclip before each such tag runs first,
   * then the imported SWF's, every frame's, and the importer's own after
   * its last import as its frame comes.
   */
  private queueInits(
    importer: Avm1Swf,
    gathered: Gathered[],
    root: MovieClip,
    done = new Set<Avm1Swf>(),
  ): void {
    for (const { from, at } of gathered) {
      this.queueInitsBefore(root, importer, at);
      const source = importer.sources.get(at);
      if (source && !done.has(source)) {
        done.add(source);
        this.queueInits(source, from.imports, root, done);
        for (const frame of source.framesInOrder()) {
          this.movie.events.queueInits(root, source, frame);
        }
      }
    }
  }

  /** `swf`'s first frame's #initclip whose tags come before `offset`, queued on `root` now. */
  private queueInitsBefore(root: MovieClip, swf: Avm1Swf, offset: number): void {
    for (const { sprite, block } of swf.frames.get(1)?.inits ?? []) {
      const tag = swf.list?.blocks[block]?.tag ?? offset;
      if (tag < offset && !swf.initialized.has(sprite)) {
        swf.initialized.add(sprite);
        this.movie.queue.enqueue(INIT, new Queued(BLOCK, root, swf, block));
      }
    }
  }

  /** An imported SWF's bytes, asked for as a movie's load asks: null for none or no SWF. */
  async read(url: string): Promise<Swf | null> {
    const result = await this.movie.net.request(
      { url, method: "GET", headers: [], body: null },
      "content",
    );

    return result.bytes ? readImported(result.bytes) : null;
  }
}
