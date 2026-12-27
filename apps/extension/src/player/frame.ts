// Stands between a page and the sandboxed player (player.ts), which it frames:
//  - as it has the extension's own origin, the content script can give its port to this page and to
//    no other that may come to stand in the frame;
//  - by its Content-Security-Policy (frame-src), it keeps the player from taking its frame to an
//    address of the network, and what it knows with it;
//  - it opens what the SWF opens in a new window, which the player's sandbox may not do itself.
// It has the extension's rights, so it does no more than this with what either side tells it.
import type { OpenedPage } from "@swf2es/player";

// The manifest gives the player's own page the same sandbox, but no other that it may go to. No
// list names its origin, so what it is allowed, any origin is, as far as this frame is itself.
const player = document.createElement("iframe");
player.sandbox.value = "allow-scripts allow-pointer-lock";
player.allow = "autoplay *; fullscreen *; gamepad *";

/** Opens a page at a press or a key alone, and only one of the web's. */
function open({ url, form }: OpenedPage): void {
  if (navigator.userActivation.isActive && /^https?:$/.test(URL.parse(url)?.protocol ?? "")) {
    // Not from here: as the extension has the right to every site, Chrome would send even the
    // cookies that a site keeps from others (SameSite).
    window.open(
      `open.html#${encodeURIComponent(JSON.stringify({ url, form }))}`,
      "_blank",
      "noopener",
    );
  }
}

addEventListener("message", ({ data, source, ports: [port] }: MessageEvent) => {
  if (source === parent && port && !player.isConnected) {
    // Its address changes with each session (use_dynamic_url), and this page may not ask for it
    // in a page that is sandboxed itself.
    player.src = data.player;
    player.addEventListener(
      "load",
      () => player.contentWindow?.postMessage("swf2es", "*", [port]),
      { once: true },
    );
    document.body.append(player);
  } else if (source === player.contentWindow) {
    open(data);
  }
});

// A script of the page that focuses its movie, to give it the keys, gets as far as this window.
// Not at once, nor where the player is the last that had the focus: Chrome would not pass it on.
addEventListener("focus", () =>
  setTimeout(() => {
    player.blur();
    player.focus();
  }),
);
