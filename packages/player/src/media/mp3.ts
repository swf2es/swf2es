// What Flash reads of MP3 bytes before it decodes them: its frames, by
// their headers, past ID3v2 tags and other bytes between them. Flash
// counts a frame the bytes cut short in a sound's length but decodes only
// whole frames, and decodes a Xing, Info or VBRI frame as a frame of
// silence like any other (adl, the sound-extract case), where a browser's
// decoder reads it to trim the encoder's delay and padding. A header is
// trusted as the start of a run only with the next two frames' headers
// where it says they are, as decoders find their way into a stream, so
// that bytes that happen to look like one, in a tag or another format,
// are passed over.

/** Kilobits a second by bitrate index: MPEG-1 Layer III, then MPEG-2 and 2.5. */
const BITRATES = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];

/** Rates by index for MPEG-2.5, (reserved), MPEG-2 and MPEG-1, as the version bits number them. */
const RATES = [[11025, 12000, 8000], [], [22050, 24000, 16000], [44100, 48000, 32000]];

/** How many headers in a row, the first included, make a run. */
const RUN = 3;

export interface Mp3Frames {
  rate: number;
  channels: 1 | 2;
  samplesPerFrame: number;
  /** Frames whole and cut short, as Sound.length counts them. */
  frames: number;
  /** Where each whole frame starts and ends, in pairs. */
  whole: number[];
  /** Where reading goes on from with more bytes: after the last whole frame. */
  end: number;
}

interface Header {
  version: number;
  rate: number;
  channels: 1 | 2;
  samples: number;
  length: number;
  mpeg1: boolean;
}

function header(bytes: Uint8Array, at: number): Header | null {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) {
    return null;
  }

  const version = (bytes[at + 1] >> 3) & 3;
  const layer = (bytes[at + 1] >> 1) & 3;
  const bitrate = bytes[at + 2] >> 4;
  const rateIndex = (bytes[at + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rateIndex === 3) {
    return null;
  }

  const mpeg1 = version === 3;
  const rate = RATES[version][rateIndex];
  const padding = (bytes[at + 2] >> 1) & 1;
  const kbps = BITRATES[mpeg1 ? 0 : 1][bitrate];
  return {
    version,
    rate,
    channels: bytes[at + 3] >> 6 === 3 ? 1 : 2,
    samples: mpeg1 ? 1152 : 576,
    length: Math.floor(((mpeg1 ? 144 : 72) * kbps * 1000) / rate) + padding,
    mpeg1,
  };
}

/** A header of the stream's kind at `at`: its version, rate and channels those of `like`. */
function frameAt(bytes: Uint8Array, at: number, like: Header | null): Header | null {
  const h = header(bytes, at);
  if (
    !h ||
    (like && (h.version !== like.version || h.rate !== like.rate || h.channels !== like.channels))
  ) {
    return null;
  }

  return h;
}

/**
 * A header at `at` the next frames' headers follow, as many as the bytes hold
 * up to a run; undefined where more bytes are to come (`partial`) and these
 * end before the run does.
 */
function runAt(
  bytes: Uint8Array,
  at: number,
  like: Header | null,
  partial: boolean,
): Header | null | undefined {
  const first = frameAt(bytes, at, like);
  if (!first) {
    return null;
  }

  let next = at + first.length;
  for (let k = 1; k < RUN; k++) {
    if (next + 4 > bytes.length) {
      return partial ? undefined : first;
    }

    const h = frameAt(bytes, next, first);
    if (!h) {
      return null;
    }

    next += h.length;
  }

  return first;
}

