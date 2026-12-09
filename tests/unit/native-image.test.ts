// @swf2es/native/image, Wuffs' PNG, JPEG and GIF decoders: PNGs of every
// colour type, depth and interlacing to the exact pixels png.ts wrote them
// from, and the JPEG and GIF fixtures of native-image/ to the digests of
// the pixels tests/player/native-images.ts found Chrome gives (YCCK aside,
// within 1); then what it refuses, cleanly, and the module still decoding.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  decodeImage,
  imageTraps,
  MAX_IMAGE_PIXELS,
} from "../../packages/native/dist/image/index.js";
import { crc32, pngCases, writePng } from "./native-image/png.ts";

const fixtures = new URL("./native-image/", import.meta.url);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(name, fixtures)));
const digests: Record<string, string> = JSON.parse(
  readFileSync(new URL("digests.json", fixtures), "utf8"),
);

/** The first pixel at (x, y), straight RGBA. */
function pixel(image: { width: number; rgba: Uint8Array }, x: number, y: number): number[] {
  const at = (y * image.width + x) * 4;
  return [...image.rgba.subarray(at, at + 4)];
}

test("PNGs of every colour type, depth and interlacing decode exactly", () => {
  for (const c of pngCases()) {
    for (const seed of [1, 2]) {
      const { png, rgba } = writePng(c, seed);
      const image = decodeImage(png, "png");
      assert.ok(image, c.name);
      assert.deepEqual([image.width, image.height], [c.width, c.height], c.name);
      assert.deepEqual(image.rgba, rgba, c.name);
    }
  }
});

test("the JPEG and GIF fixtures decode to Chrome's pixels", () => {
  const names = readdirSync(fixtures).filter((f) => /\.(jpg|gif)$/.test(f));
  assert.deepEqual(names.sort(), Object.keys(digests).sort());
  for (const name of names) {
    const image = decodeImage(fixture(name), name.endsWith(".gif") ? "gif" : "jpeg");
    assert.ok(image, name);
    const digest = createHash("sha256").update(image.rgba).digest("hex");
    assert.equal(`${image.width}x${image.height} ${digest}`, digests[name], name);
  }
});

