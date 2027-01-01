// A frame's phases after the timelines' advance, in Flash's order: its
// events, the construct phase, the frame scripts, the ends of loads and
// jobs, and the render; the same phases a goto's cycle runs inside a
// frame from version 10; and the errors nothing caught, thrown as the
// frame ends.

import {
  type ButtonObject,
  type DisplayObject,
  type MovieClip,
  notFresh,
  scriptWork,
  sitOut,
} from "../display/display.js";
import { advancing } from "../display/displayobject.js";
import { finishSounds } from "../media/sounds.js";
import type { Scripting } from "../scripting.js";
import { constructPending, takePlacing } from "./construct.js";

/**
 * A script's jump to `frame`, playing or stopped: at once, or when the
 * clip's own frame script returns, as Flash defers a goto while one runs,
 * whatever asks for it: the script, or another clip's a goto in it runs
 * (`goto-nested`). The last asked for happens, and none where that is to
 * frame 0, as gotoAndStop(0) and a first frame's prevFrame() ask: to Flash
 * the frame before the first is no goto. The clip
 * plays or stops as the goto happens, before the landing frame's script
 * runs, so a stop() or play() there has the last word, and one the asking
 * script calls after a deferred goto has none (`goto-stops`). Whether it
 * has happened, and its cycle is to run.
 */
export function gotoFrame(s: Scripting, clip: MovieClip, frame: number, play: boolean): boolean {
  if (clip.scriptRuns) {
    clip.queuedGoto = frame === 0 ? null : frame;
    clip.queuedPlay = play;
    return false;
  }

  if (play) {
    clip.play();
  } else {
    clip.playing = false;
  }

  landGoto(s, clip, frame);
  return true;
}

/**
 * `clip` put on `frame`, its goto's time come. In a SWF of version 9 or
 * earlier it sits out the next advance from here on, and so does each clip
 * under it by now, those the frame placed among them, wherever a script puts
 * them; not one a script puts under it later (`sent-then-added-v9`).
 */
export function landGoto(s: Scripting, clip: MovieClip, frame: number): void {
  if ((clip.library.version ?? 10) > 9) {
    clip.gotoFrame(frame);
    return;
  }

  s.lateGoto(clip, frame);
  clip.gotoFrame(frame);

  // One a script has just made sits out this frame in its own one's stead, and so does each
  // under it (`fresh-clips-v9`).
  if (s.lifecycle.madeClip) {
    notFresh(clip);
  }

  if (advancing.watch) {
    advancing.watch.sitOut(clip);
  } else {
    sitOut(clip, s.frames);
  }
}

/**
 * What a goto that has happened runs in a SWF of version 10 or later, as
 * Flash does, from a listener, a frame script once it returns, or anyone:
 * FRAME_CONSTRUCTED, the frame scripts due on the whole display list, the
 * goto's frame's among them, and EXIT_FRAME (`goto-cycle`). What the goto
 * placed it made alive already. A clip long off the list, where a script
 * holds it still, has its frame's run too (`stopped-orphans`). Version 9
 * runs none (`goto-children`).
 */
export function gotoCycle(s: Scripting, clip: MovieClip): void {
  if ((clip.library.version ?? 10) < 10 || !s.stage) {
    return;
  }

  if (!s.lifecycle.stopped(clip)) {
    cycle(s);
    return;
  }

  // On none of the lists a round walks, it is visited after them.
  s.unstated.push(clip);
  try {
    cycle(s);
  } finally {
    s.unstated.pop();
  }
}

/**
 * A frame's phases but its timelines' advance, inside another frame: a
 * goto's, one of a clip in a state of `button` among them, whose states'
 * scripts run in it though the button be on no list yet. `settled` and
 * what is returned are runFrameScripts', for the state's next goto.
 */
export function cycle(s: Scripting, button: ButtonObject | null = null, settled = -1): number {
  // Two scripts that send their clip to each other's frame nest cycles
  // without end, in Flash till it gives up some 1400 deep; here a script's
  // stack overflow, before the JavaScript stack's. Overflowed once, no
  // cycle runs for the rest of the frame, and the cycles under way stop
  // their script loops, so a script that catches the error cannot start
  // it over; the frame's own scripts still run.
  if (s.overflowed) {
    return -1;
  }

  if (s.cycles >= MAX_GOTO_CYCLES) {
    s.overflowed = true;
    throw s.rt.error("Error", 1023);
  }

  // The cycle's errors are not the goto's: its scripts', listeners' and
  // constructors' are reported apart, as Flash reports them, and the rest
  // of the cycle and the goto's caller go on (the unit test "a goto's
  // caller goes on when a script its cycle runs throws"). An overflow
  // still reaches the goto that went too deep, which threw it above. A
  // goto between frames, from a pointer, keyboard or ExternalInterface
  // handler, has its cycle's errors reported by onUncaught at once, or
  // else thrown when the next frame ends.
  s.cycles++;
  let ended = -1;
  try {
    // What frames placed and has yet to be made alive is made first, the rest of what the gotos
    // under way placed too.
    takePlacing(s);
    constructPending(s);

    s.broadcast("frameConstructed");
    const root = s.stage ?? button;
    if (root !== null) {
      ended = s.runFrameScripts(root, settled);
    }

    s.broadcast("exitFrame");
  } finally {
    s.cycles--;
  }

  return ended;
}

export function throwUncaught(s: Scripting, errors: unknown[]): void {
  // Those of a goto between frames, as a pointer handler's, come with this frame's.
  errors.push(...s.uncaught.splice(0));
  if (errors.length === 1) {
    throw errors[0];
  }

  if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} errors that nothing caught`);
  }
}

export function playFrame(
  s: Scripting,
  root: DisplayObject,
  entered: boolean,
  render: boolean,
): void {
  s.overflowed = false;
  s.avm1Movies.beginFrame();
  finishSounds(s);
  if (entered) {
    s.frames++;
    s.gameInputs?.frame();
    s.broadcast("enterFrame");
    s.timers.frameTimers();
    s.avm1Movies.tick();
  }

  constructPending(s);

  const ends = [...s.loads.frameEnds.splice(0), ...s.loads.completeLoads()];
  // A loaded SWF's root that cannot be one stops everything there, as Flash stops.
  if (s.halted) {
    return;
  }

  s.broadcast("frameConstructed");
  const outer = s.scriptPhase;
  s.scriptPhase = true;
  scriptWork.changes++;
  try {
    s.runFrameScripts(root);
  } finally {
    s.scriptPhase = outer;
    scriptWork.changes++;
  }
  s.lifecycle.afterScripts();
  s.broadcast("exitFrame");
  for (const end of [...ends, ...s.afterExitFrame.splice(0)]) {
    try {
      end();
    } catch (error) {
      s.reportUncaught(error);
    }
  }

  s.loads.deliverAvm1Loads();
  s.avm1Movies.releaseUnloaded();
  // What is under a mouse that stands still, as the frame left the list.
  s.pointer?.frameEnded();

  // A host edit belongs to this draw, including when a batch defers RENDER.
  if (entered) {
    s.afterFrame?.();
  }

  if (render && !s.destroyed) {
    s.render();
  }
}

/** How deep goto cycles may nest before a goto throws a stack overflow, Error #1023. */
const MAX_GOTO_CYCLES = 256;