/** The length of an ID3v2 tag at `at`, header, body and footer, or 0 for none. */
export function id3Length(bytes: Uint8Array, at: number): number {
  if (
    at + 10 > bytes.length ||
    bytes[at] !== 0x49 ||
    bytes[at + 1] !== 0x44 ||
    bytes[at + 2] !== 0x33 ||
    (bytes[at + 6] | bytes[at + 7] | bytes[at + 8] | bytes[at + 9]) & 0x80
  ) {
    return 0;
  }

  // Its size in seven-bit bytes.
  const size = (bytes[at + 6] << 21) | (bytes[at + 7] << 14) | (bytes[at + 8] << 7) | bytes[at + 9];
  return 10 + size + (bytes[at + 5] & 0x10 ? 10 : 0);
}

/** A tag's header, the most a search needs to tell what a place holds. */
const TAG_HEADER = 10;

/**
 * The next run of frames from `at`, past tags and anything else: where it
 * starts and its first header, or null for none, and where to look on from
 * once more bytes came. Where more are to come (`partial`), what they may
 * still decide is left for them.
 */
function nextRun(
  bytes: Uint8Array,
  at: number,
  like: Header | null,
  partial = false,
): [number, Header | null] {
  const last = bytes.length - (partial ? TAG_HEADER : 4);
  let p = at;
  while (p <= last) {
    const tag = id3Length(bytes, p);
    if (tag) {
      p += tag;
      continue;
    }

    const h = runAt(bytes, p, like, partial);
    if (h !== null) {
      return [p, h ?? null];
    }

    p++;
  }

  return [p, null];
}

/**
 * The frames of MP3 bytes, or null for bytes with none. Given what it read
 * of the bytes before more came after them, it reads on from there.
 */
export function mp3Frames(bytes: Uint8Array, before: Mp3Frames | null = null): Mp3Frames | null {
  let like = before?.whole.length ? header(bytes, before.whole[0]) : null;
  let whole: number[] = [];
  let from = 0;
  if (like && before) {
    whole = before.whole.slice();
    from = before.end;
  } else {
    [from, like] = nextRun(bytes, 0, null);
  }

  return like ? { ...kindOf(like), whole, ...readFrames(bytes, from, like, whole) } : null;
}

const kindOf = (h: Header) => ({ rate: h.rate, channels: h.channels, samplesPerFrame: h.samples });

/**
 * The frames from `from`, each whole one added to `whole`: how many there
 * are with one cut short, and where reading goes on from with more bytes.
 */
function readFrames(
  bytes: Uint8Array,
  from: number,
  like: Header,
  whole: number[],
  partial = false,
): { frames: number; end: number } {
  let frames = whole.length / 2;
  let at = from;
  let end = from;
  while (at + 4 <= bytes.length) {
    let h = frameAt(bytes, at, like);
    if (!h) {
      const [next, run] = nextRun(bytes, at, like, partial);
      if (!run) {
        // Bytes that hold no frame are not searched again with every piece.
        end = partial ? next : end;
        break;
      }

      at = next;
      h = run;
    }

    frames++;
    if (at + h.length > bytes.length) {
      break;
    }

    whole.push(at, at + h.length);
    at += h.length;
    end = at;
  }

  return { frames, end };
}

/** What decodes an MP3 frame by frame: its bytes and its whole frames, more of both as they come. */
export interface Mp3Source {
  readonly bytes: Uint8Array;
  readonly rate: number;
  readonly channels: 1 | 2;
  readonly samplesPerFrame: number;
  /** Where each whole frame starts and ends, in pairs. */
  readonly whole: readonly number[];
}

/** An MP3 as it comes from the network, a piece at a time: what came so far, and its whole frames. */
export class ArrivingMp3 implements Mp3Source {
  bytes: Uint8Array = new Uint8Array(0);
  /** 0 until its first frames have come. */
  rate = 0;
  channels: 1 | 2 = 1;
  samplesPerFrame = 0;
  readonly whole: number[] = [];
  /** Whether nothing more comes. */
  complete = false;
  /** Its frames, one cut short among them, as Sound.length counts them. */
  frames = 0;
  private like: Header | null = null;
  private end = 0;
  /** The bytes take() let go of. */
  private taken = 0;

