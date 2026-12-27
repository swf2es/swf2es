// @swf2es/native/image, Wuffs' PNG, JPEG and GIF decoders: PNGs of every
// colour type, depth and interlacing to the exact pixels png.ts wrote them
// from, and the JPEG and GIF fixtures of native-image/ to the digests of
// the pixels tests/player/native-images.ts found Chrome gives (YCCK aside,
// within 1); then what it refuses, cleanly, and the module still decoding;
// and the sizes it tells without decoding, the decoded images'.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { constants, inflateSync } from "node:zlib";
import {
  decodeImage,
  imageSize,
  imageTraps,
  MAX_IMAGE_PIXELS,
} from "../../packages/native/dist/image/index.js";
import { crc32, dataRows, type PngCase, pngCases, withRows, writePng } from "./native-image/png.ts";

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

/** Where a JPEG's first scan's header is. */
function scanOf(jpeg: Uint8Array): number {
  let at = 2;
  while (!(jpeg[at] === 0xff && jpeg[at + 1] === 0xda)) {
    at += 2 + ((jpeg[at + 2] << 8) | jpeg[at + 3]);
  }

  return at;
}

const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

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
    ["a JPEG cut short in its scan's header", jpeg.subarray(0, scanOf(jpeg) + 8), "jpeg"],
    ["a GIF cut short in its frame's header", gif.subarray(0, gif.indexOf(0x2c, 781) + 9), "gif"],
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
  const sos = scanOf(jpeg);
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

/** Whether each of `rows` of two images' pixels is the same. */
const alike = (a: Uint8Array, b: Uint8Array, stride: number, rows: number) =>
  Buffer.compare(a.subarray(0, stride * rows), b.subarray(0, stride * rows)) === 0;

test("a JPEG is drawn as far as its scans go, the rest grey, as Flash draws it", () => {
  const lines = Uint8Array.of(0xff, 0xdc, 0, 4, 0, 23);
  for (const name of Object.keys(digests).filter((n) => n.endsWith(".jpg"))) {
    const jpeg = fixture(name);
    const whole = decodeImage(jpeg, "jpeg")?.rgba;
    assert.ok(whole, name);

    // Without its EOI, whatever is in its place, and with a DNL, its height told after a scan.
    const end = jpeg.length - 2;
    const scans = jpeg.subarray(0, end);
    for (const [what, file] of [
      ["no EOI", scans],
      ["half of one", jpeg.subarray(0, end + 1)],
      ["half of another marker", join(scans, Uint8Array.of(0xff, 0xda))],
      ["a DNL", join(scans, lines, jpeg.subarray(end))],
      ["a DNL and no EOI", join(scans, lines)],
      ["another image after it", join(jpeg, fixture("gray.jpg"))],
    ] as const) {
      assert.deepEqual(decodeImage(file, "jpeg")?.rgba, whole, `${name}: ${what}`);
    }

    // Cut short: alike after other images, whose pixels are in the memory it is given.
    const start = scanOf(jpeg);
    const cut = jpeg.subarray(0, start + ((jpeg.length - start) >> 1));
    const first = decodeImage(cut, "jpeg")?.rgba;
    assert.ok(first, name);
    decodeImage(jpeg, "jpeg");
    assert.deepEqual(decodeImage(cut, "jpeg")?.rgba, first, name);
    const another = join(cut, fixture("gray.jpg"));
    assert.deepEqual(decodeImage(another, "jpeg")?.rgba, first, `${name}: another image within it`);
  }

  // A baseline one's scan goes down it, and holds nothing of what it does not reach.
  const jpeg = fixture("baseline-420.jpg");
  const start = scanOf(jpeg);
  const whole = decodeImage(jpeg, "jpeg");
  const cut = decodeImage(jpeg.subarray(0, jpeg.length - ((jpeg.length - start) >> 2)), "jpeg");
  assert.ok(whole && cut);
  assert.equal(alike(cut.rgba, whole.rgba, 37 * 4, 8), true);
  assert.equal(alike(cut.rgba, whole.rgba, 37 * 4, 23), false);
  assert.deepEqual(pixel(cut, 36, 22), [128, 128, 128, 255]);
  const none = decodeImage(jpeg.subarray(0, start + 2 + jpeg[start + 3]), "jpeg");
  assert.deepEqual(none && [pixel(none, 20, 2), pixel(none, 36, 22)], [
    [128, 128, 128, 255],
    [128, 128, 128, 255],
  ]);

  // A progressive one's height may be told between its scans, and scans that are wrong, or
  // whose tables are, leave what the ones before them drew.
  const progressive = fixture("progressive-420.jpg");
  const codes = scanOf(progressive) + 2 + 12;
  const next = progressive.findIndex((b, i) => i >= codes && b === 0xff && progressive[i + 1] > 0);
  const [head, tail] = [progressive.subarray(0, next), progressive.subarray(next)];
  assert.deepEqual(
    decodeImage(join(head, lines, tail), "jpeg")?.rgba,
    decodeImage(progressive, "jpeg")?.rgba,
  );
  const wrongTable = Uint8Array.of(0xff, 0xc4, 0, 4, 0xff, 0xff);
  const coarse = decodeImage(head, "jpeg")?.rgba;
  assert.ok(coarse);
  assert.deepEqual(decodeImage(join(head, wrongTable, tail), "jpeg")?.rgba, coarse);
  assert.notDeepEqual(decodeImage(progressive, "jpeg")?.rgba, coarse);
  assert.equal(imageTraps(), 0);
});

