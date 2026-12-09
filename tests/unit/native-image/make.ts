// Writes this folder's JPEG and GIF fixtures for native-image.test.ts and
// tests/player/native-images.ts: a picture of this script's own drawn as
// a PNG, then encoded by ImageMagick (`magick`, which must be on the PATH)
// in each layout a decoder must read. Run by hand after a change, then
// `node tests/player/native-images.ts --update` for their digests. All
// are made from that picture alone, so they are the repository's own:
//
//   node tests/unit/native-image/make.ts
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const here = fileURLToPath(new URL(".", import.meta.url));

function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
  }

  return ~c >>> 0;
}

function chunk(type: string, body: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, "latin1");
  out.set(body, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

/** An 8-bit RGBA PNG of `width` by `height`: waves, a ramp and edges, with alpha where `alpha`. */
function picture(width: number, height: number, alpha: boolean): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * (width * 4 + 1) + 1 + x * 4;
      rows[at] = Math.round(127 + 120 * Math.sin(x * 0.21 + y * 0.05));
      rows[at + 1] = Math.round(127 + 120 * Math.cos(y * 0.17 - x * 0.07));
      rows[at + 2] = (x * 7 + y * 13 + (((x * 31) ^ (y * 17)) % 61)) & 255;
      rows[at + 3] = !alpha ? 255 : x < width / 3 ? 0 : x < (2 * width) / 3 ? 255 : (x * 9) & 255;
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

const work = mkdtempSync(join(tmpdir(), "swf2es-image-fixtures-"));
try {
  const opaque = join(work, "opaque.png");
  const clear = join(work, "clear.png");
  writeFileSync(opaque, picture(37, 23, false));
  writeFileSync(clear, picture(37, 23, true));
  const magick = (...args: string[]) => execFileSync("magick", args, { stdio: "inherit" });
  const jpeg = (name: string, ...options: string[]) =>
    magick(opaque, "-strip", ...options, join(here, `${name}.jpg`));

  jpeg("baseline-444", "-quality", "85", "-sampling-factor", "1x1");
  jpeg("baseline-422", "-quality", "85", "-sampling-factor", "2x1");
  jpeg("baseline-420", "-quality", "85", "-sampling-factor", "2x2");
  jpeg("baseline-440", "-quality", "85", "-sampling-factor", "1x2");
  jpeg("baseline-411", "-quality", "85", "-sampling-factor", "4x1");
  jpeg("progressive-444", "-quality", "70", "-sampling-factor", "1x1", "-interlace", "JPEG");
  jpeg("progressive-420", "-quality", "70", "-sampling-factor", "2x2", "-interlace", "JPEG");
  jpeg(
    "restart-420",
    "-quality",
    "90",
    "-sampling-factor",
    "2x2",
    "-define",
    "jpeg:restart-interval=1",
  );
  jpeg("gray", "-quality", "90", "-colorspace", "Gray");
  // ImageMagick's CMYK is Adobe's YCCK (APP14's transform 2).
  jpeg("ycck", "-quality", "90", "-colorspace", "CMYK");

  const gif = (name: string, ...options: string[]) => magick(...options, join(here, `${name}.gif`));
  gif("plain", opaque, "-colors", "200");
  gif("interlaced", opaque, "-colors", "64", "-interlace", "GIF");
  gif("transparent", clear, "-colors", "64");
  // The first frame smaller than the logical screen, away from its corner: the rest is transparent.
  gif("offset", clear, "-colors", "64", "-repage", "60x40+5+7");
  gif(
    "animated",
    "-delay",
    "10",
    opaque,
    "-colors",
    "32",
    "(",
    opaque,
    "-flop",
    "-colors",
    "32",
    ")",
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
