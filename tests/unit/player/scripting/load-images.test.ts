// Images as Loaders' content, from a URL and from bytes: told apart by their
// first bytes, decoded by the host, the player or a thread of the host's,
// in the order asked or as each is ready, and what a failed one says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { JXR_444, jxrEncode } from "@swf2es/native/atf";
import type { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import type { DecodedImage } from "../../../../packages/player/dist/bitmap/images.js";
import { decodeJpegXr } from "../../../../packages/player/dist/bitmap/jpegxr.js";
import { readJpegXr } from "../../../../packages/player/dist/bitmap/jpegxr-file.js";
import type { BitmapPixels } from "../../../../packages/player/dist/display/timeline.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { innerSwf } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import { pngCases, writePng } from "../../native-image/png.ts";
import { heldLoading } from "./held-loading.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-load-images/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

const signatures = {
  png: Uint8Array.of(0x89, 0x50, 0x4e, 0x47),
  jpeg: Uint8Array.of(0xff, 0xd8, 0xff),
  gif: Uint8Array.of(0x47, 0x49, 0x46, 0x38),
};
const decoded: DecodedImage = {
  width: 2,
  height: 1,
  rgba: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255),
};

function loaderOf(s: Scripting, listener?: (type: string, event: avm2.AsObject) => void) {
  const rt = s.rt;
  const get = (o: avm2.AsObject, name: string) => rt.getProperty(o, rt.publicName(name));
  const loader = rt.construct(rt.classNamed("flash.display::Loader"));
  const info = get(loader, "contentLoaderInfo");
  const events: string[] = [];
  info.$listeners = new Map(
    ["open", "progress", "init", "httpStatus", "complete", "ioError", "unload"].map((type) => [
      type,
      [
        {
          fn: {
            $f: (e: avm2.AsObject) => {
              events.push(type);
              listener?.(type, e);
            },
          },
          capture: false,
          priority: 0,
        },
      ],
    ]),
  );
  return { loader, info, get, events };
}

async function deliver(s: Scripting): Promise<void> {
  await s.settled();
  const ends = s.loads.completeLoads();
  for (let i = 0; i < ends.length; i++) {
    ends[i]();
  }
}

test("image URL loads sniff bytes and publish Bitmap metadata after progress", {
  skip,
}, async (t) => {
  let bytes = signatures.png;
  const formats: string[] = [];
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
    url: "https://example.test/main.swf",
    fetch: async () => ({
      bytes,
      status: 200,
      headers: [["Content-Type", "text/plain"]],
      url: "https://example.test/redirected.bin",
    }),
    decodeImage: async (_data, format) => {
      formats.push(format);
      return decoded;
    },
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());

  for (const format of ["png", "jpeg", "gif"] as const) {
    bytes = signatures[format];
    const { loader, info, get, events } = loaderOf(s, (type) => {
      if (type === "open" || type === "progress") {
        assert.equal(get(info, "contentType"), null);
        assert.equal(get(loader, "content"), null);
      }
    });
    s.loads.requestLoadUrl(loader, "wrong.swf");
    assert.equal(get(info, "applicationDomain"), null);
    await deliver(s);
    assert.deepEqual(events, ["open", "progress", "progress", "init", "httpStatus", "complete"]);
    const bitmap = get(loader, "content");
    assert.equal(s.rt.traitsOf(bitmap).name, "flash.display::Bitmap");
    assert.equal(get(bitmap, "root"), bitmap);
    assert.equal(get(bitmap, "loaderInfo"), info);
    assert.equal(get(bitmap, "parent"), loader);
    assert.equal(get(info, "contentType"), `image/${format}`);
    assert.equal(get(info, "width"), 2);
    assert.equal(get(info, "height"), 1);
    assert.equal(get(info, "url"), "https://example.test/redirected.bin");
    assert.ok(get(info, "applicationDomain"));
    assert.equal(get(get(bitmap, "bitmapData"), "transparent"), format !== "jpeg");
    for (const name of ["swfVersion", "actionScriptVersion", "frameRate"]) {
      assert.throws(
        () => get(info, name),
        (error: unknown) => get(error as avm2.AsObject, "errorID") === 2098,
      );
    }

    s.loads.unload(loader);
    assert.equal(get(info, "applicationDomain"), null);
    assert.equal(get(info, "contentType"), null);
    assert.equal(get(bitmap, "parent"), null);
    assert.equal(get(get(bitmap, "bitmapData"), "width"), 2);
  }

  assert.deepEqual(formats, ["png", "jpeg", "gif"]);
  assert.deepEqual(errors, []);
});

