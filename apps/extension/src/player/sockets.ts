// Carries a SWF's socket between the player, which has a MessagePort for each, and the background
// worker, which has the relay.
import { pieces } from "../shared/messages.ts";
import { SOCKET_PORT, type SocketAnswer, type SocketRequest } from "../shared/sockets.ts";
import { tellOfQuestion, tellOfRelay } from "./notice.ts";

/** What the player is told: how the socket fares, or what came. */
export type SocketTold = "open" | "error" | "close" | Uint8Array;

/** Carries one until either end closes it. It goes with this frame: Chrome tells the worker. */
export function carry(player: MessagePort, request: SocketRequest): void {
  const worker = chrome.runtime.connect({ name: SOCKET_PORT });
  const tell = (told: SocketTold) => player.postMessage(told);
  const server = `${request.host}:${request.port}`;
  let answered = () => {};
  worker.onMessage.addListener((answer: SocketAnswer) => {
    answered();
    switch (answer.kind) {
      case "asking":
        answered = tellOfQuestion(server);
        break;
      case "open":
        tell("open");
        break;
      case "data":
        tell(Uint8Array.fromBase64(answer.bytes));
        break;
      case "error":
        console.warn(`swf2es: a socket to ${server}: ${answer.error}`);
        if (answer.isRelays) {
          tellOfRelay(server, answer.error);
        }

        tell("error");
        break;
    }
  });
  worker.onDisconnect.addListener(() => {
    answered();
    tell("close");
    player.close();
  });
  worker.postMessage(request);

  const close = () => {
    answered();
    worker.disconnect();
    player.close();
  };
  // Bytes to send, or null as the SWF closes it: all that it sent before is on its way by then.
  player.onmessage = ({ data }: MessageEvent<Uint8Array | null>) => {
    if (!data) {
      close();
      return;
    }

    for (const piece of pieces(data)) {
      worker.postMessage(piece);
    }
  };
}
