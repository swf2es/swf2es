// The chrome.runtime ports that players' frames open to this worker, each for one thing and closed
// with it.
import { isPlayersFrame } from "./senders.ts";

type Port = chrome.runtime.Port;

/** Has `serve` answer each port that a player's frame opens by `name`. */
export function onPort(
  name: string,
  serve: (port: Port, sender: chrome.runtime.MessageSender) => void,
): void {
  chrome.runtime.onConnect.addListener((port) => {
    const { sender } = port;
    if (port.name !== name) {
      return;
    }

    if (!sender || !isPlayersFrame(sender)) {
      port.disconnect();
      return;
    }

    serve(port, sender);
  });
}

/**
 * Keeps this worker running until what it gives is called: Chrome stops one 30 s after its last
 * event or call, whether or not a slow server's answer is still to come.
 */
export function stayAwake(): () => void {
  const awake = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
  return () => clearInterval(awake);
}
