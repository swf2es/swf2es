// A SWF with nothing on its one frame, for a page or a test to fill by
// scripting: its size, its frame rate, its background and which
// ActionScript it is of, which FFDec or an authoring tool would write.
import * as tags from "./tags.js";

/** What a blank movie is made of (blankSwf). */
export interface BlankMovie {
  /** The stage's width, in pixels. */
  width: number;
  /** The stage's height, in pixels. */
  height: number;
  /** Frames per second, below 256: 24 by default. */
  frameRate?: number;
  /** The stage's colour, 0xRRGGBB: white by default. */
  background?: number;
  /** Which ActionScript scripts it: 3 by default, 2 for 1 and 2. */
  actionScript?: 2 | 3;
  /**
   * The SWF version, by which Flash decides much of what a movie does: by
   * default 43, Flash Player 32's, and 8 for ActionScript 2. ActionScript 3
   * needs 9 at least.
   */
  version?: number;
}

/** Twips a pixel, in which a SWF tells its size. */
const TWIPS = 20;

/** FileAttributes' flags: ActionScript 3, and the network for a SWF played from a file. */
const ACTION_SCRIPT_3 = 0x08;
const USE_NETWORK = 0x01;

/** The bytes of a SWF of one empty frame. A RangeError for what a SWF cannot say. */
export function blankSwf(movie: BlankMovie): Uint8Array {
  const { width, height, frameRate = 24, background = 0xffffff, actionScript = 3 } = movie;
  const as3 = actionScript === 3;
  const { version = as3 ? 43 : 8 } = movie;
  whole("actionScript", actionScript, 2, 3);
  const xMax = whole("width", width, 1, 0x3fffffff, TWIPS);
  const yMax = whole("height", height, 1, 0x3fffffff, TWIPS);
  // 8.8 fixed point.
  const rate = whole("frameRate", frameRate, 1, 0xffff, 256);
  const colour = whole("background", background, 0, 0xffffff);
  const body = [
    ...rect(xMax, yMax),
    ...u16(rate),
    ...u16(1),
    ...tag(tags.FileAttributes, [USE_NETWORK | (as3 ? ACTION_SCRIPT_3 : 0), 0, 0, 0]),
    ...tag(tags.SetBackgroundColor, [colour >> 16, (colour >> 8) & 0xff, colour & 0xff]),
    ...tag(tags.ShowFrame, []),
    ...tag(tags.End, []),
  ];
  const length = 8 + body.length;
  return Uint8Array.of(
    ...[0x46, 0x57, 0x53],
    whole("version", version, as3 ? 9 : 1, 0xff),
    ...[length, 0, 0, 0],
    ...body,
  );
}

/** `value` in the whole parts a SWF keeps it in, `parts` to one, from `least` to `most` of them. */
function whole(what: string, value: number, least: number, most: number, parts = 1): number {
  const kept = Math.round(value * parts);
  if (!(kept >= least && kept <= most)) {
    throw new RangeError(`swf2es: a blank movie cannot have the ${what} ${value}`);
  }

  return kept;
}

const u16 = (value: number) => [value & 0xff, value >> 8];

/** A tag of a short body: its code and length in one word, then the body. */
const tag = (code: number, body: number[]) => [...u16((code << 6) | body.length), ...body];

/** A RECT from (0, 0) to (`xMax`, `yMax`): the bits each field takes, a sign among them, then the fields. */
function rect(xMax: number, yMax: number): number[] {
  const size = 33 - Math.clz32(Math.max(xMax, yMax));
  const field = (value: number, bits: number) => value.toString(2).padStart(bits, "0");
  const bits = field(size, 5) + [0, xMax, 0, yMax].map((value) => field(value, size)).join("");
  const bytes: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8).padEnd(8, "0"), 2));
  }

  return bytes;
}
