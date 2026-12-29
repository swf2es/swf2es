// The popup of a tab whose movie wants to reach a server, in place of the usual one: whether it may
// (background/sockets.ts). It stores the answer, which the worker then hears of.
import { find } from "../shared/dom.ts";
import { type Asked, writeAnswer } from "../shared/servers.ts";

const query = new URLSearchParams(location.search);
const asked: Asked = JSON.parse(query.get("asked") ?? "");
find("#page").textContent = asked.page;
find("#movies").textContent = asked.movies.join(" ");
find("#server").textContent = `${asked.host}:${query.get("port")}`;

const allow = find<HTMLButtonElement>("#allow");
const any = find<HTMLInputElement>("[name=any]");
// One on a local network is only ever allowed by name.
find("label").hidden = !query.has("public");
// The bubble is as high as whole pixels go, and would have a scroll bar for the rest of one.
const { body } = document;
body.style.height = `${Math.ceil(body.getBoundingClientRect().height)}px`;

const answer = async (isAllowed: boolean) => {
  // A no is about this server alone.
  const host = isAllowed && any.checked ? null : asked.host;
  await writeAnswer({ ...asked, host, isAllowed });
  window.close();
};
allow.addEventListener("click", () => answer(true));
find("#block").addEventListener("click", () => answer(false));
// Not at once: a click or a key meant for the movie may land here as the bubble opens. Who goes on
// clicking has not seen it yet.
let soon = 0;
const wait = () => {
  clearTimeout(soon);
  soon = setTimeout(() => {
    allow.disabled = false;
    any.disabled = false;
  }, 700);
};
wait();
addEventListener("pointerdown", () => allow.disabled && wait(), { capture: true });
