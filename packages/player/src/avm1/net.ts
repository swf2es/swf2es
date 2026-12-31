// What AVM1's network classes ask of the host: XML's, LoadVars' and
// loadVariables' requests, through the host's fetch as AS3's URLLoader's
// go, loadMovie's as AS3's Loader's go, and XMLSocket's connections,
// through the host's sockets as AS3's XMLSocket's go. What comes back is
// held for the next frame, where the movie delivers it between frames, as
// Flash's network callbacks come.
import { avm1 } from "@swf2es/runtime";
import type {
  FetchHost,
  FetchProgress,
  FetchPurpose,
  FetchRequest,
  FetchResult,
  SocketEvents,
  SocketHost,
  SocketTransport,
} from "../hosts.js";
import { type Pieces, piecesOf } from "../pieces.js";
import { fetchWhile } from "../signals.js";
import { resolve } from "../urls.js";

export type Fetch = FetchHost;

/** A request as a script asks it: its URL as given, resolved here against the SWF's. */
export interface NetRequest {
  url: string;
  method: "GET" | "POST";
  headers: [name: string, value: string][];
  body: Uint8Array | null;
}

const FAILED: FetchResult = { bytes: null, status: 0, headers: [] };

const encoder = new TextEncoder();

/**
 * Text from the network as a SWF of `version` holds it: up to SWF 5 a
 * string is bytes, a character each (the runtime's), here its UTF-8's.
 */
export function textFor(text: string, version: number): string {
  if (version > 5 || !/[^ -~\t\n\r]/.test(text)) {
    return text;
  }

  return byteText(encoder.encode(text));
}

/** Each byte a character, as a string up to SWF 5 is. */
function byteText(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x2000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x2000)));
  }

  return parts.join("");
}

/** Valid UTF-8 alone, its byte order mark a character. */
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** UTF-16's decoders, little endian and big, made at first use. */
const wide: (TextDecoder | undefined)[] = [];

/** `bytes`' UTF-16 up to its first zero, a last byte without its pair followed by one. */
function decodeWide(bytes: Uint8Array, big: boolean): string {
  let units = bytes;
  if (bytes.length % 2 !== 0) {
    units = new Uint8Array(bytes.length + 1);
    units.set(bytes);
  }

  const at = big ? 1 : 0;
  let decoder = wide[at];
  if (decoder === undefined) {
    decoder = new TextDecoder(big ? "utf-16be" : "utf-16le", { ignoreBOM: true });
    wide[at] = decoder;
  }

  const text = decoder.decode(units);
  const end = text.indexOf("\0");
  return end < 0 ? text : text.slice(0, end);
}

/** `bytes` up to the first zero, which ends a text Flash loaded. */
export function untilZero(bytes: Uint8Array): Uint8Array {
  const end = bytes.indexOf(0);
  return end < 0 ? bytes : bytes.subarray(0, end);
}

/** `bytes` as Flash reads a file of text from SWF 6: by its byte order mark, UTF-8 without one. */
function decodeText(bytes: Uint8Array): string {
  const [a, b, c] = bytes;
  if (a === 0xff && b === 0xfe) {
    return decodeWide(bytes.subarray(2), false);
  }

  if (a === 0xfe && b === 0xff) {
    return decodeWide(bytes.subarray(2), true);
  }

  const marked = a === 0xef && b === 0xbb && c === 0xbf;
  const text = untilZero(marked ? bytes.subarray(3) : bytes);
  try {
    return strict.decode(text);
  } catch {
    return avm1.decodeLenient(text);
  }
}

/**
 * The text a movie of `version` loaded, as adl and Flash Player 32's
 * projector give it for XML, LoadVars, loadVariables and StyleSheet alike:
 * UTF-16 or UTF-8 as its byte order mark says, whatever an XML declaration
 * says, that mark alone left out; UTF-8 without one, read as a SWF's
 * strings are where it is not valid; and nothing from the first zero on,
 * so a UTF-32 file or a UTF-16 one without a mark is cut short. A main
 * movie up to SWF 5 has the file's bytes, a mark's among them, which one
 * that AS3 loaded (`hosted`) has as UTF-8's.
 */
export function loadedText(bytes: Uint8Array, version: number, hosted: boolean): string {
  return version > 5 || hosted ? textFor(decodeText(bytes), version) : byteText(untilZero(bytes));
}

