// A decoded image made into a bitmap's pixels as Flash makes them, with a
// decoder standing in for the browser's.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Bitmap,
  type TagImage,
  zlibCompress,
} from "../../../../packages/format/dist/index.js";
import {
  type DecodedImage,
  decodeImage,
  decodeImages,
  decodeInBrowser,
} from "../../../../packages/player/dist/bitmap/images.js";
import type {
  BitmapCharacter,
  Library,
} from "../../../../packages/player/dist/display/timeline.js";
import { pngCases, writePng } from "../../native-image/png.ts";

function library(definitions: Bitmap[]): { library: Library; characters: BitmapCharacter[] } {
  const characters = definitions.map(
    (definition): BitmapCharacter => ({
      type: "bitmap",
      id: definition.id,
      definition,
      pixels: null,
    }),
  );
  return {
    library: { characters: new Map(characters.map((c) => [c.id, c])) } as unknown as Library,
    characters,
  };
}

const image = (
  id: number,
  format: "jpeg" | "png" | "gif",
  alpha: number[] | null = null,
  opaque = false,
): TagImage => ({
  id,
  type: "image",
  format,
  data: Uint8Array.of(id),
  tables: null,
  alphaData: alpha && zlibCompress(Uint8Array.from(alpha)),
  opaque,
});

// Two pixels of straight RGBA: (240, 128, 10) at alpha 1, and (60, 0, 200) at alpha 128.
const decoded: DecodedImage = {
  width: 2,
  height: 1,
  rgba: Uint8Array.of(240, 128, 10, 1, 60, 0, 200, 128),
};

const hex = (c: BitmapCharacter) => c.pixels && [...c.pixels.pixels].map((p) => p.toString(16));

test("decoded images become Flash's pixels", async () => {
  const { library: l, characters } = library([
    image(1, "png"),
    image(2, "jpeg", [128, 64]),
    image(3, "jpeg"),
    image(4, "jpeg", null, true),
    image(5, "jpeg", [1]),
  ]);
  await decodeImages(l, async () => decoded);
  const [png, jpeg3, jpeg, jpeg4, short] = characters;

  // A PNG's own alpha, premultiplied with the products floored: 240 at alpha 1 is 0.
  assert.deepEqual(hex(png), ["1000000", "801e0064"]);
  assert.equal(png.pixels?.transparent, true);
  // JPEG3's alpha beside the colours, each clamped to it, not premultiplied again.
  assert.deepEqual(hex(jpeg3), ["8080800a", "403c0040"]);
  // A JPEG alone is opaque; JPEG4 shows opaque though it reports transparent; alpha of the wrong size is none.
  assert.deepEqual([jpeg.pixels?.transparent, hex(jpeg)], [false, ["fff0800a", "ff3c00c8"]]);
  assert.deepEqual([jpeg4.pixels?.transparent, hex(jpeg4)], [true, ["fff0800a", "ff3c00c8"]]);
  assert.deepEqual([short.pixels?.transparent, hex(short)], [false, ["fff0800a", "ff3c00c8"]]);
});

test("an image no decoder can read is a bitmap of 0 by 0", async () => {
  const { library: l, characters } = library([image(1, "png"), image(2, "jpeg")]);
  await decodeImages(l, async (data) =>
    data[0] === 1 ? null : { width: 0, height: 0, rgba: new Uint8Array(0) },
  );
  for (const c of characters) {
    assert.deepEqual([c.pixels?.width, c.pixels?.height, c.pixels?.transparent], [0, 0, false]);
  }

  // Nor one whose JPEG decodes and whose alpha is corrupt.
  const corrupt = library([{ ...image(4, "jpeg"), alphaData: Uint8Array.of(1, 2, 3) }]);
  await decodeImages(corrupt.library, async () => decoded);
  assert.equal(corrupt.characters[0].pixels?.width, 0);

  const none = library([image(3, "gif")]);
  await decodeImages(none.library, null);
  assert.equal(none.characters[0].pixels?.width, 0);
});

test("what WebCodecs refuses goes to the canvas", async () => {
  const g = globalThis as Record<string, unknown>;
  const saved = ["ImageDecoder", "createImageBitmap", "OffscreenCanvas"].map(
    (k) => [k, g[k]] as const,
  );
  g.ImageDecoder = class {
    decode(): Promise<never> {
      return Promise.reject(new Error("unsupported"));
    }

    close(): void {}
  };
  g.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  g.OffscreenCanvas = class {
    width = 1;
    height = 1;

    getContext() {
      return {
        drawImage() {},
        getImageData: () => ({ data: Uint8ClampedArray.of(1, 2, 3, 4) }),
      };
    }
  };
  try {
    const image = await decodeInBrowser(Uint8Array.of(0), "png");
    assert.deepEqual(image && [image.width, image.height, [...image.rgba]], [1, 1, [1, 2, 3, 4]]);
  } finally {
    for (const [k, v] of saved) {
      g[k] = v;
    }
  }
});

