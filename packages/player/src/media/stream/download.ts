// The file a stream plays, as the host brings it: its bytes go to the feed
// of its kind as they come, and are kept until the stream plays another.
import type { FetchProgress, FetchResult } from "../../hosts.js";
import { loadWarning, noAnswer } from "../../load-warning.js";
import type { Feed } from "./feed.js";
import { FlvFeed } from "./flv-feed.js";
import { Mp4Feed } from "./mp4-feed.js";

/** What bytesTotal says before a file's length is known. */
const UNKNOWN_TOTAL = 0xffffffff;

/** "FLV", which such a file starts with. */
const FLV = [0x46, 0x4c, 0x56];

/**
 * What Flash makes of a file: "plays" once its header or its index has
 * come, "missing" for none it can play, "broken" and "unplayable" for an
 * MP4 that is not one to play, "waits" till one of them is known, and
 * "empty" for a file with less than a header, of which it says nothing.
 */
export type Verdict = "plays" | "missing" | "broken" | "unplayable" | "waits" | "empty";

export class Download {
  /** Null until its first bytes tell what kind it is. */
  feed: Feed | null = null;
  private head: Uint8Array | null = null;
  loaded = 0;
  total = UNKNOWN_TOTAL;
  /** The decoders its codecs need that are still loading. */
  preparing = 0;
  private status = 0;
  private local = false;
  private done = false;
  /** Whether no answer came at all. */
  private failed = false;
  private readonly aborting = new AbortController();

  /** `came` hears of each piece and of the end, once the feed has it. */
  constructor(
    readonly url: string,
    private readonly came: () => void,
  ) {}

  /** Ask for it by `fetch`: settled once all has come, or nothing more will. */
  start(
    fetch: (url: string, signal: AbortSignal, progress: FetchProgress) => Promise<FetchResult>,
  ): Promise<void> {
    let told = false;
    const progress: FetchProgress = {
      piecesOnly: true,
      open: ({ status, local }, total) => {
        told = true;
        this.status = status;
        this.local = !!local;
        this.total = total > 0 ? total : UNKNOWN_TOTAL;
      },
      // A copy, as the host may write over the chunk, and the packets are views of it.
      data: (chunk) => this.add(chunk.slice()),
    };
    return fetch(this.url, this.aborting.signal, progress).then(
      ({ bytes, status, local }) => {
        this.status = status;
        this.local = !!local;
        if (!told && bytes) {
          this.add(bytes);
        }

        this.failed = bytes === null;
        this.finish(this.failed);
      },
      () => {
        this.failed = true;
        this.finish(true);
      },
    );
  }

  /** Nothing more of it is wanted. */
  drop(): void {
    this.done = true;
    this.aborting.abort();
  }

  get verdict(): Verdict {
    const state = this.failed ? "foreign" : (this.feed?.state ?? "waits");
    switch (state) {
      case "waits":
        if (!this.done) {
          return "waits";
        }

        return this.loaded === 0 && !this.local ? "missing" : "empty";
      case "foreign":
        return "missing";
      default:
        return state;
    }
  }

  /** Whether the server's answer told an error, whatever came with it. */
  get isError(): boolean {
    return this.status >= 400;
  }

  /** What the host's log is told of one that does not play. */
  get warning(): string {
    let why = "it is no FLV or MP4 file";
    if (this.isError) {
      why = noAnswer(this.status);
    } else if (this.failed) {
      why = noAnswer(0);
    } else if (this.verdict === "broken") {
      why = "its index is missing or not whole";
    } else if (this.verdict === "unplayable") {
      why = "it has no H.264, AAC or MP3 that can be played";
    }

    return loadWarning(this.url || "a NetStream's file without a name", why);
  }

  private add(bytes: Uint8Array): void {
    if (this.done) {
      return;
    }

    this.loaded += bytes.length;
    if (this.loaded > this.total) {
      // A body that came decoded from another length than its head told.
      this.total = UNKNOWN_TOTAL;
    }

    this.pass(bytes);
    this.came();
  }

  /** `bytes` go to the feed, or are kept until there is one. */
  private pass(bytes: Uint8Array): void {
    let piece = bytes;
    if (this.head) {
      piece = new Uint8Array(this.head.length + bytes.length);
      piece.set(this.head);
      piece.set(bytes, this.head.length);
    }

    if (!this.feed && piece.length < FLV.length) {
      this.head = piece;
      return;
    }

    this.head = null;
    this.feed ??= FLV.every((byte, i) => byte === piece[i]) ? new FlvFeed() : new Mp4Feed();
    this.feed.add(piece);
  }

  private finish(broken: boolean): void {
    if (!this.done) {
      this.done = true;
      if (!broken) {
        this.total = this.loaded;
      }

      this.feed?.finish(broken);
      this.came();
    }
  }
}
