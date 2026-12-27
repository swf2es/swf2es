import { bareHost } from "../background/addresses";

/** "game.example:5588" as its host and port; throws for anything else. */
export function gameServer(text: string): { host: string; port: number } {
  const match = /^([^\s/\\?#@%]+):(\d{1,5})$/.exec(text.trim());
  const url = match && URL.parse(`http://${match[1]}/`);
  if (!url || url.port) {
    throw new Error("Write the game server as name:port");
  }

  return { host: bareHost(url), port: Number(match[2]) };
}
