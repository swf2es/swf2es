// The full screen a SWF's Stage.displayState asks of an element: the
// embedder's window, or the browser's Fullscreen API.
import type { FullScreenHost } from "@swf2es/player";
import { configuration } from "./config.js";
import { attribute, requestFullscreen } from "./dom.js";
import type { Session } from "./session.js";

/**
 * Full screen for a load's Stage.displayState. The embedder's window
 * where it gave one (`configure`'s fullScreen), which any SWF may ask
 * for at any time. Else the Fullscreen API on the element, as Flash
 * Player's plug-in had it: only with `allowfullscreen="true"`, and
 * `allowfullscreeninteractive="true"` for the interactive kind, which an
 * AIR application needs neither of; and only while the user's click or
 * key is handled, which a browser asks too. Either way the player hears
 * of what it did not ask for, as the user's Esc.
 */
export function fullScreenHost(element: HTMLElement, session: Session): FullScreenHost {
  const told = (fullScreen: boolean) => {
    if (session.current()) {
      session.scripting?.fullScreen.hostChanged(fullScreen);
    }
  };
  const { signal } = session.abort;
  // A load that goes while its SWF holds the screen gives it back.
  const leave = (exit: () => void) =>
    signal.addEventListener(
      "abort",
      () => {
        if (session.scripting?.fullScreen.active) {
          exit();
        }
      },
      { once: true },
    );
  const own = configuration().fullScreen;
  if (own) {
    signal.addEventListener("abort", own.onChange(told), { once: true });
    leave(() => own.set(false));
    return {
      allowed: () => true,
      request: () => {
        own.set(true);
        return true;
      },
      exit: () => own.set(false),
    };
  }

  // The browser enters and leaves asynchronously, and its word of a change can come after
  // the SWF has changed its mind, or after a later request: what the element last asked
  // for, `wanted`, holds while any request of its own is still under way, and the browser's
  // changes meanwhile are the element's doing, not the user's, of which the stage, changed
  // at once, is not told. Once none is under way, the page is brought to what was wanted.
  let wanted: boolean | null = null;
  let pending = 0;
  let tries = 0;
  const inside = () => document.fullscreenElement === element;
  const settle = () => {
    if (pending > 0 || wanted === null) {
      return;
    }

    if (inside() === wanted) {
      wanted = null;
      tries = 0;
    } else if (!wanted && tries < 60) {
      // In after all, or the browser would not let go while it was still entering: out
      // again, a frame later.
      tries++;
      requestAnimationFrame(() => {
        if (pending === 0 && wanted === false && inside()) {
          track(document.exitFullscreen());
        }
      });
    }
  };
  const track = (step: Promise<void>, refused?: () => void) => {
    pending++;
    step
      .catch(() => refused?.())
      .finally(() => {
        pending--;
        settle();
      });
  };
  const exit = () => {
    wanted = false;
    if (inside()) {
      track(document.exitFullscreen());
    }
  };
  document.addEventListener(
    "fullscreenchange",
    () => {
      if (wanted === null && pending === 0) {
        told(inside());
      } else {
        settle();
      }
    },
    { signal },
  );
  leave(exit);
  return {
    allowed: (interactive) =>
      (session.air !== null && !session.air.auto) ||
      attribute(element, interactive ? "allowfullscreeninteractive" : "allowfullscreen")
        ?.trim()
        .toLowerCase() === "true",
    request: () => {
      if (!document.fullscreenEnabled || !navigator.userActivation?.isActive) {
        return false;
      }

      // What the browser turns down after all leaves the stage as it was, unless it has
      // left since.
      wanted = true;
      tries = 0;
      const asked = requestFullscreen(element);
      if (asked) {
        track(asked, () => {
          if (wanted === true) {
            wanted = null;
            told(false);
          }
        });
      }

      return true;
    },
    exit,
  };
}
