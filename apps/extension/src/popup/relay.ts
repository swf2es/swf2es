import { find } from "../shared/dom";
import {
  ownRelayRuns,
  parseRules,
  readGrants,
  readRelay,
  relayFor,
  relayProblem,
  removeGrant,
  writeRelay,
} from "../shared/relay";
import { gameServer } from "../shared/target";

const form = find<HTMLFormElement>("form");
const output = find("output");
const field = (name: string) =>
  form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;

function say(text: string, bad = false): void {
  output.textContent = text;
  output.classList.toggle("bad", bad);
}

/** The form's settings; throws what is wrong with them. */
function given() {
  const url = field("relay").value.trim();
  const problem = url === "" ? null : relayProblem(url, true);
  if (problem) {
    throw new Error(problem);
  }

  return { url, rules: parseRules(field("rules").value) };
}

async function save(event: Event): Promise<void> {
  event.preventDefault();
  try {
    await writeRelay(given());
    say("Saved. Reload the game's page.");
  } catch (error) {
    say((error as Error).message, true);
  }
}

async function test(): Promise<void> {
  try {
    const { host, port } = gameServer(field("server").value);
    const relay = relayFor(given(), host, port);
    say("Trying…");
    if (relay.own && !(await ownRelayRuns())) {
      throw new Error("No relay is running. Start one with: pnpm --filter @swf2es/relay start");
    }

    const socket = new WebSocket(relay.url);
    const end = (text: string, bad: boolean) => {
      clearTimeout(late);
      socket.onopen = socket.onclose = null;
      socket.close();
      say(text, bad);
    };
    const late = setTimeout(() => end("The relay did not answer in 10 seconds.", true), 10_000);
    socket.onopen = () => end(`The relay took the connection to ${host}:${port}.`, false);
    socket.onclose = () => end("The relay could not be reached, or refused this server.", true);
  } catch (error) {
    say((error as Error).message, true);
  }
}

async function showGrants(): Promise<void> {
  const grants = await readGrants();
  find("section").hidden = grants.length === 0;
  find("ul").replaceChildren(
    ...grants.map((grant) => {
      const item = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = `${grant.allowed ? "Allowed" : "Blocked"}: ${new URL(grant.page).host} → ${grant.host}`;
      const forget = document.createElement("button");
      forget.type = "button";
      forget.textContent = "Forget";
      forget.addEventListener("click", async () => {
        await removeGrant(grant);
        await showGrants();
      });
      item.append(text, forget);
      return item;
    }),
  );
}

/** Tells whether the user's own relay runs, as long as the popup is open. */
async function showOwn(): Promise<void> {
  const runs = await ownRelayRuns();
  const status = find("#own");
  status.textContent = runs ? "Your relay is running" : "Your relay is not running";
  status.classList.toggle("on", runs);
  setTimeout(() => void showOwn(), 2000);
}

export async function showRelay(): Promise<void> {
  const { url, rules } = await readRelay();
  field("relay").value = url;
  field("rules").value = rules.map((rule) => `${rule.host} ${rule.url}`).join("\n");
  form.addEventListener("submit", (event) => void save(event));
  find("#test").addEventListener("click", () => void test());
  void showOwn();
  await showGrants();
}
