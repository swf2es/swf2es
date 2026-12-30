// The images in a SWF's tags decoded at their first use
// (`imageDecoding: "first-use"`, images.ts' LateImage): none before its
// pixels are needed, its size told without them, and what a script reads
// and a drawer draws the same as when all of them are decoded up front.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { readSwf, zlibCompress } from "../../../../packages/format/dist/index.js";
import * as decoders from "../../../../packages/native/dist/image/index.js";
import { Avm1 } from "../../../../packages/player/dist/avm1/avm1.js";
import type { Avm1Options } from "../../../../packages/player/dist/avm1/options.js";
import { BitmapStore } from "../../../../packages/player/dist/bitmap/bitmap.js";
import { drawDisplayObject } from "../../../../packages/player/dist/bitmap/draw.js";
import {
  decodeAtUse,
  decodeImage,
  decodeImages,
  hasUndecoded,
  type ImageDecoding,
} from "../../../../packages/player/dist/bitmap/images.js";
import {
  characterStore,
  symbolStore,
} from "../../../../packages/player/dist/bitmap/symbol-stores.js";
import { automatic } from "../../../../packages/player/dist/cpu/auto.js";
import { cpuDrawer } from "../../../../packages/player/dist/cpu/index.js";
import { ShapeObject } from "../../../../packages/player/dist/display/display.js";
import { Drawing } from "../../../../packages/player/dist/display/drawing.js";
import {
  type BitmapCharacter,
  type Library,
  readLibrary,
} from "../../../../packages/player/dist/display/timeline.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Paints } from "../../../../packages/player/dist/scene/paints.js";
import { RenderView } from "../../../../packages/player/dist/scene/view.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { CpuBackend } from "../../../../packages/render/dist/cpu/index.js";
import { Textures } from "../../../../packages/render/dist/index.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";
import { pngCases, writePng } from "../../native-image/png.ts";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-first-use/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../native-image/${name}`, import.meta.url)));
const JPEG = fixture("baseline-420.jpg");
const GIF = fixture("transparent.gif");
/** An RGBA PNG, and an RGB one, which reports itself opaque. */
const PNG = writePng(pngCases().find((c) => c.name === "type 6 depth 8") ?? pngCases()[0]).png;
const RGB = writePng(pngCases().find((c) => c.name === "type 2 depth 8") ?? pngCases()[0]).png;
/** The JPEGs' pixels, all fixtures' size. */
const COUNT = 37 * 23;

const bytes = (...parts: (number | Uint8Array)[]) =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === "number" ? [part] : [...part])));

let tagged = 0;
/**
 * `file` with bytes that make a tag of its own of it, as alike tags share
 * one image: in a JPEG's or GIF's comment, as a cut one would read on into
 * them, and after a PNG.
 */
function unlike(file: Uint8Array): Uint8Array {
  const own = [++tagged & 0xff, tagged >> 8];
  switch (file[0]) {
    case 0xff: {
      const start = Buffer.from(file).indexOf(Uint8Array.of(0xff, 0xd8)) + 2;
      return bytes(file.subarray(0, start), 0xff, 0xfe, 0, 4, ...own, file.subarray(start));
    }
    case 0x47: {
      const start = 13 + (file[10] & 0x80 ? 3 * (2 << (file[10] & 7)) : 0);
      return bytes(file.subarray(0, start), 0x21, 0xfe, 2, ...own, 0, file.subarray(start));
    }
    default:
      return bytes(file, ...own);
  }
}

const jpeg2 = (id: number, file: Uint8Array) => w.tag(21, bytes(id, 0, unlike(file)), true);
const jpeg3 = (id: number, image: Uint8Array, alpha: Uint8Array, version = 3) => {
  const file = unlike(image);
  const size = [0, 8, 16, 24].map((shift) => (file.length >>> shift) & 0xff);
  // DefineBitsJPEG4 has a deblocking parameter besides.
  const head = version === 4 ? [...size, 0, 0] : size;
  return w.tag(version === 4 ? 90 : 35, bytes(id, 0, ...head, file, alpha), true);
};

/** Alpha of a JPEG's own, no two neighbours alike. */
const ALPHA = zlibCompress(Uint8Array.from({ length: COUNT }, (_, i) => (i * 37) & 0xff));

/** A JPEG with its number of lines, 23, told again after its scan (DNL). */
const DNL = bytes(JPEG.subarray(0, JPEG.length - 2), 0xff, 0xdc, 0, 4, 0, 23, 0xff, 0xd9);

/** A JPEG whose first Huffman table no decoder takes. */
const BAD_TABLES = JPEG.slice();
const table = JPEG.findIndex((b, i) => b === 0xff && JPEG[i + 1] === 0xc4);
BAD_TABLES.fill(0xff, table + 5, table + 21);
/** A PNG whose image data its chunk's checksum does not match. */
const BAD_CHECKSUM = PNG.slice();
BAD_CHECKSUM[PNG.length >> 1] ^= 0xff;
/** One whose chunks are whole, zlib's own checksum wrong, which only decoding it finds. */
const BAD_CODES = PNG.slice();
const idat = Buffer.from(PNG).indexOf("IDAT");
const codes = new DataView(BAD_CODES.buffer);
const codesEnd = idat + 4 + codes.getUint32(idat - 4);
BAD_CODES[codesEnd - 1] ^= 0xff;
codes.setUint32(codesEnd, crc32(BAD_CODES.subarray(idat, codesEnd)));

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

/** A Shape of one red square. */
function square(): ShapeObject {
  const shape = new ShapeObject(null);
  const drawing = new Drawing();
  drawing.beginFill({ type: "solid", color: 0xffff0000 });
  drawing.drawRect(2, 3, 10, 10);
  drawing.endFill();
  shape.drawing = drawing;
  return shape;
}

/** Each kind of image a tag may hold, and files cut short or otherwise not to be read. */
const IMAGES: [string, (id: number) => Uint8Array][] = [
  ["a JPEG", (id) => jpeg2(id, JPEG)],
  ["a progressive JPEG", (id) => jpeg2(id, fixture("progressive-420.jpg"))],
  ["a JPEG with stray markers", (id) => jpeg2(id, bytes(0xff, 0xd9, 0xff, 0xd8, JPEG))],
  ["a PNG of alpha", (id) => jpeg2(id, PNG)],
  ["a PNG of none", (id) => jpeg2(id, RGB)],
  ["a GIF", (id) => jpeg2(id, GIF)],
  ["a JPEG with alpha", (id) => jpeg3(id, JPEG, ALPHA)],
  ["a JPEG with too little alpha", (id) => jpeg3(id, JPEG, zlibCompress(Uint8Array.of(1, 2)))],
  ["a JPEG with corrupt alpha", (id) => jpeg3(id, JPEG, Uint8Array.of(1, 2, 3))],
  ["a PNG with a JPEG's alpha", (id) => jpeg3(id, PNG, ALPHA)],
  ["a JPEG that Flash shows opaque", (id) => jpeg3(id, JPEG, new Uint8Array(0), 4)],
  ["a JPEG cut short", (id) => jpeg2(id, JPEG.subarray(0, JPEG.length - 40))],
  ["a JPEG without its end", (id) => jpeg2(id, JPEG.subarray(0, JPEG.length - 2))],
  ["a JPEG that tells its height after its scan", (id) => jpeg2(id, DNL)],
  ["a PNG cut short", (id) => jpeg2(id, PNG.subarray(0, PNG.length >> 1))],
  ["a GIF cut short", (id) => jpeg2(id, GIF.subarray(0, GIF.length >> 1))],
  ["a PNG of a wrong checksum", (id) => jpeg2(id, BAD_CHECKSUM)],
  ["a JPEG of a wrong table", (id) => jpeg2(id, BAD_TABLES)],
];

function movie(tags: Uint8Array[], version = 8): Uint8Array {
  return w.swf({
    width: 80,
    height: 60,
    frameCount: 1,
    version,
    tags: [...tags, w.showFrame(), w.end()],
  });
}

const libraryOf = (tags: Uint8Array[]) => readLibrary(readSwf(movie(tags)));

function bitmap(library: Library, id: number): BitmapCharacter {
  const character = library.characters.get(id);
  assert.ok(character?.type === "bitmap");
  return character;
}

/** The ids of the images of `library` still to be decoded, each of which must wait for its use. */
function waiting(library: Library): number[] {
  const ids: number[] = [];
  for (const character of library.characters.values()) {
    if (character.type === "bitmap" && character.definition.type === "image") {
      assert.ok(character.late, `${character.id} does not wait for its use`);
      if (!character.late.made) {
        ids.push(character.id);
      }
    }
  }

  return ids;
}

test("an image waits for its first use, its size told before as after it", async () => {
  const early = libraryOf(IMAGES.map(([, tag], i) => tag(i + 1)));
  await decodeImages(early, decodeImage);
  const late = libraryOf(IMAGES.map(([, tag], i) => tag(i + 1)));
  assert.equal(hasUndecoded(late), true);
  await decodeImages(late, decodeAtUse);
  assert.equal(hasUndecoded(late), false);
  assert.equal(waiting(late).length, IMAGES.length, "none decoded as they load");

  for (const [i, [name]] of IMAGES.entries()) {
    const image = bitmap(late, i + 1).late;
    const expected = bitmap(early, i + 1).pixels;
    assert.ok(image && expected);
    const { width, height, transparent } = expected;
    assert.equal(width > 0, !/PNG cut|wrong|corrupt/.test(name), name);
    assert.deepEqual(
      { ...image.shape, pixels: null },
      { width, height, transparent, pixels: null },
    );
    assert.equal(image.made !== null, width === 0, `${name}: decoded to tell its size`);
    assert.deepEqual(image.pixels, expected, name);
    assert.equal(image.pixels, image.made, "and kept");
  }
});

test("an image whose data turns out damaged is empty at the size told", async () => {
  // As Flash gives its size, and no pixels.
  const library = libraryOf([jpeg2(1, BAD_CODES), jpeg2(2, BAD_CODES)]);
  await decodeImages(library, decodeAtUse);
  const store = symbolStore(bitmap(library, 1));
  assert.deepEqual([store.width, store.height, store.transparent], [13, 11, true]);
  assert.equal(store.getPixel32(3, 3), 0);
  assert.deepEqual(store.readable, new Uint32Array(13 * 11));
  assert.deepEqual([store.width, store.height], [13, 11]);
  // And drawn before anything asked its size.
  const drawnFirst = characterStore(bitmap(library, 2));
  assert.deepEqual([drawnFirst?.width, drawnFirst?.height], [13, 11]);
});

test("a draw is not timed by the images it decodes first", async () => {
  const { backend, choice } = automatic(4096, null, false);
  // Stands in for WebGL, whose draws into textures need no more here than to be counted.
  const webgl = Object.assign(new CpuBackend(), { drawIntoTexture: () => true });
  const view = new RenderView({ width: 40, height: 30, backend: webgl });
  Object.assign(view, { companion: backend });
  (view as unknown as { paints: Paints }).paints.choice = choice;
  const times: string[] = [];
  let name = "";
  const timed = (ms = -1) => times.push(`${name}: ${Math.round(ms)}`);
  choice.wrote = (_o, _store, _cpu, _samples, ms) => timed(ms);
  choice.wroteBlended = (...args) => timed(args[6]);
  choice.leavesBlended = () => true;
  choice.composites = () => true;
  const { now } = performance;
  let clock = 1000;
  performance.now = () => clock;
  try {
    // A bitmap drawn, and one drawn into, on either side.
    for (const [cpu, into, blend] of [
      [false, false, "normal"],
      [true, false, "normal"],
      [false, true, "normal"],
      [true, true, "normal"],
      [false, false, "add"],
      [false, true, "add"],
    ] as const) {
      name = `${into ? "into" : "from"} it, ${blend}, on the ${cpu ? "CPU" : "GPU"}`;
      choice.prefers = () => cpu;
      const library = libraryOf([jpeg2(1, RGB), filled(5, 1)]);
      await decodeImages(library, decodeAtUse);
      const character = bitmap(library, 1);
      const late = character.late as unknown as { decoders: typeof decoders };
      late.decoders = {
        ...decoders,
        decodeImage: (data, format) => {
          clock += 70;
          return decoders.decodeImage(data, format);
        },
      };
      const shape = library.characters.get(5);
      assert.ok(shape?.type === "shape");
      const art = into ? square() : new ShapeObject(shape);
      const store = into ? symbolStore(character, true) : new BitmapStore(37, 23, true, 0);
      drawDisplayObject(view, store, art, IDENTITY, null, blend, null, 1);
      assert.deepEqual(waiting(library), [], name);
    }
  } finally {
    performance.now = now;
    view.destroy();
  }

  assert.equal(clock, 1000 + 6 * 70);
  assert.deepEqual(times, [
    "from it, normal, on the GPU: 0",
    "from it, normal, on the CPU: 0",
    "into it, normal, on the GPU: 0",
    "into it, normal, on the CPU: 0",
    "from it, add, on the GPU: 0",
    "into it, add, on the GPU: 0",
  ]);
});

test("each way to an image's pixels decodes it, once, and keeps them; its size does not", async () => {
  const early = libraryOf([jpeg3(1, JPEG, ALPHA)]);
  await decodeImages(early, decodeImage);
  const expected = bitmap(early, 1).pixels?.pixels as Uint32Array;

  const uses: Record<string, (store: ReturnType<typeof symbolStore>) => unknown> = {
    pixel: (store) => store.getPixel32(1, 1),
    readable: (store) => store.readable,
    texels: (store) => store.texels,
    drawable: (store) => store.drawable,
    clone: (store) => store.clone(),
    write: (store) => store.setPixel32(0, 0, 0xff112233),
    texture: (store) => new Paints(new Textures()).storeTexture(store),
  };
  for (const [name, use] of Object.entries(uses)) {
    const library = libraryOf([jpeg3(1, JPEG, ALPHA)]);
    await decodeImages(library, decodeAtUse);
    const character = bitmap(library, 1);
    const store = symbolStore(character);
    const other = symbolStore(character, true);
    assert.deepEqual([store.width, store.height, store.transparent], [37, 23, true]);
    assert.deepEqual(waiting(library), [1], `${name}: made and measured`);

    use(store);
    assert.deepEqual(waiting(library), [], name);
    const made = character.late?.made;
    assert.deepEqual(made?.pixels, expected, name);
    // Kept, not let go of as a lossless bitmap's are, which inflate again.
    store.uploaded();
    assert.equal(store.releasedPixels, false, name);
    assert.deepEqual(other.readable, expected, `${name}: another store of it`);
    assert.equal(character.late?.made, made);
    if (name === "write") {
      assert.equal(store.getPixel32(0, 0), 0xff112233);
      assert.deepEqual(made?.pixels, expected, "the library's are as they were");
    }
  }

  // Filled whole, it needs none.
  const library = libraryOf([jpeg3(1, JPEG, ALPHA)]);
  await decodeImages(library, decodeAtUse);
  const store = symbolStore(bitmap(library, 1));
  store.fillRect({ x: 0, y: 0, width: 37, height: 23 }, 0xff00ff00);
  assert.equal(store.getPixel32(5, 5), 0xff00ff00);
  store.dispose();
  assert.deepEqual(waiting(library), [1]);
});

interface Played {
  player: Player;
  lines: string[];
}

async function playAvm1(
  swf: Uint8Array,
  imageDecoding: ImageDecoding | undefined,
  options: Avm1Options = {},
): Promise<Played> {
  const lines: string[] = [];
  const avm1 = new Avm1(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    audio: null,
    imageDecoding,
    ...options,
  });
  const player = new Player(swf, null, avm1);
  await player.start();
  return { player, lines };
}

/** The stage as the CPU drawer draws it. */
function drawn(player: Player): Uint32Array | undefined {
  const drawer = cpuDrawer();
  try {
    return drawer.render(player, { transparent: true })?.pixels.slice();
  } finally {
    drawer.destroy();
  }
}

const as1 = (source: string) => w.doAction([...script(source, 8)(flashAssembler()).end().bytes()]);

/** A square of the first 20 pixels of bitmap `bitmap`. */
const filled = (id: number, bitmap: number) =>
  w.shape({
    id,
    bounds: [0, 400, 0, 400],
    fills: [{ bitmap, type: 0x41 }],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [400, 0] },
          { line: [400, 400] },
          { line: [0, 400] },
          { line: [0, 0] },
        ],
      },
    ],
  });

/** A linkage of each image, and a clip of the third in a fill. */
const pictures = () => [
  jpeg2(1, JPEG),
  jpeg2(2, PNG),
  jpeg2(3, GIF),
  jpeg2(4, RGB),
  filled(5, 3),
  w.sprite(6, 1, [w.place({ depth: 1, character: 5 }), w.showFrame(), w.end()]),
];
const linkage = w.exportAssets([
  [1, "jpeg"],
  [2, "png"],
  [6, "clip"],
]);

const LOADED = `
  var B = flash.display.BitmapData;
  var jpeg = B.loadBitmap("jpeg");
  var png = B.loadBitmap("png");
  trace(jpeg.width + " " + jpeg.height + " " + jpeg.transparent);
  trace(png.width + " " + png.height + " " + png.rectangle);`;

test("AVM1's loadBitmap and attachBitmap decode as pixels are read or drawn", async () => {
  const play = async (decoding: ImageDecoding | undefined, source: string) =>
    playAvm1(movie([...pictures(), linkage, as1(LOADED + source)]), decoding);

  const sized = await play("first-use", "");
  assert.deepEqual(sized.lines, (await play(undefined, "")).lines);
  assert.equal(sized.lines[0], "37 23 true");
  assert.deepEqual(waiting(sized.player.library), [1, 2, 3, 4], "sizes decode nothing");

  const read = `trace(png.getPixel32(2, 3)); trace(png.getPixel(12, 10));
    trace(jpeg.hitTest(new flash.geom.Point(0, 0), 1, new flash.geom.Point(30, 20)));`;
  const pixels = await play("first-use", read);
  assert.deepEqual(pixels.lines, (await play("load", read)).lines);
  assert.deepEqual(waiting(pixels.player.library), [3, 4]);

  const attach = `createEmptyMovieClip("m", 1).attachBitmap(png, 1);`;
  const attached = await play("first-use", attach);
  assert.deepEqual(waiting(attached.player.library), [1, 2, 3, 4], "attached, not drawn yet");
  const expected = drawn((await play(undefined, attach)).player);
  assert.ok(expected?.some((pixel) => pixel !== 0));
  assert.deepEqual(drawn(attached.player), expected);
  assert.deepEqual(waiting(attached.player.library), [1, 3, 4]);
});

test("a fill decodes its image as it is drawn, in a SWF with scripts and without", async () => {
  const place = w.place({ depth: 1, character: 5, matrix: { tx: 100, ty: 100 } });
  const scripted = () => movie([...pictures(), place, as1(`trace("in");`)]);
  const early = await playAvm1(scripted(), undefined);
  const expected = drawn(early.player);
  assert.ok(expected?.some((pixel) => pixel !== 0));
  const late = await playAvm1(scripted(), "first-use");
  assert.deepEqual(waiting(late.player.library), [1, 2, 3, 4]);
  assert.deepEqual(drawn(late.player), expected);
  assert.deepEqual(waiting(late.player.library), [1, 2, 4]);

  const art = new Player(movie([...pictures(), place]), null, null, undefined, "first-use");
  await art.start();
  assert.deepEqual(waiting(art.library), [1, 2, 3, 4]);
  assert.deepEqual(drawn(art), expected);
  assert.deepEqual(waiting(art.library), [1, 2, 4]);
});

test("an AVM1 import's images wait too, and decode in the clip that shows them", async () => {
  const library = movie([...pictures(), linkage]);
  // The exported bitmap is found by its name, which the importer does not import.
  const root = movie([
    w.importAssets("library.swf", [[9, "clip"]]),
    as1(`trace(flash.display.BitmapData.loadBitmap("jpeg").width);
      trace(attachMovie("clip", "c", 1)._width);`),
  ]);
  // The same tags read again share the import's images.
  const alike = readLibrary(readSwf(library));
  await decodeImages(alike, decodeAtUse);
  const fetch = () => Promise.resolve({ bytes: library, status: 200, headers: [] });
  const options = { url: "file:///t/test.swf", fetch };
  const early = await playAvm1(root, "load", options);
  const late = await playAvm1(root, "first-use", options);
  assert.deepEqual(late.lines, ["37", "20"]);
  assert.deepEqual(early.lines, late.lines);
  assert.deepEqual(waiting(alike), [1, 2, 3, 4]);

  const expected = drawn(early.player);
  assert.ok(expected?.some((pixel) => pixel !== 0));
  assert.deepEqual(drawn(late.player), expected);
  assert.deepEqual(waiting(alike), [1, 2, 4], "nothing drew the others");
});

test("a host's own decoder decodes up front whatever is asked, and null decodes none", async () => {
  const asked: string[] = [];
  const library = movie([...pictures(), linkage]);
  const root = movie([w.importAssets("library.swf", [[9, "clip"]]), jpeg2(1, JPEG), as1("")]);
  const own = await playAvm1(root, "first-use", {
    url: "file:///t/test.swf",
    fetch: () => Promise.resolve({ bytes: library, status: 200, headers: [] }),
    decodeImage: async (data, format) => {
      asked.push(format);
      return decodeImage(data, format);
    },
  });
  assert.deepEqual(asked.sort(), ["gif", "jpeg", "png"], "the clip's and the two exported");
  // The main movie's are the player's to decode, as they are with the option off.
  const main = bitmap(own.player.library, 1);
  assert.deepEqual([main.late, main.pixels?.width], [undefined, 37]);

  const decoderOf = async (options: ConstructorParameters<typeof Scripting>[1]) =>
    new Scripting(await createCodegen(wasm), options).decodeImage;
  assert.equal(await decoderOf({ imageDecoding: "first-use" }), decodeAtUse);
  assert.equal(await decoderOf({ imageDecoding: "load" }), decodeImage);
  assert.equal(await decoderOf({}), decodeImage);
  assert.equal(await decoderOf({ imageDecoding: "first-use", decodeImage: null }), null);
});

test("an AS3 bitmap class is made without its pixels, and what reads them reads the same", {
  skip,
}, async () => {
  const compile = compiler(out);
  const root = compile(
    "FirstUse",
    `package {
      import flash.display.*;
      import flash.geom.*;
      public class FirstUse extends Sprite {
        public var jpeg:BitmapData = new Jpeg(0, 0);
        public var png:BitmapData = new Png(0, 0);
        public function FirstUse() {
          trace(jpeg.width, jpeg.height, jpeg.transparent, png.rect, png.transparent);
          var b:Bitmap = new Bitmap(png);
          trace(b.width, b.getBounds(this), b.hitTestPoint(3, 3, true));
          var placed:Bitmap = getChildAt(0) as Bitmap;
          trace(placed.width, placed.bitmapData.height);
          addChild(b);
        }
        public function read():void {
          trace(jpeg.getPixel32(5, 6), jpeg.clone().compare(jpeg));
          trace(jpeg.hitTest(new Point(), 0x80, new Point(4, 4)), jpeg.getPixels(jpeg.rect).length);
        }
      }
    }`,
  );
  const symbol = (name: string) =>
    compile(
      name,
      `package { import flash.display.BitmapData; public class ${name} extends BitmapData {
        public function ${name}(w:int = 0, h:int = 0) { super(w, h); } } }`,
    );
  const abcs = [symbol("Jpeg"), symbol("Png"), root];
  const play = async (imageDecoding?: ImageDecoding): Promise<Played & { read(): void }> => {
    const lines: string[] = [];
    const scripting = new Scripting(await createCodegen(wasm), {
      print: (line) => lines.push(line),
      audio: null,
      imageDecoding,
    });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const swf = w.swf({
      width: 80,
      height: 60,
      frameCount: 1,
      tags: [
        w.fileAttributes(true),
        ...pictures(),
        ...abcs.map((abc) => w.doAbc(abc)),
        w.symbolClass([
          [1, "Jpeg"],
          [2, "Png"],
          [0, "FirstUse"],
        ]),
        w.place({ depth: 1, character: 4, hasImage: true }),
        w.showFrame(),
        w.end(),
      ],
    });
    const player = new Player(swf, scripting);
    await player.start();
    return {
      player,
      lines,
      read: () => {
        scripting.rt.callProperty(player.root.object, scripting.rt.publicName("read"));
      },
    };
  };

  const early = await play();
  const late = await play("first-use");
  assert.equal(late.lines.length, 3);
  assert.deepEqual(late.lines, early.lines);
  assert.deepEqual(waiting(late.player.library), [1, 2, 3, 4]);

  const expected = drawn(early.player);
  assert.ok(expected?.some((pixel) => pixel !== 0));
  assert.deepEqual(drawn(late.player), expected);
  assert.deepEqual(waiting(late.player.library), [1, 3], "what is on the stage alone");
  early.read();
  late.read();
  assert.equal(late.lines.length, 5);
  assert.deepEqual(late.lines, early.lines);
  assert.deepEqual(waiting(late.player.library), [3]);
});
