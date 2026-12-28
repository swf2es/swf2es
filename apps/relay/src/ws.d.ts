// What relay.ts uses of ws, which has no types of its own; @types/ws would be a dependency for
// this alone. The desktop app declares the client it uses in the same way.
declare module "ws" {
  import type { IncomingMessage } from "node:http";
  import type { Duplex } from "node:stream";

  interface AcceptedSocket {
    close(code?: number, reason?: string): void;
    terminate(): void;
  }

  export class WebSocketServer {
    constructor(options: { noServer: true; maxPayload: number; perMessageDeflate?: boolean });
    readonly clients: Set<AcceptedSocket>;
    handleUpgrade(
      request: IncomingMessage,
      socket: Duplex,
      head: Buffer,
      done: (socket: AcceptedSocket) => void,
    ): void;
  }

  /** The socket's binary messages as a stream of bytes. */
  export function createWebSocketStream(socket: AcceptedSocket): Duplex;
}
