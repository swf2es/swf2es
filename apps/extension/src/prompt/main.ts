import { find } from "../shared/dom";
import type { PromptAnswer } from "../shared/sockets";

const asked = new URLSearchParams(location.search);
for (const name of ["page", "movies", "server"]) {
  find(`#${name}`).textContent = asked.get(name);
}

async function answer(allowed: boolean): Promise<void> {
  const message: PromptAnswer = { prompt: asked.get("id") ?? "", allowed };
  await chrome.runtime.sendMessage(message).catch(() => {});
  window.close();
}

const allow = find<HTMLButtonElement>("#allow");
allow.addEventListener("click", () => void answer(true));
find("#block").addEventListener("click", () => void answer(false));
// Not at once: a click or key meant for the game may land here as the window opens.
setTimeout(() => {
  allow.disabled = false;
}, 700);
