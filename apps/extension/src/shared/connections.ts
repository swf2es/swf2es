// The part on connections, of the popup and of the settings page: whether the relay runs, and what
// the user was asked about.
import { find, showList } from "./dom.ts";
import { findRelay, relayCommand } from "./relay.ts";
import { type Answer, forgetAnswer, readAnswers } from "./servers.ts";

/** What stands below the part's heading, which has the relay's status (#relay) beside it. */
const PART = `
  <div id="start">
    <p>
      Some Flash apps talk to a server of their own, which a browser cannot reach. A small relay on
      this computer does it for them. Run this in a checkout of swf2es, and leave it running:
    </p>
    <code></code>
  </div>
  <ul id="servers" aria-labelledby="connections"></ul>
  <p>No app has asked for a server yet.</p>`;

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
  const item = (answer: Answer) => ({
    text: `${answer.isAllowed ? "Allowed" : "Blocked"}: ${answer.host ?? "any server"}, any port`,
    // All that the answer holds for (servers.ts).
    more: `On ${answer.page}, files from ${answer.movies.join(" ")}`,
    async remove() {
      await forgetAnswer(answer);
      await showServers();
    },
  });
  showList(find("#servers"), (await readAnswers()).map(item), "Forget");
}

export async function showConnections(): Promise<void> {
  find("#connections-part").innerHTML = PART;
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
  // While the page is in sight: it may be read as the relay starts.
  setInterval(() => document.hidden || showRelay(), 2000);
}