test("a loaded JPEG XR is the player's own to decode, not the host's", { skip }, async (t) => {
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
    decodeImage: async () => assert.fail("the host's decoder was asked"),
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());

  const file = jxrEncode(Uint32Array.of(0x80402010, 0xff336699), 2, 1, {
    alpha: true,
    quantization: 0,
    subsampling: JXR_444,
    trimFlexBits: 0,
  });
  const { loader, info, get, events } = loaderOf(s);
  s.loads.requestLoad(loader, file);
  await deliver(s);
  assert.ok(events.includes("complete"), `${events}`);
  assert.equal(get(info, "contentType"), "image/jpegxr");
  const data = get(get(loader, "content"), "bitmapData");
  assert.deepEqual(
    [get(data, "width"), get(data, "height"), get(data, "transparent")],
    [2, 1, true],
  );
  assert.equal(s.rt.callProperty(data, s.rt.publicName("getPixel32"), 1, 0) >>> 0, 0xff336699);
  assert.deepEqual(errors, []);
});

/** An opaque or transparent picture as a JPEG XR file. */
function jpegXrFile(width: number, height: number, alpha = true): Uint8Array {
  const pixels = new Uint32Array(width * height);
  for (let i = 0; i < pixels.length; i++) {
    const a = alpha ? (i >> 4) & 0xff : 0xff;
    pixels[i] = ((a << 24) | ((a >> 1) << 16) | ((a >> 2) << 8) | (i % (a + 1))) >>> 0;
  }

  const subsampling = JXR_444;
  return jxrEncode(pixels, width, height, {
    alpha,
    quantization: 60,
    subsampling,
    trimFlexBits: 0,
  });
}

/**
 * heldLoading with a host that decodes JPEG XR: the files it is given, in
 * `asked`, and how each is answered.
 */
async function imageThreads() {
  const asked: {
    file: Uint8Array;
    done(pixels: BitmapPixels | null): void;
    fail(error: Error): void;
  }[] = [];
  const held = await heldLoading(out, {
    decodeJpegXr: (file) => new Promise((done, fail) => asked.push({ file, done, fail })),
  });
  const { scripting: s } = held;
  const load = (file: Uint8Array) => {
    const made = loaderOf(s);
    s.loads.requestLoad(made.loader, file);
    const width = () => {
      const content = made.get(made.loader, "content");
      return content && made.get(made.get(content, "bitmapData"), "width");
    };
    return { ...made, width };
  };
  /** What a promise answered does, done. */
  const turn = () => new Promise((done) => setImmediate(done));
  const answer = async (i: number) => {
    asked[i].done(readJpegXr(asked[i].file));
    await turn();
  };
  return { ...held, s, asked, load, answer, turn };
}

test("the movie plays on while a host's thread decodes a large JPEG XR from bytes, which comes in the frame after", {
  skip,
}, async (t) => {
  const page = await imageThreads();
  t.after(() => page.s.destroy());
  const file = jpegXrFile(640, 480);
  const kept = file.slice();
  const image = page.load(file);
  assert.equal(page.asked.length, 1);
  page.step(120);
  // 24 frames a second, at 60 refreshes: no frame of the two seconds is missing.
  assert.ok(page.lines.filter((line) => line === "frame").length >= 47, page.lines.join(" | "));
  assert.equal(image.width(), null);
  assert.ok(!image.events.includes("complete"));

  await page.answer(0);
  assert.equal(image.width(), null, "no script sees it come between frames");
  page.step(3);
  assert.equal(image.width(), 640);
  assert.deepEqual(image.events.slice(-2), ["init", "complete"]);
  assert.equal(image.get(image.info, "contentType"), "image/jpegxr");
  // The pixels are the player's own decoder's, and the bytes still the SWF's.
  const data = image.get(image.get(image.loader, "content"), "bitmapData");
  assert.deepEqual(data.$store.pixels, decodeJpegXr(kept).pixels);
  assert.deepEqual(file, kept);
});

