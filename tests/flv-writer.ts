// Writes FLV files for tests: the file's header, then each tag with its size after it.

const u24 = (n: number): number[] => [(n >> 16) & 255, (n >> 8) & 255, n & 255];
const u32 = (n: number): number[] => [(n >>> 24) & 255, ...u24(n)];

/** A tag, its size after it left out; `type` is its whole first byte. */
export function flvTag(
  type: number,
  body: ArrayLike<number>,
  { time = 0, streamId = 0 } = {},
): Uint8Array {
  const tag = new Uint8Array(11 + body.length);
  tag.set([type, ...u24(body.length), ...u24(time), (time >> 24) & 255, ...u24(streamId)]);
  tag.set(body, 11);
  return tag;
}

/** The header, its flags those of sound (4) and video (1), with `more` bytes after those the reader knows. */
export function flvHeader({ version = 1, flags = 5, more = 0 } = {}): Uint8Array {
  const header = new Uint8Array(9 + more).fill(0xee);
  header.set([0x46, 0x4c, 0x56, version, flags, ...u32(9 + more)]);
  return header;
}

/** `tags` as they follow a header: the size before each, and that of the last; a number stands for a wrong size after the tag before it. */
export function flvTags(tags: readonly (Uint8Array | number)[]): Uint8Array {
  const parts: (Uint8Array | number[])[] = [];
  let before = 0;
  for (const tag of tags) {
    if (typeof tag === "number") {
      before = tag;
    } else {
      parts.push(u32(before), tag);
      before = tag.length;
    }
  }

  return joined([...parts, u32(before)]);
}

export function flv(tags: readonly (Uint8Array | number)[], header = flvHeader()): Uint8Array {
  return joined([header, flvTags(tags)]);
}

function joined(parts: readonly ArrayLike<number>[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }

  return all;
}
