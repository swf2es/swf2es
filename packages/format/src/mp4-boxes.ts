// An MP4's boxes (ISO/IEC 14496-12, 4.2): each has its size, a type of four
// letters and what is in it, which may be more boxes. They are read where
// they are, one level at a time. What a box says of its size is not trusted:
// one that ends past what it is in ends with that.

/** A type as the number its four letters make; © is one of them in a tag's. */
const typeOf = (name: string): number =>
  ((name.charCodeAt(0) << 24) |
    (name.charCodeAt(1) << 16) |
    (name.charCodeAt(2) << 8) |
    name.charCodeAt(3)) >>>
  0;

export const nameOf = (type: number): string =>
  String.fromCharCode(type >>> 24, (type >> 16) & 0xff, (type >> 8) & 0xff, type & 0xff);

export const viewOf = (data: Uint8Array): DataView =>
  new DataView(data.buffer, data.byteOffset, data.length);

/** The 64-bit number at `at`, which may be past what a number holds exactly: more than any file has. */
export const long = (view: DataView, at: number): number =>
  view.getUint32(at) * 0x100000000 + view.getUint32(at + 4);

/** A box's own size and that of its header, by the 8 bytes it starts with, or 16 where its size is in the last 8. */
export interface BoxHeader {
  type: number;
  header: 8 | 16;
  /** With the header; 0 where it goes on to the end of the file. */
  size: number;
}

/** The size a header has in the 8 bytes after its type. */
const LONG = 1;

/** The header at the start of `bytes`: null where that is not whole, or the size less than its own. */
export function boxHeader(bytes: Uint8Array): BoxHeader | null {
  if (bytes.length < 8) {
    return null;
  }

  const view = viewOf(bytes);
  const size = view.getUint32(0);
  const type = view.getUint32(4);
  if (size !== LONG) {
    return size === 0 || size >= 8 ? { type, header: 8, size } : null;
  }

  const real = bytes.length < 16 ? 0 : long(view, 8);
  return real < 16 ? null : { type, header: 16, size: real };
}

/** The boxes in `data` one after another, from `at` on: what each has in it. */
export function* boxesIn(data: Uint8Array, at = 0): Generator<{ type: number; data: Uint8Array }> {
  let from = at;
  for (;;) {
    const header = boxHeader(data.subarray(from, from + 16));
    if (!header) {
      return;
    }

    const size = header.size || data.length - from;
    yield { type: header.type, data: data.subarray(from + header.header, from + size) };
    from += size;
  }
}

/** What the first box of the type `name` in `data` has in it; null for none. */
export function boxIn(data: Uint8Array | null, name: string, at = 0): Uint8Array | null {
  const type = typeOf(name);
  for (const box of data ? boxesIn(data, at) : []) {
    if (box.type === type) {
      return box.data;
    }
  }

  return null;
}
