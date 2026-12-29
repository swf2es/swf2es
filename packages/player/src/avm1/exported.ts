// The images an imported SWF's exports show: what anything of it can. No
// root of an imported SWF is made (ImportLinks.importedSwf), so its characters are
// placed by its exported ones alone, and found by scripts and by the
// importer under exported names alone.
import { type Fill, type Line, readExports, type Swf, tags } from "@swf2es/format";
import { PLACE } from "../display/places.js";
import type { BitmapCharacter, Library, Timeline } from "../display/timeline.js";

/** The bitmaps the characters `swf` exports are or show, whatever deep in them. */
export function exportedBitmaps(swf: Swf, library: Library): Set<BitmapCharacter> {
  const bitmaps = new Set<BitmapCharacter>();
  const seen = new Set<number>();
  const waiting: number[] = [];
  const reach = (id: number): void => {
    if (!seen.has(id)) {
      seen.add(id);
      waiting.push(id);
    }
  };
  const reachFill = (fill: Fill | null | undefined): void => {
    if (fill?.type === "bitmap") {
      reach(fill.bitmap);
    }
  };
  const reachLine = (line: Line): void => reachFill(line.fill);

  for (const tag of swf.tags) {
    if (tag.code === tags.ExportAssets) {
      for (const { id } of readExports(swf.bytes, tag)) {
        reach(id);
      }
    }
  }

  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    const character = library.characters.get(id);
    switch (character?.type) {
      case "bitmap":
        bitmaps.add(character);
        break;
      case "shape":
        for (const bitmap of character.bitmaps?.values() ?? []) {
          if (bitmap !== null) {
            bitmaps.add(bitmap);
          }
        }

        break;
      case "morph":
        for (const { start, end } of character.morph.fills) {
          reachFill(start);
          reachFill(end);
        }

        for (const { start, end } of character.morph.lines) {
          reachLine(start);
          reachLine(end);
        }

        break;
      case "button":
        for (const record of character.records) {
          reach(record.character);
        }

        break;
      case "sprite":
        reachPlaced(character.timeline, reach);
        break;
    }
  }

  return bitmaps;
}

/** Each character a timeline's frames place. */
function reachPlaced(timeline: Timeline, reach: (id: number) => void): void {
  const { store } = timeline;
  for (let frame = 1; frame <= timeline.frameCount; frame++) {
    const end = store.end(timeline, frame);
    for (let i = store.start(timeline, frame); i < end; i++) {
      const id = store.kinds[i] === PLACE ? store.places.character(store.args[i]) : -1;
      if (id >= 0) {
        reach(id);
      }
    }
  }
}