/** A string as the bytes it sends: up to SWF 5 its own bytes (UTF-8 past 0xFF), later its UTF-8. */
export function bytesFor(text: string, version: number): Uint8Array {
  if (version > 5) {
    return encoder.encode(text);
  }

  const bytes: number[] = [];
  for (const c of text) {
    const code = c.codePointAt(0) as number;
    if (code <= 0xff) {
      bytes.push(code);
    } else {
      bytes.push(...encoder.encode(c));
    }
  }

  return Uint8Array.from(bytes);
}

export class Avm1Net {
  /** Host callbacks held for the next frame, in the order they came, each with its place among what was asked. */
  private ready: { event: () => void; asked: number }[] = [];
  /** How many requests, and events of no request, there have been. */
  private count = 0;
  private readonly pending = new Set<Promise<void>>();
  private readonly stopped = new AbortController();
  /** The connections open, for destroy to close. */
  private readonly connections = new Set<SocketTransport>();
  private destroyed = false;
  /**
   * Whether what is held is delivered in the order it was asked for, and a
   * response told in the same pieces however it came (RepeatOptions).
   */
  ordered = false;

  constructor(
    private readonly fetchHost: Fetch | null,
    private readonly socketHost: SocketHost | null,
    /** Where relative URLs resolve: the page's base where it gives one, else the SWF's URL. */
    readonly base: string,
    /** Whether a send without a window goes, as allowNetworking "internal" or "none" has it not. */
    private readonly sends = true,
    /** Whether the movie reaches nothing, as allowNetworking "none" has it. */
    readonly offline = false,
    /** Takes the URLs System.security.loadPolicyFile names; null for a host that asks for none. */
    private readonly loadPolicyFile: ((url: string) => void) | null = null,
  ) {}

  /** `url` as the request goes out: against the base, as a load's URL resolves in AS3. */
  resolve(url: string): string {
    return resolve(this.base, url);
  }

  /** The host given the policy file at `url`, which System.security.loadPolicyFile names. */
  policyFile(url: string): void {
    if (!this.offline) {
      this.loadPolicyFile?.(this.resolve(url));
    }
  }

  /**
   * `request` sent by the host's fetch, as "data", which the host judges
   * as it judges a URLLoader's; `deliver` gets the result in a frame
   * after, a failure as no bytes, status 0, where nothing answered.
   * `pieces` hears of the response as it comes (request), where the host
   * tells it.
   */
  fetch(request: NetRequest, deliver: (result: FetchResult) => void, pieces?: Pieces): void {
    this.after(this.request(request, "data", undefined, pieces), deliver);
  }

  /**
   * `request` sent by the host's fetch, as `purpose`: its result, a
   * failure as no bytes, status 0, where nothing answered. A movie's load
   * is "content", as AS3's Loader's is. `pieces` hears of the response as
   * it comes, in pieces as AS3's loads do (piecesOf), each in a frame after,
   * where the host tells it, before the result.
   */
  request(
    request: NetRequest,
    purpose: FetchPurpose,
    signal?: AbortSignal,
    pieces?: Pieces,
  ): Promise<FetchResult> {
    const fetch = this.offline ? null : this.fetchHost;
    if (this.destroyed) {
      return Promise.resolve(FAILED);
    }

    const asked = this.count++;
    const told =
      pieces &&
      piecesOf({
        open: (head, total) => this.defer(() => pieces.open(head, total), asked),
        data: (chunk, loaded, total, last) =>
          this.defer(() => pieces.data(chunk, loaded, total, last), asked),
      });
    let whole = false;
    const progress: FetchProgress | undefined =
      told && this.ordered
        ? {
            open: (head, total) => {
              whole = true;
              told.progress.open(head, total);
            },
            // Told once it is all in, in reads of one size, wherever the network cut it.
            data: () => {},
          }
        : told?.progress;
    const outgoing: FetchRequest = { ...request, url: this.resolve(request.url), purpose };
    return (
      fetch
        ? fetchWhile(
            (r: FetchRequest, s: AbortSignal) => fetch(r, s, progress),
            outgoing,
            this.stopped.signal,
            signal,
          )
        : Promise.reject()
    ).then(
      (result) => {
        if (whole && result.bytes !== null) {
          told?.progress.data(result.bytes);
        }

        told?.end(result.bytes !== null);
        return result;
      },
      () => {
        told?.end(false);
        return FAILED;
      },
    );
  }

