// The popup's part on connections: whether the relay runs, and what the user was asked about.
import { find } from "../shared/dom.ts";
import { findRelay, relayCommand } from "../shared/relay.ts";
import { forgetAnswer, readAnswers } from "../shared/servers.ts";

async function showRelay(): Promise<void> {
  const relay = await findRelay();
  const status = find("#relay");
  status.textContent = relay
    ? relay.isOurs
      ? `Relay running, ${relay.open} open`
      : "Relay running for another extension"
    : "Relay not running";
  status.classList.toggle("on", relay?.isOurs === true);
  find("#start").hidden = relay?.isOurs === true;
}

async function showServers(): Promise<void> {
  const answers = await readAnswers();
  find("#none").hidden = answers.length > 0;
  find("ul").replaceChildren(
    ...answers.map((answer) => {
      const item = document.createElement("li");
      const text = document.createElement("span");
      // All that the answer holds for (shared/servers.ts).
      const scope = document.createElement("small");
      scope.textContent = `On ${answer.page}, files from ${answer.movies.join(" ")}`;
      const server = answer.host ?? "any server";
      text.append(`${answer.isAllowed ? "Allowed" : "Blocked"}: ${server}, any port`, scope);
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

export async function showConnections(): Promise<void> {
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
