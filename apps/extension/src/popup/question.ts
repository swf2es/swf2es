// The window that asks whether a site's movies may reach a server (background/sockets.ts). It stores the
// answer, which the worker reads once the window is closed.
import { find } from "../shared/dom.ts";
import { type Asked, writeAnswer } from "../shared/servers.ts";

const query = new URLSearchParams(location.search);
const asked: Asked = JSON.parse(query.get("asked") ?? "");
find("#page").textContent = asked.page;
find("#movies").textContent = asked.movies.join(" ");
find("#server").textContent = `${asked.host}:${query.get("port")}`;

const allow = find<HTMLButtonElement>("#allow");
const answer = async (isAllowed: boolean) => {
  await writeAnswer({ ...asked, isAllowed });
  window.close();
};
allow.addEventListener("click", () => answer(true));
find("#block").addEventListener("click", () => answer(false));
// Not at once: a click or a key meant for the movie may land here as the window opens.
setTimeout(() => {
  allow.disabled = false;
}, 700);
