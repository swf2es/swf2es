// What the user is told over a movie that waits for them: that a socket of its has a question, or no
// relay. It stands in the frame around the player (frame.ts), where the SWF does not reach. Its button
// opens the extension's bubble and decides nothing, as a page may have it clicked.
import { find } from "../shared/dom.ts";

/** How long one stays that asks for nothing, in ms. */
const WHILE = 15_000;

let shown = 0;
let hasFailed = false;
const hide = () => {
  find("#notice").hidden = true;
};

/** Shows `text` with a button that says `word`, and gives what hides it again. */
function show(text: string, word: string): () => void {
  const mine = ++shown;
  find("#notice span").textContent = text;
  find("#open").textContent = word;
  find("#notice").hidden = false;
  return () => mine === shown && hide();
}

/** Tells of a question about a server, until what this gives is called. */
export const tellOfQuestion = (server: string) =>
  show(`This app wants to connect to ${server}.`, "Answer");

/** Tells why a server is out of reach: once, as an app may go on trying. */
export function tellOfRelay(server: string, why: string): void {
  if (!hasFailed) {
    hasFailed = true;
    setTimeout(show(`This app cannot connect to ${server}: ${why}.`, "Show how"), WHILE);
  }
}

find("#open").addEventListener("click", () => {
  // One is open already, or the window has none.
  chrome.action.openPopup().catch(() => {});
});
find("#close").addEventListener("click", hide);