/**
 * Red at an alpha of 128 decoded by a browser whose ImageDecoder and
 * ImageBitmap give the red as told, 128 where they multiply it by its
 * alpha, and whose canvas gives 254, in a module that asks it anew.
 */
async function redOf(decoder: number, bitmap: number): Promise<number | undefined> {
  const g = globalThis as Record<string, unknown>;
  const names = ["ImageDecoder", "VideoFrame", "createImageBitmap", "OffscreenCanvas"];
  const saved = names.map((k) => [k, g[k]] as const);
  let open = 0;
  class Frame {
    format = "BGRA";
    displayWidth = 1;
    displayHeight = 1;
    red: number;

    constructor(source: { red: number }) {
      this.red = source.red;
      open++;
    }

    allocationSize(): number {
      return 4;
    }

    async copyTo(to: Uint8Array) {
      to.set([0, 0, this.red, 128]);
      return [{ offset: 0, stride: 4 }];
    }

    close(): void {
      open--;
    }
  }
  g.VideoFrame = Frame;
  g.ImageDecoder = class {
    async decode() {
      return { image: new Frame({ red: decoder }) };
    }

    close(): void {}
  };
  g.createImageBitmap = async () => ({ width: 1, height: 1, red: bitmap, close() {} });
  g.OffscreenCanvas = class {
    width = 1;
    height = 1;

    getContext() {
      return {
        drawImage() {},
        getImageData: () => ({ data: Uint8ClampedArray.of(254, 0, 0, 128) }),
      };
    }
  };
  try {
    const url = new URL("../../../../packages/player/dist/bitmap/images.js", import.meta.url);
    url.search = `${decoder},${bitmap}`;
    const images = (await import(url.href)) as { decodeInBrowser: typeof decodeInBrowser };
    const image = await images.decodeInBrowser(Uint8Array.of(0), "png");
    assert.equal(open, 0, "every frame closed");
    return image?.rgba[0];
  } finally {
    for (const [k, v] of saved) {
      g[k] = v;
    }
  }
}

test("a PNG's colours come from where they are straight", async () => {
  // Chrome's ImageDecoder, asked before anything else.
  assert.equal(await redOf(255, 1), 255);
  // Firefox's gives them multiplied by their alpha, its ImageBitmap as they are.
  assert.equal(await redOf(128, 255), 255);
  // Neither: the canvas.
  assert.equal(await redOf(128, 128), 254);
});

test("without a browser's canvas, the default decoder is Wuffs' (@swf2es/native/image)", async () => {
  assert.equal((globalThis as Record<string, unknown>).OffscreenCanvas, undefined);
  const c = pngCases().find((c) => c.colorType === 6 && c.depth === 16 && c.interlaced);
  assert.ok(c);
  const { png, rgba } = writePng(c);
  const image = await decodeImage(png, "png");
  assert.deepEqual(image && [image.width, image.height, image.rgba], [c.width, c.height, rgba]);

  const { library: lib, characters } = library([
    {
      id: 1,
      type: "image",
      format: "png",
      data: png,
      tables: null,
      alphaData: null,
      opaque: false,
    },
  ]);
  await decodeImages(lib, decodeImage);
  assert.deepEqual(
    [characters[0].pixels?.width, characters[0].pixels?.height, characters[0].pixels?.transparent],
    [c.width, c.height, true],
  );
  assert.equal(await decodeImage(Uint8Array.of(1, 2, 3), "jpeg"), null);
});

test("the default decoder's buffers become the pixels, and a host's are left as they were", async () => {
  const cases = pngCases().filter((c) => c.width * c.height > 0);
  const definitions = cases.map(
    (c, i): Bitmap => ({ ...image(i + 1, "png"), data: writePng(c).png }),
  );
  const own = library(definitions);
  // Definitions of its own, as decoding lets go of what they hold.
  const host = library(definitions.map((d) => ({ ...d })));
  await decodeImages(own.library, decodeImage);

  const given: DecodedImage[] = [];
  await decodeImages(host.library, async (data, format) => {
    const image = await decodeImage(data, format);
    if (image) {
      given.push({ ...image, rgba: image.rgba.slice() });
      given.push(image);
    }

    return image;
  });

  assert.deepEqual(
    host.characters.map((c) => c.pixels?.pixels),
    own.characters.map((c) => c.pixels?.pixels),
  );
  for (let i = 0; i < given.length; i += 2) {
    assert.deepEqual(given[i + 1].rgba, given[i].rgba);
  }
});
