// Binary WebSocket bridges for flash.net.Socket and, through a relay that is itself the TLS
// client, flash.net.SecureSocket. The caller chooses the relays' URLs.
import type { SecureSocketHost, SocketHost } from "@swf2es/player";
import { isCertificateDer } from "./certificate-shape.js";

/** Map the AS3 host and port to a WebSocket endpoint that relays a byte stream. */
export function webSocketSocketHost(
  urlFor: (host: string, port: number) => string,
  open: (url: string) => WebSocket = (url) => new WebSocket(url),
): SocketHost {
  return {
    connect(host, port, events) {
      const socket = open(urlFor(host, port));
      socket.binaryType = "arraybuffer";
      socket.addEventListener("open", () => events.open());
      socket.addEventListener("message", ({ data }) => {
        if (data instanceof ArrayBuffer) {
          events.data(new Uint8Array(data), true);
        } else {
          events.error("Socket bridge sent a non-binary WebSocket message.");
          socket.close();
        }
      });
      socket.addEventListener("close", () => events.close());
      socket.addEventListener("error", () => events.error("Error #2031: Socket Error."));

      return {
        // Browser WebSocket accepts typed arrays; the Socket native supplies ArrayBuffer-backed bytes.
        send: (bytes) => socket.send(bytes as Uint8Array<ArrayBuffer>),
        close: () => socket.close(),
      };
    },
  };
}

/** Hosts a secure relay may be reached at over plain ws://: that leg never leaves the machine. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * `url` resolved as the WebSocket constructor resolves it, against the document's base URL
 * (a <base> element's included), where it may go: encrypted, or plain on the machine. Null
 * for a URL that may not, or that is no URL.
 */
function privateRelay(url: string): string | null {
  const base =
    typeof document !== "undefined"
      ? document.baseURI
      : typeof location !== "undefined"
        ? location.href
        : undefined;
  let parsed: URL;
  try {
    parsed = new URL(url, base);
  } catch {
    return null;
  }

  // WebSocket takes http(s) URLs too, as ws(s).
  switch (parsed.protocol) {
    case "wss:":
    case "https:":
      return parsed.href;
    case "ws:":
    case "http:":
      return LOOPBACK.has(parsed.hostname) ? parsed.href : null;
    default:
      return null;
  }
}

/**
 * flash.net.SecureSocket through a relay that connects to the host and port with TLS,
 * validates the server's certificate itself and then carries the plaintext in binary frames,
 * as webSocketSocketHost's relays carry a plain Socket's. TLS ends at the relay: the SWF sees
 * status "trusted" and no certificate, and its chain-building certificates are checked but
 * never reach the relay. `urlFor` gives null, or any falsy value, where no relay serves the
 * host and port; a plain ws:// relay off the loopback is refused, so that the plaintext never
 * crosses a network.
 */
export function webSocketSecureSocketHost(
  urlFor: (host: string, port: number) => string | null | undefined,
  open: (url: string) => WebSocket = (url) => new WebSocket(url),
): SecureSocketHost {
  return {
    isCertificate: isCertificateDer,
    connect(host, port, events, options) {
      // node's tlsSocket reports every failure so, whether TCP, the handshake or the
      // certificate failed. A relay's refusal cannot say which, so no certificate comes
      // either, as when node's handshake fails before a certificate is read.
      const message = `Error #2031: Socket Error. URL: ${host}`;
      const refuse = () => {
        queueMicrotask(() => {
          events.error(message);
          events.close();
        });
        return { send() {}, close() {} };
      };
      const mapped = urlFor(host, port);
      // Opened exactly as checked: a relative URL resolved again could land elsewhere.
      const url = mapped ? privateRelay(mapped) : null;
      if (url === null) {
        return refuse();
      }

      let socket: WebSocket;
      try {
        socket = open(url);
      } catch {
        // The constructor's SyntaxError or SecurityError: refused as any other relay.
        return refuse();
      }

      socket.binaryType = "arraybuffer";
      let opened = false;
      let stopped = false;
      const fail = (text: string) => {
        if (stopped) {
          return;
        }

        stopped = true;
        clearTimeout(timer);
        events.error(text);
        socket.close();
      };
      // setTimeout's signed range is smaller than AIR's uint timeout.
      const timer = setTimeout(
        () => fail(message),
        Math.max(1, Math.min(options.timeout, 0x7fffffff)),
      );
      socket.addEventListener("open", () => {
        if (stopped) {
          return;
        }

        // The relay carries a stream only from a server it validated: the certificate
        // was its to judge, and it vouched for it.
        opened = true;
        clearTimeout(timer);
        events.certificate("trusted", null);
        events.open();
      });
      socket.addEventListener("message", ({ data }) => {
        if (stopped || !opened) {
          return;
        }

        if (data instanceof ArrayBuffer) {
          events.data(new Uint8Array(data), true);
        } else {
          fail("Socket bridge sent a non-binary WebSocket message.");
        }
      });
      socket.addEventListener("error", () => fail(message));
      socket.addEventListener("close", () => {
        // A relay that closes before it opens refused, error event or not.
        if (!opened) {
          fail(message);
        }

        stopped = true;
        clearTimeout(timer);
        events.close();
      });

      return {
        send: (bytes) => socket.send(bytes as Uint8Array<ArrayBuffer>),
        close: () => {
          stopped = true;
          clearTimeout(timer);
          socket.close();
        },
      };
    },
  };
}
