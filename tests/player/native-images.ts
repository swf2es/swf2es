// The player's two image decoders against each other: what Chrome decodes
// through the browser's path (images.ts' decodeInBrowser: ImageDecoder for
// PNGs and GIFs, createImageBitmap and a canvas for JPEGs) and what node
// decodes through Wuffs' (@swf2es/native/image), which plays where there is
// no browser. They give the same pixels, byte for byte, on every PNG of
// tests/unit/native-image/png.ts' cases and the JPEG and GIF fixtures
// there, but for two things the player cannot tell apart or Flash does not
// show:
//
//   - a grey or RGB PNG's pixel of tRNS's colour is transparent black in
//     Wuffs' and keeps its colour in Chrome's; the player premultiplies
//     both to 0;
//   - a YCCK JPEG (Adobe's transform 2, as ImageMagick writes CMYK) is
//     within 1 a channel, rounded otherwise on the way to RGB.
//
// native-image.test.ts holds node's pixels of the fixtures to the digests
// in digests.json; --update writes them, once node's match Chrome's.
//
//   node tests/player/native-images.ts [--update]
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeImage } from "@swf2es/native/image";
import { pngCases, writePng } from "../unit/native-image/png.ts";
import { withPage } from "./chrome.ts";

const fixtures = fileURLToPath(new URL("../unit/native-image/", import.meta.url));
const digestsFile = `${fixtures}digests.json`;
const update = process.argv.includes("--update");

/** How far a fixture's channels may be from Chrome's. */
const TOLERANCE: Record<string, number> = { "ycck.jpg": 1 };

/** In the page: the file decoded by the player's own browser path, its pixels as base64. */
const BROWSER = `async (base64, format) => {
  const { decodeInBrowser } = await import("/player/bitmap/images.js");
  const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const image = await decodeInBrowser(data, format);
  if (!image) {
    return null;
  }

  let text = "";
  for (let i = 0; i < image.rgba.length; i += 8192) {
    text += String.fromCharCode(...image.rgba.subarray(i, i + 8192));
  }

  return { width: image.width, height: image.height, rgba: btoa(text) };
}`;

/** How `native`'s pixels part from `chrome`'s beyond `tolerance`; null where they do not. */
function difference(native: Uint8Array, chrome: Uint8Array, tolerance: number): string | null {
  let count = 0;
  for (let i = 0; i < chrome.length; i += 4) {
    if (native[i + 3] === 0 && chrome[i + 3] === 0) {
      continue;
    }

    for (let k = 0; k < 4; k++) {
      if (Math.abs(native[i + k] - chrome[i + k]) > tolerance) {
        count++;
      }
    }
  }

  return count === 0 ? null : `${count} channels differ`;
}

const files: { name: string; data: Uint8Array; format: "png" | "jpeg" | "gif" }[] = [
  ...pngCases().map((c) => ({ name: c.name, data: writePng(c).png, format: "png" as const })),
  ...readdirSync(fixtures)
    .filter((f) => /\.(jpg|gif)$/.test(f))
    .sort()
    .map((f) => ({
      name: f,
      data: new Uint8Array(readFileSync(`${fixtures}${f}`)),
      format: f.endsWith(".gif") ? ("gif" as const) : ("jpeg" as const),
    })),
];

const digests: Record<string, string> = update ? {} : JSON.parse(readFileSync(digestsFile, "utf8"));
let failures = 0;
await withPage("Object", async (evaluate) => {
  for (const { name, data, format } of files) {
    const answer = await evaluate<{ width: number; height: number; rgba: string } | null>(
      `(${BROWSER})(${JSON.stringify(Buffer.from(data).toString("base64"))}, "${format}")`,
    );
    const native = decodeImage(data, format);
    if (answer.exception || !answer.value || !native) {
      console.log(`FAIL ${name}: ${native ? "Chrome" : "node"} decoded nothing`);
      failures++;
      continue;
    }

    const chrome = answer.value;
    const failure =
      native.width !== chrome.width || native.height !== chrome.height
        ? `${native.width}x${native.height}, Chrome ${chrome.width}x${chrome.height}`
        : difference(native.rgba, Buffer.from(chrome.rgba, "base64"), TOLERANCE[name] ?? 0);
    if (failure) {
      console.log(`FAIL ${name}: ${failure}`);
      failures++;
      continue;
    }

    if (format === "png") {
      continue;
    }

    const digest = `${native.width}x${native.height} ${createHash("sha256").update(native.rgba).digest("hex")}`;
    if (update) {
      digests[name] = digest;
    } else if (digests[name] !== digest) {
      console.log(`FAIL ${name}: not digests.json's pixels (--update after a new fixture)`);
      failures++;
    }
  }
});

if (update && failures === 0) {
  writeFileSync(digestsFile, `${JSON.stringify(digests, null, 2)}\n`);
}

console.log(`${files.length - failures}/${files.length} images decode alike in Chrome and in node`);
process.exit(failures === 0 ? 0 : 1);