  /** How long its whole frames last: a frame cut short is not played. */
  get durationMs(): number {
    const samples = (this.whole.length / 2) * this.samplesPerFrame;
    return this.rate === 0 ? 0 : (samples * 1000) / this.rate;
  }

  /** `piece` after what came. */
  append(piece: Uint8Array): void {
    const length = this.bytes.length;
    const size = length + piece.length;
    // Room past the bytes, which doubles as they outgrow it.
    let room = new Uint8Array(this.bytes.buffer);
    if (room.length < size) {
      room = new Uint8Array(Math.max(size, room.length * 2));
      room.set(this.bytes);
    }

    room.set(piece, length);
    this.bytes = room.subarray(0, size);
    this.read(true);
  }

  /** Nothing more comes: `bytes`, where given, is all of it in one piece, which it keeps instead. */
  finish(bytes: Uint8Array | null = null): void {
    this.bytes = bytes ?? this.bytes;
    this.complete = true;
    this.read(false);
  }

  /**
   * The last whole frame left out where something that is no sound follows
   * it, an ID3v1 tag or a single byte, as Flash's streaming sounds do; one
   * the file ends at, or ends inside the next of, stays.
   */
  leaveOutFollowed(): void {
    const { whole } = this;
    if (whole.length === this.frames * 2 && whole[whole.length - 1] < this.bytes.length) {
      whole.length -= 2;
      this.frames--;
    }
  }

  /**
   * The whole frames that came since the last take, each with its place in
   * all the bytes. They are kept no longer, nor are the bytes before them,
   * so that a sound decoded once as it comes takes no more room the longer
   * it lasts: what else is told here is then of the bytes left.
   */
  take(): { at: number; data: Uint8Array }[] {
    const { bytes, whole, taken } = this;
    const frames: { at: number; data: Uint8Array }[] = [];
    for (let i = 0; i < whole.length; i += 2) {
      frames.push({ at: taken + whole[i], data: bytes.subarray(whole[i], whole[i + 1]) });
    }

    // A tag may end past what came.
    const gone = Math.min(this.end, bytes.length);
    whole.length = 0;
    this.taken += gone;
    this.bytes = bytes.slice(gone);
    this.end -= gone;
    return frames;
  }

  private read(partial: boolean): void {
    if (this.like === null) {
      [this.end, this.like] = nextRun(this.bytes, this.end, null, partial);
      if (this.like === null) {
        return;
      }

      Object.assign(this, kindOf(this.like));
    }

    const read = readFrames(this.bytes, this.end, this.like, this.whole, partial);
    this.frames = read.frames;
    this.end = read.end;
  }
}

/** Whether the frame at `at` is a Xing, Info or VBRI header rather than sound. */
function isHeaderFrame(bytes: Uint8Array, at: number, h: Header): boolean {
  const tag = (offset: number) =>
    String.fromCharCode(...bytes.subarray(at + offset, at + offset + 4));
  const side = h.mpeg1 ? (h.channels === 1 ? 17 : 32) : h.channels === 1 ? 9 : 17;
  const xing = tag(4 + side);
  return xing === "Xing" || xing === "Info" || tag(36) === "VBRI";
}

/** Where an MP3 starts: past what comes before its first frame, unless that is a tag; 0 for bytes with no frame. */
export function mp3Start(bytes: Uint8Array): number {
  if (header(bytes, 0) || id3Length(bytes, 0)) {
    return 0;
  }

  const [at, first] = nextRun(bytes, 0, null);
  return first ? at : 0;
}

/** The first frame's gapless metadata, without scanning and retaining every frame of a long sound. */
export function mp3HeaderFrame(bytes: Uint8Array): [number, number] | null {
  const [at, first] = nextRun(bytes, 0, null);
  if (!first || !isHeaderFrame(bytes, at, first)) {
    return null;
  }

  return [at, Math.min(bytes.length, at + first.length)];
}