test("a GIF is drawn as far as its codes go, the rest transparent", () => {
  const gif = fixture("plain.gif");
  const whole = decodeImage(gif, "gif");
  const cut = decodeImage(gif.subarray(0, gif.length - ((gif.length - 781) >> 1)), "gif");
  assert.ok(whole && cut);
  assert.equal(alike(cut.rgba, whole.rgba, 37 * 4, 4), true);
  assert.deepEqual([pixel(whole, 36, 22)[3], pixel(cut, 36, 22)], [255, [0, 0, 0, 0]]);
  assert.equal(imageTraps(), 0);
});

test("a PNG of too many rows, too few or of an unknown filter is drawn, as Flash draws it", () => {
  for (const name of ["type 2 depth 8", "type 6 depth 8", "type 3 depth 8"]) {
    const c = pngCases().find((candidate) => candidate.name === name);
    assert.ok(c, name);
    const { png, rgba } = writePng(c);
    const change = (what: (rows: Buffer) => Uint8Array) => {
      const image = decodeImage(withRows(png, what), "png");
      assert.ok(image, name);
      return image;
    };

    assert.deepEqual(change((rows) => Buffer.concat([rows, rows])).rgba, rgba, name);

    // Five rows of eleven, and one cut short.
    const stride = c.width * 4;
    const row = (rows: Buffer) => rows.length / c.height;
    const short = change((rows) => rows.subarray(0, 5 * row(rows) + 3));
    assert.equal(alike(short.rgba, rgba, stride, 5), true, name);
    const rest = name === "type 2 depth 8" ? [0, 0, 0, 255] : [0, 0, 0, 0];
    if (name !== "type 3 depth 8") {
      assert.deepEqual(pixel(short, 12, 10), rest, name);
    }

    const filtered = change((rows) => {
      rows[6 * row(rows)] = 9;
      return rows;
    });
    assert.equal(alike(filtered.rgba, rgba, stride, 6), true, name);
  }

  assert.equal(imageTraps(), 0);
});

/** What a pixel is where a PNG's data does not reach: black, transparent where it may be. */
const unwritten = (c: PngCase) => [
  0,
  0,
  0,
  c.transparency || c.colorType === 4 || c.colorType === 6 ? 0 : 255,
];