test("small JPEG XR images from bytes hold the frame and come in it, up to a frame's worth", {
  skip,
}, async (t) => {
  const page = await imageThreads();
  t.after(() => page.s.destroy());
  const small = jpegXrFile(256, 256);
  const images = [1, 2, 3, 4].map(() => page.load(small));
  assert.equal(page.asked.length, 0);
  page.step(30);
  assert.equal(page.lines.length, 0, "the frame waits for them");
  await page.s.settled();
  page.step();
  assert.equal(page.lines[0], "frame");
  assert.deepEqual(
    images.map((image) => image.width()),
    [256, 256, 256, 256],
  );

  // The fifth of a frame is more than the page's thread is to take in it: the host's.
  page.lines.length = 0;
  const more = [1, 2, 3, 4, 5].map(() => page.load(small));
  assert.equal(page.asked.length, 1);
  await page.turn();
  page.step(6);
  assert.ok(page.lines.includes("frame"));
  assert.deepEqual(
    more.map((image) => image.width()),
    [256, 256, 256, 256, null],
  );
  await page.answer(0);
  page.step(3);
  assert.equal(more[4].width(), 256);
});

test("an image on a host's thread holds up no other load, nor another image", {
  skip,
}, async (t) => {
  const page = await imageThreads();
  t.after(() => page.s.destroy());
  const first = page.load(jpegXrFile(640, 480));
  const second = page.load(jpegXrFile(800, 600));
  page.s.loads.requestLoad(page.loader, innerSwf(compiler(out)("Inner"), 1));
  page.release();
  await page.turn();
  while (page.content() === null) {
    await page.turn();
    page.step();
  }

  assert.deepEqual([first.width(), second.width()], [null, null]);
  await page.answer(1);
  page.step(3);
  assert.deepEqual([first.width(), second.width()], [null, 800]);
  await page.answer(0);
  page.step(3);
  assert.deepEqual([first.width(), second.width()], [640, 800]);
});

test("an image closed, unloaded or replaced while a host's thread decodes it never comes", {
  skip,
}, async (t) => {
  const page = await imageThreads();
  t.after(() => page.s.destroy());
  const file = jpegXrFile(640, 480);
  const closed = page.load(file);
  const unloaded = page.load(file);
  const replaced = page.load(file);
  page.s.loads.closeLoad(closed.loader);
  page.s.loads.unload(unloaded.loader);
  page.s.loads.requestLoad(replaced.loader, jpegXrFile(800, 600));
  for (let i = 0; i < 4; i++) {
    await page.answer(i);
    page.step(3);
  }

  assert.deepEqual([closed.width(), unloaded.width(), replaced.width()], [null, null, 800]);
  assert.ok(!closed.events.includes("complete"));
  assert.equal(replaced.events.filter((type) => type === "complete").length, 1);
});

test("where a host's threads fail, the player decodes its images, those under way and those after", {
  skip,
}, async (t) => {
  const page = await imageThreads();
  t.after(() => page.s.destroy());
  const file = jpegXrFile(640, 480);
  const images = [page.load(file), page.load(file)];
  page.asked[0].fail(new Error("refused"));
  page.asked[1].fail(new Error("refused"));
  await page.turn();
  page.step(3);
  assert.deepEqual(
    images.map((image) => image.width()),
    [640, 640],
  );

  // As where there were none: the frame waits for the next.
  const after = page.load(file);
  assert.equal(page.asked.length, 2);
  page.lines.length = 0;
  page.step(30);
  assert.equal(page.lines.length, 0, page.lines.join(" | "));
  await page.s.settled();
  page.step();
  assert.equal(after.width(), 640);

  // A file a thread gives no pixels of is the player's to try: one cut short completes with
  // Flash's invalid pixels, and a whole one, whose thread could not decode, with its own.
  const other = await imageThreads();
  t.after(() => other.s.destroy());
  const cut = other.load(file.subarray(0, 400));
  const whole = other.load(file);
  other.asked[0].done(null);
  other.asked[1].done(null);
  await other.turn();
  other.step(3);
  assert.ok(cut.events.includes("complete"), `${cut.events}`);
  assert.equal(whole.width(), 640);
});

