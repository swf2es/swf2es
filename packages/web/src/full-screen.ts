// The full screen a SWF's Stage.displayState asks of an element: the
// embedder's window, or the browser's Fullscreen API.
import type { FullScreenHost, StageLayout } from "@swf2es/player";
import { configuration, type WindowFullScreen } from "./config.js";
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
  const own = configuration().fullScreen;
  return own ? windowHost(own, session) : browserHost(element, session);
}

function windowHost(own: WindowFullScreen, session: Session): FullScreenHost {
  session.abort.signal.addEventListener(
    "abort",
    own.onChange((fullScreen) => tell(session, fullScreen)),
    { once: true },
  );
  leaveAtEnd(session, () => own.set(false));
  return {
    allowed: () => true,
    request: () => {
      own.set(true);
      return true;
    },
    exit: () => own.set(false),
  };
}

function browserHost(element: HTMLElement, session: Session): FullScreenHost {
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
        tell(session, inside());
      } else {
        settle();
      }
    },
    { signal: session.abort.signal },
  );
  leaveAtEnd(session, exit);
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
            tell(session, false);
          }
        });
      }

      return true;
    },
    exit,
  };
}

/** The stage of the SWF it plays, an AS3 one's or an AVM1 one's; null for one without code. */
function stageOf(session: Session): StageLayout | null {
  return session.scripting ?? session.player?.avm1?.mainStage ?? null;
}

/** The player told of a change its SWF did not ask for. */
function tell(session: Session, fullScreen: boolean): void {
  if (session.current()) {
    stageOf(session)?.fullScreen.hostChanged(fullScreen);
  }
}

/** A load that goes while its SWF holds the screen gives it back. */
function leaveAtEnd(session: Session, exit: () => void): void {
  session.abort.signal.addEventListener(
    "abort",
    () => {
      if (stageOf(session)?.fullScreen.active) {
        exit();
      }
    },
    { once: true },
  );
}
