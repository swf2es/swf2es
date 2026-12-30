// The stores of a SWF's own bitmaps: the one a bitmap's fills all draw from,
// and one a script's or a Bitmap's of its own.
import { type BitmapCharacter, INVALID_PIXELS, losslessPixels } from "../display/timeline.js";
import { BitmapStore } from "./bitmap.js";

/**
 * Each bitmap's fill store, by its definition for a lossless one and its
 * decoded pixels for an image, which the SWFs that define the bitmap alike share.
 */
const fillStores = new WeakMap<object, BitmapStore>();

/**
 * The store a SWF bitmap's fills draw from, one for all its shapes and for
 * every SWF that defines it alike, so one texture; null until its image is
 * decoded, which it is now where its player left it to its first use, as a
 * draw asks. Nothing writes it.
 */
export function characterStore(character: BitmapCharacter): BitmapStore | null {
  if (character.store) {
    return character.store;
  }

  // A lossless bitmap's store is found by its definition, so another SWF's inflates nothing.
  const definition = character.definition;
  const key =
    definition.type === "lossless" ? definition : (character.late?.pixels ?? character.pixels);
  if (!key) {
    return null;
  }

  let store = fillStores.get(key);
  if (!store) {
    store = symbolStore(character);
    fillStores.set(key, store);
  }

  character.store = store;
  return store;
}

/**
 * A store of a SWF bitmap's pixels: one that lets go of them while a
 * texture holds them where the bitmap is lossless, to inflate them again
 * when they are read, and one that decodes them as they are first read
 * where the bitmap is an image left to its first use; `transparent` as the
 * store reports itself, where that is not as the bitmap is.
 */
export function symbolStore(character: BitmapCharacter, transparent?: boolean): BitmapStore {
  const late = character.late;
  // Asked first, as it decodes an image whose file does not tell.
  const waiting = late?.shape;
  if (late && waiting && !late.made) {
    return BitmapStore.of(
      { ...waiting, transparent: transparent ?? waiting.transparent, pixels: null },
      () => late.pixels.pixels,
    );
  }

  const made = late?.made ?? character.pixels ?? INVALID_PIXELS;
  const definition = character.definition;
  const shape = transparent === undefined ? made : { ...made, transparent };
  // What Flash cannot read is 0 by 0, nothing to let go of.
  const count = made.pixels.length;
  if (definition.type !== "lossless" || count === 0) {
    return BitmapStore.of(shape);
  }

  return BitmapStore.of(shape, (keep) => {
    const again = losslessPixels(definition, keep).pixels;
    // Never a store of fewer pixels than its size, whatever went wrong.
    if (again.length !== count) {
      throw new RangeError("swf2es: a bitmap's pixels came back another size");
    }

    return again;
  });
}