test("a large JPEG XR of a URL is a host's thread's too, in the order asked", {
  skip,
}, async (t) => {
  const file = jpegXrFile(640, 480);
  const asked: Uint8Array[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "https://example.test/main.swf",
    fetch: async () => ({ bytes: file, status: 200, headers: [] }),
    decodeJpegXr: async (data) => {
      asked.push(data);
      return readJpegXr(data);
    },
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  const { loader, get, events } = loaderOf(s);
  s.loads.requestLoadUrl(loader, "pack.jxr");
  await deliver(s);
  assert.equal(asked.length, 1);
  assert.ok(events.includes("complete"));
  assert.equal(get(get(get(loader, "content"), "bitmapData"), "width"), 640);
});

test("in node, a loaded PNG, JPEG or GIF decodes with the default decoder, Wuffs'", {
  skip,
}, async (t) => {
  const rgbaCase = pngCases().find((c) => c.colorType === 6 && c.depth === 8 && !c.interlaced);
  assert.ok(rgbaCase);
  const png = writePng(rgbaCase, 5);
  const files = {
    png: png.png,
    jpeg: new Uint8Array(
      readFileSync(new URL("../../native-image/baseline-420.jpg", import.meta.url)),
    ),
    gif: new Uint8Array(readFileSync(new URL("../../native-image/offset.gif", import.meta.url))),
  };
  let bytes = files.png;
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
    url: "https://example.test/main.swf",
    fetch: async () => ({ bytes, status: 200, headers: [], url: "https://example.test/image" }),
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());

  const sizes: number[][] = [];
  for (const format of ["png", "jpeg", "gif"] as const) {
    bytes = files[format];
    const { loader, info, get, events } = loaderOf(s);
    s.loads.requestLoadUrl(loader, "image");
    await deliver(s);
    assert.ok(events.includes("complete"), `${format}: ${events}`);
    assert.equal(get(info, "contentType"), `image/${format}`);
    const data = get(get(loader, "content"), "bitmapData");
    sizes.push([get(data, "width"), get(data, "height")]);
    if (format === "png") {
      const pixel = (x: number, y: number) =>
        s.rt.callProperty(data, s.rt.publicName("getPixel32"), x, y) >>> 0;
      // Each pixel's alpha, as the PNG has it (its colours come back through premultiplication).
      for (const [x, y] of [
        [0, 0],
        [7, 4],
        [12, 10],
      ]) {
        const at: number = (y * rgbaCase.width + x) * 4;
        const a: number = png.rgba[at + 3];
        assert.equal(pixel(x, y) >>> 24, a, `alpha at ${x},${y}`);
      }
    }
  }

  assert.deepEqual(sizes, [
    [rgbaCase.width, rgbaCase.height],
    [37, 23],
    [60, 40],
  ]);
  assert.deepEqual(errors, []);
});