test("a GIF is its first frame on its logical screen, transparent where the frame is not", () => {
  const offset = decodeImage(fixture("offset.gif"), "gif");
  assert.ok(offset);
  assert.deepEqual([offset.width, offset.height], [60, 40]);
  // The frame is 37 by 23 at (5, 7); its leftmost third is transparent.
  assert.deepEqual(pixel(offset, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixel(offset, 59, 39), [0, 0, 0, 0]);
  assert.equal(pixel(offset, 5 + 36, 7 + 22)[3], 255);

  const animated = decodeImage(fixture("animated.gif"), "gif");
  assert.ok(animated);
  // The second frame is the first mirrored: the first's left edge is not its right.
  assert.notDeepEqual(pixel(animated, 0, 5), pixel(animated, 36, 5));
});

test("what is not an image of its format, or too large, is refused, and the module goes on", () => {
  const { png, rgba } = writePng(pngCases()[0]);
  const jpeg = fixture("baseline-420.jpg");
  const gif = fixture("plain.gif");
  const refused: [string, Uint8Array, "png" | "jpeg" | "gif"][] = [
    ["nothing", new Uint8Array(0), "png"],
    ["garbage", Uint8Array.from({ length: 300 }, (_, i) => (i * 37) & 255), "jpeg"],
    ["a PNG named a JPEG", png, "jpeg"],
    ["a JPEG named a GIF", jpeg, "gif"],
    ["a GIF named a PNG", gif, "png"],
    ["a PNG cut short", png.subarray(0, png.length - 20), "png"],
    ["a PNG without its header", png.subarray(0, 30), "png"],
    ["a JPEG cut short", jpeg.subarray(0, jpeg.length >> 1), "jpeg"],
    ["a GIF cut short", gif.subarray(0, gif.length >> 1), "gif"],
  ];
  for (const [what, data, format] of refused) {
    assert.equal(decodeImage(data, format), null, what);
  }

  // 13 by 11 pixels: refused under 143, decoded at it.
  assert.equal(decodeImage(png, "png", 142), null);
  assert.deepEqual(decodeImage(png, "png", 143)?.rgba, rgba);
  assert.equal(decodeImage(png, "png", -1), null);
  assert.equal(decodeImage(png, "png", Number.NaN), null);
  assert.equal(MAX_IMAGE_PIXELS, 1 << 25);

  // A header that names more pixels than the limit is refused before any are decoded.
  const huge = changeChunk(
    png,
    "IHDR",
    (body) => {
      new DataView(body.buffer, body.byteOffset).setUint32(0, 1 << 20);
      new DataView(body.buffer, body.byteOffset).setUint32(4, 1 << 20);
    },
    true,
  );
  assert.equal(decodeImage(huge, "png"), null);

  assert.deepEqual(decodeImage(png, "png")?.rgba, rgba);
  assert.equal(imageTraps(), 0);
});

/** `png` with its first chunk of `type` changed by `change`, the chunk's CRC written again where `recrc`. */
function changeChunk(
  png: Uint8Array,
  type: string,
  change: (body: Uint8Array) => void,
  recrc: boolean,
): Uint8Array {
  const out = png.slice();
  const view = new DataView(out.buffer);
  for (let at = 8; at < out.length; at += 12 + view.getUint32(at)) {
    const length = view.getUint32(at);
    if (String.fromCharCode(...out.subarray(at + 4, at + 8)) === type) {
      change(out.subarray(at + 8, at + 8 + length));
      if (recrc) {
        view.setUint32(at + 8 + length, crc32(out.subarray(at + 4, at + 8 + length)));
      }

      return out;
    }
  }

  throw new Error(`no ${type}`);
}

test("CRCs are checked through the IDATs and zlib's Adler-32 too, and what follows is not, as Flash's", () => {
  const { png, rgba } = writePng(pngCases()[0]);
  const flipLast = (body: Uint8Array) => {
    body[body.length - 1] ^= 0xff;
  };
  const join = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }

    return out;
  };
  // IHDR's CRC, the 4 bytes after its 13.
  const header = png.slice();
  header[8 + 8 + 13] ^= 0xff;
  assert.equal(decodeImage(header, "png"), null);
  // IDAT's CRC, just before IEND's 12 bytes.
  const data = png.slice();
  data[png.length - 13] ^= 0xff;
  assert.equal(decodeImage(data, "png"), null);
  // The last byte of IDAT's zlib stream is its Adler-32's: Chrome ignores it, Flash does not.
  assert.equal(decodeImage(changeChunk(png, "IDAT", flipLast, true), "png"), null);

  // After the IDATs Flash wants a byte, any byte, and checks nothing: IEND's
  // CRC wrong or IEND cut short is shown, a file that stops at the last
  // IDAT's CRC is not.
  const end = png.slice();
  end[png.length - 1] ^= 0xff;
  assert.deepEqual(decodeImage(end, "png")?.rgba, rgba);
  for (const cut of [1, 4, 8, 11]) {
    assert.deepEqual(decodeImage(png.subarray(0, png.length - cut), "png")?.rgba, rgba, `${cut}`);
  }

  const idats = png.subarray(0, png.length - 12);
  assert.equal(decodeImage(idats, "png"), null);
  assert.deepEqual(decodeImage(join(idats, Uint8Array.of(0x41)), "png")?.rgba, rgba);

  // A tEXt chunk, which Wuffs skips unchecked: before the IDATs its CRC is
  // checked, as Flash checks it and Chrome does not; after them it is not,
  // nor is IEND wanted after it.
  const text = Uint8Array.from([0, 0, 0, 3, 0x74, 0x45, 0x58, 0x74, 0x61, 0, 0x62, 0, 0, 0, 0]);
  new DataView(text.buffer).setUint32(11, crc32(text.subarray(4, 11)));
  const badText = text.slice();
  badText[14] ^= 0xff;
  const head = png.subarray(0, 33);
  const rest = png.subarray(33);
  assert.deepEqual(decodeImage(join(head, text, rest), "png")?.rgba, rgba);
  assert.equal(decodeImage(join(head, badText, rest), "png"), null);
  assert.deepEqual(
    decodeImage(join(idats, badText, png.subarray(idats.length)), "png")?.rgba,
    rgba,
  );
  assert.deepEqual(decodeImage(join(idats, badText), "png")?.rgba, rgba);
  assert.deepEqual(decodeImage(join(idats, text), "png")?.rgba, rgba);
  assert.equal(imageTraps(), 0);
});

test("a JPEG without a scan is refused, as Flash refuses it, not given the last image's pixels", () => {
  const jpeg = fixture("baseline-444.jpg");
  let sos = 2;
  while (!(jpeg[sos] === 0xff && jpeg[sos + 1] === 0xda)) {
    sos += 2 + ((jpeg[sos + 2] << 8) | jpeg[sos + 3]);
  }

  const scanless = new Uint8Array(sos + 2);
  scanless.set(jpeg.subarray(0, sos));
  scanless.set([0xff, 0xd9], sos);
  for (const before of ["plain.gif", "gray.jpg"]) {
    assert.ok(decodeImage(fixture(before), before.endsWith(".gif") ? "gif" : "jpeg"));
    assert.equal(decodeImage(scanless, "jpeg"), null, before);
  }

  assert.equal(decodeImage(jpeg.subarray(0, sos), "jpeg"), null);
  assert.ok(decodeImage(jpeg, "jpeg"));
  assert.equal(imageTraps(), 0);
});