test("a damaged PNG's rows that come are the whole image's, whatever filter each pass starts with", () => {
  for (const c of pngCases()) {
    const rows = dataRows(c);
    const rest = unwritten(c);
    for (let filter = 0; filter < 5; filter++) {
      const { png, rgba } = writePng(c, 1, filter);
      const check = (what: string, damaged: Uint8Array, came: number) => {
        const expected = new Uint8Array(rgba.length);
        for (let i = 0; i < expected.length; i += 4) {
          expected.set(rest, i);
        }

        for (const { pixels } of rows.filter(({ end }) => end <= came)) {
          for (const at of pixels) {
            expected.set(rgba.subarray(at * 4, at * 4 + 4), at * 4);
          }
        }

        const name = `${c.name}, filter ${filter}, ${what}`;
        assert.deepEqual(decodeImage(damaged, "png")?.rgba, expected, name);
        assert.deepEqual(imageSize(damaged, "png"), { width: c.width, height: c.height }, name);
      };

      const all = rows[rows.length - 1].end;
      const same = (data: Buffer) => data;
      check(
        "twice its rows",
        withRows(png, (data) => join(data, data)),
        all,
      );
      check(
        "no Adler-32",
        withRows(png, same, (codes) => codes.subarray(0, -4)),
        all,
      );

      // Ending with each row, each pass's last among them, and a byte before.
      for (const { end } of rows) {
        for (const length of [end - 1, end]) {
          check(
            `${length} bytes`,
            withRows(png, (data) => data.subarray(0, length)),
            length,
          );
        }
      }

      for (const part of [0.3, 0.6, 0.9]) {
        let came = 0;
        const cut = withRows(png, same, (codes) => {
          const some = codes.subarray(0, Math.floor(codes.length * part));
          came = inflateSync(some, { finishFlush: constants.Z_SYNC_FLUSH }).length;
          return some;
        });
        check(`${part} of its codes`, cut, came);
      }
    }
  }

  assert.equal(imageTraps(), 0);
});

test("an image's size is told as decoding gives it, wherever the file is cut short", () => {
  const files: [string, Uint8Array, "png" | "jpeg" | "gif"][] = [
    ...pngCases().map((c) => [c.name, writePng(c).png, "png"] as [string, Uint8Array, "png"]),
    ...Object.keys(digests).map(
      (name) =>
        [name, fixture(name), name.endsWith(".gif") ? "gif" : "jpeg"] as [
          string,
          Uint8Array,
          "jpeg" | "gif",
        ],
    ),
  ];
  for (const [name, data, format] of files) {
    const image = decodeImage(data, format);
    assert.ok(image, name);
    const { width, height } = image;
    assert.deepEqual(imageSize(data, format), { width, height }, name);
    assert.deepEqual(imageSize(data, format, width * height), { width, height }, name);
    assert.equal(imageSize(data, format, width * height - 1), null, `${name} past the limit`);

    // Wherever it is cut, a size is told only where it still decodes, and where it is.
    for (let end = 0; end < data.length; end++) {
      const cut = data.subarray(0, end);
      assert.deepEqual(
        imageSize(cut, format),
        decodeImage(cut, format) && { width, height },
        `${name} cut at ${end}`,
      );
    }
  }

  // Nor of a JPEG with a Huffman table or a scan's header that no decoder takes.
  for (const [marker, at] of [
    [0xc4, 5],
    [0xda, 5],
  ]) {
    const jpeg = fixture("baseline-420.jpg");
    const segment = jpeg.findIndex((b, i) => b === 0xff && jpeg[i + 1] === marker);
    jpeg.fill(0xff, segment + at, segment + at + 4);
    assert.equal(imageSize(jpeg, "jpeg"), null, marker.toString(16));
    assert.equal(decodeImage(jpeg, "jpeg"), null, marker.toString(16));
  }

  // Wrong codes of a PNG, whose chunks are whole, are found by decoding them alone.
  const { png } = writePng(pngCases()[0]);
  const wrong = changeChunk(png, "IDAT", (body) => body.fill(0xff, 2, 8), true);
  assert.deepEqual(imageSize(wrong, "png"), { width: 13, height: 11 });
  assert.equal(decodeImage(wrong, "png"), null);
  assert.equal(imageTraps(), 0);
});