test("closing an image during decode cannot replace newer content or overtake queued loads", {
  skip,
}, async (t) => {
  let signalStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  let finishDecode: (image: DecodedImage) => void = () => {};
  const decoding = new Promise<DecodedImage>((resolve) => {
    finishDecode = resolve;
  });
  const formats: string[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    decodeImage: async (_data, format) => {
      formats.push(format);
      if (format === "png") {
        signalStarted();
        return decoding;
      }

      return decoded;
    },
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  const first = loaderOf(s);
  const second = loaderOf(s);
  s.loads.requestLoad(first.loader, signatures.png);
  await started;
  s.loads.requestLoad(second.loader, signatures.gif);
  assert.deepEqual(s.loads.completeLoads(), []);
  assert.deepEqual(formats, ["png"]);
  s.loads.unload(first.loader);
  s.loads.requestLoad(first.loader, signatures.jpeg);
  first.events.length = 0;
  second.events.length = 0;
  finishDecode(decoded);
  await deliver(s);
  assert.deepEqual(formats, ["png", "gif", "jpeg"]);
  assert.deepEqual(first.events, ["init", "complete"]);
  assert.deepEqual(second.events, ["init", "complete"]);
  assert.equal(first.get(first.info, "contentType"), "image/jpeg");
  assert.equal(second.get(second.info, "contentType"), "image/gif");
  assert.equal(first.get(first.loader, "numChildren"), 1);
});

test("image loads can be cancelled from progress or INIT without a stale COMPLETE", {
  skip,
}, async (t) => {
  const errors: unknown[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    onUncaught: (error) => errors.push(error),
    fetch: async () => ({ bytes: signatures.png, status: 200, headers: [] }),
    decodeImage: async () => decoded,
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  for (const url of [false, true]) {
    for (const cancelAt of ["progress", "init"]) {
      const { loader, info, get, events } = loaderOf(s, (type) => {
        if (type === cancelAt) {
          s.loads.unload(loader);
        }
      });
      if (url) {
        s.loads.requestLoadUrl(loader, "image.png");
      } else {
        s.loads.requestLoad(loader, signatures.png);
      }

      await deliver(s);
      assert.equal(events.includes("complete"), false);
      assert.equal(events.includes("init"), cancelAt === "init");
      assert.equal(get(loader, "content"), null);
      assert.equal(get(loader, "numChildren"), 0);
      assert.equal(get(info, "contentType"), null);
      assert.equal(get(info, "bytesLoaded"), 0);
    }
  }

  assert.deepEqual(errors, []);
});

test("failed image decoding delivers IOError 2124 and leaves the queue usable", {
  skip,
}, async (t) => {
  let attempt = 0;
  const errors: number[] = [];
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    decodeImage: async () => {
      switch (attempt++) {
        case 0:
          return null;
        case 1:
          throw new Error("decoder failed");
        case 2:
          return { width: 0, height: 0, rgba: new Uint8Array(0) };
        default:
          return decoded;
      }
    },
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  const { loader, info, get, events } = loaderOf(s, (type, event) => {
    if (type === "ioError") {
      assert.match(get(event, "text"), /^Error #2124:/);
      errors.push(2124);
    }
  });
  for (let i = 0; i < 4; i++) {
    s.loads.requestLoad(loader, signatures.png);
    await deliver(s);
    assert.deepEqual(events.splice(0), [
      "progress",
      "progress",
      ...(i < 3 ? ["ioError"] : ["init", "complete"]),
    ]);
    assert.equal(get(info, "contentType"), i < 3 ? null : "image/png");
  }

  assert.equal(errors.length, 3);
});

test("a URL's bytes of no known type are told as any are, then #2124 with the URL, its bytes empty", {
  skip,
}, async (t) => {
  const s = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "https://example.test/main.swf",
    fetch: async () => ({
      bytes: new TextEncoder().encode("plain text"),
      status: 200,
      headers: [],
    }),
  });
  t.after(() => s.destroy());
  await s.loadLibraries(libraryAbcs());
  const lengths: string[] = [];
  let text = "";
  const { loader, info, get, events } = loaderOf(s, (type, event) => {
    lengths.push(`${type} ${get(get(info, "bytes"), "length")} ${get(info, "bytesLoaded")}`);
    if (type === "ioError") {
      text = get(event, "text");
    }
  });
  // Flash's bytes are null before any load, an empty ByteArray from the load on.
  assert.equal(get(info, "bytes"), null);
  s.loads.requestLoadUrl(loader, "data.txt");
  assert.equal(get(get(info, "bytes"), "length"), 0);
  await deliver(s);
  assert.deepEqual(events, ["open", "progress", "progress", "httpStatus", "ioError"]);
  assert.deepEqual(lengths, [
    "open 0 0",
    "progress 0 0",
    "progress 0 10",
    "httpStatus 0 10",
    "ioError 0 10",
  ]);
  assert.equal(
    text,
    "Error #2124: Loaded file is an unknown type. URL: https://example.test/data.txt",
  );
});
