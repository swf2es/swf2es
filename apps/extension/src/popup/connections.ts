// The popup's part on online games: whether the relay runs, and the servers the user was asked about.
import { find } from "../shared/dom.ts";
import { findRelay, relayCommand } from "../shared/relay.ts";
import { forgetAnswer, readAnswers } from "../shared/servers.ts";

async function showRelay(): Promise<void> {
  const relay = await findRelay();
  const status = find("#relay");
  status.textContent = relay
    ? relay.isOurs
      ? "Relay running"
      : "Relay running for another extension"
    : "Relay not running";
  status.classList.toggle("on", relay?.isOurs === true);
  find("#start").hidden = relay?.isOurs === true;
}

async function showServers(): Promise<void> {
  const answers = await readAnswers();
  find("ul").replaceChildren(
    ...answers.map((answer) => {
      const item = document.createElement("li");
      const text = document.createElement("span");
      const host = URL.parse(answer.page)?.host ?? answer.page;
      text.textContent = `${answer.isAllowed ? "Allowed" : "Blocked"}: ${host} to ${answer.host}`;
      const forget = document.createElement("button");
      forget.type = "button";
      forget.className = "quiet";
      forget.textContent = "Forget";
      forget.addEventListener("click", async () => {
        await forgetAnswer(answer);
        await showServers();
      });
      item.append(text, forget);
      return item;
    }),
  );
}

export async function showGames(): Promise<void> {
  find("code").append(
    ...relayCommand()
      .split(" ")
      .flatMap((word) => {
        const part = document.createElement("span");
        part.textContent = word;
        return [part, " "];
      }),
  );
  await Promise.all([showRelay(), showServers()]);
  // While the popup is open: it may be read as the relay starts.
  setInterval(showRelay, 2000);
}
