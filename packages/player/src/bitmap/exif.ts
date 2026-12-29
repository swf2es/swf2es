// An image's Exif data, by whose orientation a browser turns it, where Flash
// shows it as it is stored (docs/architecture/bitmaps.md). createImageBitmap
// and ImageDecoder do so whatever they are asked, so they get none.

/** Where bytes of a file start and end. */
type Range = [start: number, end: number];

/** Whether `text` is at `at`. */
const says = (data: Uint8Array, at: number, text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    if (data[at + i] !== text.charCodeAt(i)) {
      return false;
    }
  }

  return true;
};

/** A JPEG's APP1 segments of Exif data, all before its first scan. */
function inJpeg(data: Uint8Array): Range[] {
  const found: Range[] = [];
  let at = 2;
  while (at + 4 <= data.length && data[at] === 0xff && data[at + 1] !== 0xda) {
    if (data[at + 1] === 0xff) {
      // A fill byte before a marker.
      at++;
      continue;
    }

    const end = at + 2 + ((data[at + 2] << 8) | data[at + 3]);
    if (data[at + 1] === 0xe1 && says(data, at + 4, "Exif")) {
      found.push([at, end]);
    }

    at = end;
  }

  return found;
}

/** A PNG's eXIf chunks, before its pixels or after them. */
function inPng(data: Uint8Array): Range[] {
  const found: Range[] = [];
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 8;
  while (at + 12 <= data.length) {
    const end = at + 12 + view.getUint32(at);
    if (says(data, at + 4, "eXIf")) {
      found.push([at, end]);
    }

    at = end;
  }

  return found;
}

/** An image's file without its Exif data: itself where it has none. */
export function withoutExif(data: Uint8Array, format: "jpeg" | "png" | "gif"): Uint8Array {
  const found = format === "jpeg" ? inJpeg(data) : format === "png" ? inPng(data) : [];
  if (found.length === 0) {
    return data;
  }

  const out = new Uint8Array(data.length);
  let length = 0;
  let from = 0;
  for (const [start, end] of [...found, [data.length, data.length]]) {
    out.set(data.subarray(from, start), length);
    length += start - from;
    from = Math.min(end, data.length);
  }

  return out.subarray(0, length);
}
