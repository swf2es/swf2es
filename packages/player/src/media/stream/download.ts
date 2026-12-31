// The file a stream plays, as the host brings it: its bytes go to the feed
// as they come, and are kept until the stream plays another.
import type { FetchProgress, FetchResult } from "../../hosts.js";
import { loadWarning, noAnswer } from "../../load-warning.js";
import { Feed } from "./feed.js";

/** What bytesTotal says before a file's length is known. */
const UNKNOWN_TOTAL = 0xffffffff;

export class Download {
  readonly feed = new Feed();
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

  /** `came` hears of each piece, once the feed has it. */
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

  /**
   * What Flash makes of it: "plays" once the file's header has come,
   * "missing" for no file it can play, "waits" till one of them is known,
   * and "empty" for one with less than a header, of which it says nothing.
   */
  get verdict(): "plays" | "missing" | "waits" | "empty" {
    const { feed, loaded } = this;
    if (feed.refused || this.failed) {
      return "missing";
    }

    if (feed.started) {
      return "plays";
    }

    if (!this.done) {
      return "waits";
    }

    return loaded === 0 && !this.local ? "missing" : "empty";
  }

  /** Whether the server's answer told an error, whatever came with it. */
  get isError(): boolean {
    return this.status >= 400;
  }

  /** What the host's log is told of one that does not play. */
  get warning(): string {
    let why = "it is no FLV file";
    if (this.isError) {
      why = noAnswer(this.status);
    } else if (this.failed) {
      why = noAnswer(0);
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

    this.feed.add(bytes);
    this.came();
  }

  private finish(broken: boolean): void {
    if (!this.done) {
      this.done = true;
      if (!broken) {
        this.total = this.loaded;
      }

      this.feed.finish(broken);
    }
  }
}