  /**
   * What `url` gives to a stream, an error's body too: `progress` hears of
   * it as it comes, as the stream tells of it on a tick of its own.
   */
  stream(url: string, signal: AbortSignal, progress: FetchProgress): Promise<FetchResult> {
    const fetch = this.offline || this.destroyed ? null : this.fetchHost;
    if (!fetch) {
      return Promise.reject(new Error("the host fetches nothing"));
    }

    return fetchWhile(
      (r: FetchRequest, s: AbortSignal) => fetch(r, s, progress),
      { url, method: "GET", headers: [], body: null, purpose: "content", errorBody: true },
      this.stopped.signal,
      signal,
    );
  }

  /**
   * `task`'s value delivered to `deliver` in a frame after it settles;
   * nothing for one that fails.
   */
  after<T>(task: Promise<T>, deliver: (value: T) => void): void {
    const asked = this.count++;
    this.track(
      task.then(
        (value) => this.defer(() => deliver(value), asked),
        () => {},
      ),
    );
  }

  /**
   * `request` sent and its answer dropped, as a send without a window is,
   * unless the embedding refuses it.
   */
  send(request: NetRequest): void {
    if (!this.sends || this.destroyed) {
      return;
    }

    const fetch = this.fetchHost;
    if (fetch) {
      // Not the player's own signal: a host that listens to it would keep a listener a send.
      fetchWhile(
        fetch,
        { ...request, url: this.resolve(request.url), purpose: "send" },
        this.stopped.signal,
      ).catch(() => {});
    }
  }

  /**
   * A connection to `host` and `port` through the host's sockets, its
   * events held for the next frame; null where there are none, or the host
   * refused at once, which `refused` is then called for in a frame after.
   * One that has not opened `timeout` ms on (none for 0) is closed, and
   * fails as a refused one does, as XMLSocket.timeout has it.
   */
  connect(
    host: string,
    port: number,
    events: SocketEvents,
    refused: () => void,
    timeout = 0,
  ): SocketTransport | null {
    const sockets = this.socketHost;
    if (sockets === null || this.destroyed) {
      this.defer(refused);
      return null;
    }

    let transport: SocketTransport | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let opened = false;
    let ended = false;
    const stopTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    // Closed or failed, by either end or the timeout: forgotten, and the timeout has nothing to do.
    const end = () => {
      ended = true;
      stopTimer();
      if (transport !== null) {
        this.connections.delete(transport);
      }
    };
    try {
      transport = sockets.connect(host, port, {
        open: (endpoints) => {
          opened = true;
          stopTimer();
          this.defer(() => events.open(endpoints));
        },
        data: (bytes, owned) => {
          const copy = owned ? bytes : bytes.slice();
          this.defer(() => events.data(copy, true));
        },
        close: () => {
          end();
          this.defer(() => events.close());
        },
        error: (message) => {
          end();
          this.defer(() => events.error(message));
        },
      });
    } catch {
      this.defer(refused);
      return null;
    }

    if (ended) {
      return transport;
    }

    this.connections.add(transport);
    if (!opened && timeout > 0) {
      const opening = transport;
      timer = setTimeout(() => {
        timer = null;
        // Closed by the script, or the player gone, meanwhile: nothing to time out.
        if (opened || ended || !this.connections.has(opening)) {
          return;
        }

        end();
        opening.close();
        this.defer(() => events.error("timeout"));
      }, timeout);
    }

    return transport;
  }

  /** A connection the script closed: destroy need not close it. */
  closed(transport: SocketTransport): void {
    this.connections.delete(transport);
    transport.close();
  }

  /** The callbacks the host has made since the last call, to deliver now. */
  take(): readonly { readonly event: () => void }[] {
    const { ready } = this;
    this.ready = [];
    if (this.ordered) {
      ready.sort((a, b) => a.asked - b.asked);
    }

    return ready;
  }

  /** Resolves once every request so far has come back, and is held for the next frame. */
  settled(): Promise<void> {
    return Promise.all([...this.pending]).then(() => {});
  }

  /**
   * The player gone, or its SWF stopped for good: the fetches under way are
   * aborted, the connections closed, and nothing more is held.
   */
  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.ready = [];
    this.stopped.abort();
    for (const transport of [...this.connections]) {
      this.connections.delete(transport);
      transport.close();
    }
  }

  /** `event` held for the next frame: that of what was `asked` for as the count was so, else of its own. */
  defer(event: () => void, asked = this.count++): void {
    if (!this.destroyed) {
      this.ready.push({ event, asked });
    }
  }

  /** settled() waits for `task`. */
  track(task: Promise<void>): void {
    this.pending.add(task);
    void task.then(() => this.pending.delete(task));
  }
}
