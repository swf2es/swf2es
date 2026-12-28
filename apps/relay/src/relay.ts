// A relay for SWFs' TCP sockets: one WebSocket a connection, at ws://localhost:8390/<host>/<port>,
// its binary messages the bytes both ways. Any web page and any browser extension may open a
// WebSocket to localhost, so it listens on this machine alone and answers the extensions it is told
// of alone: swf2es's asks its user about each server first.
import { lookup as resolve } from "node:dns/promises";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { addressClass } from "@swf2es/player-hosts/addresses";
import { createWebSocketStream, WebSocketServer } from "ws";

/** Where the extension looks for it. */
export const PORT = 8390;

/** Connections at a time: far more than a SWF's, few enough that a runaway one ends. */
const MOST = 256;

/** How long a server may take none of what a SWF sent it before it closed, in ms. */
const LINGER = 30_000;

export interface RelayOptions {
  /** 0 for one the system picks. */
  port: number;
  /** The only servers to reach, each a name or "*.example.com"; none for any public one. */
  allow?: string[];
  /** The ids of the extensions to answer. */
  extensions: readonly string[];
  /** The address of a host. */
  lookup?: (host: string) => Promise<string>;
  log?: (line: string) => void;
}

/** Why a connection is not made, with the HTTP status that says so. */
class Refusal extends Error {
  readonly status: number;

  constructor(status: number, why: string) {
    super(why);
    this.status = status;
  }
}

const covers = (pattern: string, host: string) =>
  pattern.startsWith("*.") && (host === pattern.slice(2) || host.endsWith(pattern.slice(1)));

export function startRelay({
  port,
  allow = [],
  extensions,
  lookup = async (host) => (await resolve(host, { order: "ipv4first" })).address,
  log = console.log,
}: RelayOptions): { server: Server; stop(): void } {
  const names = allow.map((name) => name.toLowerCase());
  const origins = extensions.map((id) => `chrome-extension://${id}`);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  /** Made or being made, for all. */
  let connections = 0;
  /** Open now, by extension. */
  const open = Object.fromEntries(extensions.map((id) => [id, 0]));

  /** Where a request asks to go, and for whom; throws a Refusal if it may not. */
  async function target(
    url: URL,
    origin: string | undefined,
  ): Promise<{ extension: string; host: string; port: number; address: string }> {
    const extension = extensions[origins.indexOf(origin ?? "")];
    if (!extension) {
      throw new Refusal(403, `not from the swf2es extension but ${origin ?? "no origin"}`);
    }

    const [, name = "", to = ""] = url.pathname.split("/").map(decodeURIComponent);
    const host = name.toLowerCase();
    const number = /^\d{1,5}$/.test(to) ? Number(to) : 0;
    if (!host || number < 1 || number > 65535) {
      throw new Refusal(400, "not /<host>/<port>");
    }

    const named = names.includes(host);
    if (!named && names.length > 0 && !names.some((pattern) => covers(pattern, host))) {
      throw new Refusal(403, "not an allowed server");
    }

    // The address judged is the one connected to: a name may give another the next time.
    const address = await lookup(host);
    if (!named && addressClass(address) !== "public") {
      throw new Refusal(403, `${address} is a local address`);
    }

    return { extension, host, port: number, address };
  }

  const server = createServer((_request, response) => {
    // How the extension knows it from another program on the port, what it may ask of it, and what
    // its popup tells. No page may read this, as no header here says so.
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ relay: "swf2es", extensions, allow: names, open }));
  });

  server.on("upgrade", async (request, client: Duplex, head) => {
    client.on("error", () => {});
    const url = URL.parse(request.url ?? "", "http://relay");
    const refuse = (status: number, why: string) => {
      log(`refused ${url?.pathname}: ${why}`);
      client.end(`HTTP/1.1 ${status} Refused\r\nConnection: close\r\n\r\n`);
    };

    let to: Awaited<ReturnType<typeof target>>;
    try {
      if (!url) {
        throw new Refusal(400, "not an address");
      }

      to = await target(url, request.headers.origin);
      if (connections >= MOST) {
        throw new Refusal(503, "too many connections");
      }
    } catch (error) {
      if (error instanceof Refusal) {
        refuse(error.status, error.message);
      } else {
        // The name was not found, or is no name.
        refuse(502, error instanceof Error ? error.message : String(error));
      }

      return;
    }

    if (client.destroyed) {
      return;
    }

    connections++;
    const tcp = connect({ host: to.address, port: to.port, noDelay: true });
    const failed = (error: Error) => refuse(502, error.message);
    const gone = () => tcp.destroy();
    tcp.once("close", () => connections--);
    tcp.once("error", failed);
    client.once("close", gone);
    tcp.once("connect", () => {
      tcp.off("error", failed);
      tcp.on("error", () => {});
      sockets.handleUpgrade(request, client, head, (socket) => {
        client.off("close", gone);
        open[to.extension]++;
        tcp.once("close", () => open[to.extension]--);
        log(`open    ${to.host}:${to.port}`);
        const stream = createWebSocketStream(socket);
        stream.on("error", gone);
        // The SWF has closed: the server still gets what it sent, and nothing goes back.
        stream.on("end", () => {
          tcp.unpipe(stream);
          tcp.setTimeout(LINGER, gone);
          tcp.destroySoon();
        });
        // A connection that broke off does not end the stream as one that the server closed does.
        tcp.on("close", () => stream.end());
        stream.pipe(tcp).pipe(stream);
      });
    });
  });

  server.listen(port, "127.0.0.1");
  return {
    server,
    stop() {
      for (const socket of sockets.clients) {
        socket.terminate();
      }

      server.close();
      server.closeAllConnections();
    },
  };
}
