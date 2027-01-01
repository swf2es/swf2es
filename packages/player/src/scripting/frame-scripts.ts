// Frame scripts, the per-frame hot path of a SWF's scripts: the rounds
// that run the scripts of the clips that entered a frame with one, in
// Flash's order, over the whole display list or only what is marked due
// (queueAll, queueDue), the scripts registered or reached by a goto as
// scripts run (lateScripts), and the checked build's proofs that a round
// left out or passed by had nothing to do.

import { walkChecks } from "../display/advance.js";
import {
  BUTTON,
  type ButtonObject,
  CLIP,
  Container,
  type DisplayObject,
  type MovieClip,
  OTHER,
  scriptChildren,
  scriptWork,
  walkList,
} from "../display/display.js";
import type { Scripting } from "../scripting.js";
import { constructWaiting } from "./construct.js";
import { landGoto } from "./frame.js";
import { topOf } from "./lifecycle.js";

/**
 * Run the frame scripts of the clips that entered a frame with one since
 * they last ran: the orphans' first, newest first, then those under
 * `root`, each in tree order: a clip's own, again for the frame a goto of
 * its own lands it on, then its children's, as Flash runs a parent's
 * landing script before a child the jump made; after each round's walk,
 * those registered as scripts ran (lateScripts). A clip a script removes
 * still runs its own, as Flash queues them first. Rounds until none is
 * left, bounded, as a script that jumps on every run would never settle.
 * What no list may have yet (Scripting.unstated) is visited after them
 * all; a clip visited twice still runs a frame's script once.
 *
 * Returned is scriptWork's count as the rounds ran out, or -1 where they
 * were stopped. Given it back as `settled`, the next pass over the same
 * `root` walks nothing if the count still stands there, as a round would
 * not: a button's state has a frame for each of its clips.
 */
export function runFrameScripts(s: Scripting, root: DisplayObject, settled = -1): number {
  // A script's error is reported apart: its goto still happens, and the
  // scripts after it still run, as in Flash (the unit test "a frame
  // script's goto happens though the script throws after it").
  // Overflowed, cycles stop their script loops; the frame's own pass goes on.
  const stopped = () => s.overflowed && s.cycles > 0;
  if (scriptWork.changes === settled && s.lateScripts.length === 0) {
    if (walkChecks.on) {
      checkRoundLeftOut(s, [], root, stopped);
    }

    return settled;
  }

  let ended = -1;
  const woken = s.woken.length;
  takeLateScripts(s);
  const depth = s.scriptDepth++;
  const queue = s.scriptQueues[depth] ?? [];
  s.scriptQueues[depth] = queue;
  try {
    for (let round = 0; round < 64 && !stopped(); round++) {
      // Another round only finds a script if something it reads changed
      // since this one walked: every clip this one visited is left on a
      // frame whose script ran, or one held back as it will be again.
      const changes = scriptWork.changes;
      if (!frameScriptRound(s, queue, root, stopped)) {
        ended = scriptWork.changes === changes && !stopped() ? changes : -1;
        break;
      }

      if (scriptWork.changes === changes) {
        if (walkChecks.on) {
          checkRoundLeftOut(s, queue, root, stopped);
        }

        ended = stopped() ? -1 : changes;
        break;
      }
    }
  } finally {
    s.scriptDepth--;
    s.woken.length = woken;
    // A frame lost while its clip made a button is lost for the frame's scripts alone.
    if (s.scriptDepth === 0) {
      for (const o of s.lostScripts) {
        o.scriptLost = 0;
      }

      s.lostScripts.length = 0;
      s.given.length = 0;
      s.lateRuns.clear();
      s.lateTotal = 0;
    }
  }

  return ended;
}

/**
 * The checked build's proof that a round left out had nothing to do: run
 * it anyway, and throw if it ran a script, marked a frame's script run or
 * changed anything else a round reads.
 */
function checkRoundLeftOut(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  stopped: () => boolean,
): void {
  const changes = scriptWork.changes;
  const marked = s.framesMarked;
  if (
    frameScriptRound(s, queue, root, stopped) ||
    s.framesMarked !== marked ||
    scriptWork.changes !== changes
  ) {
    throw new Error("a round of frame scripts left out had work to do");
  }
}

/** A round of runFrameScripts, its clips listed in `queue`: whether any script ran. */
function frameScriptRound(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  stopped: () => boolean,
): boolean {
  let ran = false;
  const own = (o: MovieClip) => {
    // A clip whose super() is making the children that run this has
    // registered no script for its frame yet, unless it did so before
    // super(), and keeps the frame's for later: always, placed by a
    // timeline, made with `new`, only outside the frame's own scripts;
    // one a frame script makes loses it, and one it registers for the
    // frame afterwards too (`button-frame-order`).
    if (o.makingChildren && !o.frameScripts.has(o.currentFrame)) {
      if (o.timelineChild || !s.scriptPhase) {
        return;
      }

      o.scriptLost = o.currentFrame;
      s.lostScripts.push(o);
    }

    // Registered as scripts ran, it runs after the walk (lateScripts).
    if (o.scriptHeld) {
      return;
    }

    // Nor one its own script gives it for the frame it is on (`own-script-again`).
    for (
      let jumps = 0;
      jumps < 64 && o.scriptedFrame !== o.currentFrame && !o.scriptHeld && !stopped();
      jumps++
    ) {
      o.scriptedFrame = o.currentFrame;
      s.framesMarked++;
      if (!o.frameScripts.has(o.currentFrame)) {
        return;
      }

      ran = true;
      runClipScript(s, o);
      // Before version 10, the frame a goto lands it on has its script run
      // after the walk, as one registered then would (lateGoto).
      if ((o.library.version ?? 10) < 10) {
        return;
      }
    }
  };
  if (!pruning(s)) {
    const count = queueAll(s, queue, root, null);
    // Each let go of as it runs, so that the kept list holds none past the round.
    for (let i = 0; i < count; i++) {
      const o = queue[i] as MovieClip;
      queue[i] = null;
      own(o);
    }

    return runLateScripts(s, stopped) || ran;
  }

  if (walkChecks.on) {
    checkedRound(s, queue, root, own, stopped);
    return runLateScripts(s, stopped) || ran;
  }

  const count = queueDue(s, queue, root, null);
  for (let i = 0; i < count; i++) {
    const o = queue[i] as MovieClip;
    queue[i] = null;
    own(o);
  }

  return runLateScripts(s, stopped) || ran;
}

/**
 * Run `o`'s script for its frame, which it has, and then the goto the
 * script asked for, now that it has returned, or thrown: from version 10
 * the goto's own cycle runs the frame it lands on.
 */
function runClipScript(s: Scripting, o: MovieClip): void {
  const script = o.frameScripts.get(o.currentFrame);
  // The clip whose script runs, the one before it again after: a goto's
  // cycle runs scripts inside another's (`goto-cycle-nested`).
  const outer = s.inFrameScript;
  const own = o.scriptRuns;
  s.inFrameScript = o;
  o.scriptRuns = true;
  try {
    // Not of the clip: a method closure has its own, and a function's `this` is no script's.
    s.rt.call(script, s.rt.toplevelGlobal);
  } catch (error) {
    // Flash stops the clip as stop() would, before anyone hears of the error; a goto the script
    // asked for still happens, and may play it on (`script-errors`).
    o.stop();
    s.reportUncaught(error, script);
  } finally {
    s.inFrameScript = outer;
    o.scriptRuns = own;
  }

  constructWaiting(s);
  if (o.queuedGoto === null || own) {
    return;
  }

  const frame = o.queuedGoto;
  o.queuedGoto = null;
  if (o.queuedPlay) {
    o.play();
  } else {
    o.playing = false;
  }

  landGoto(s, o, frame);
  // A goto of its own happens once its script returned: what it places
  // is made at once, though another clip's script is running around it.
  constructWaiting(s);
  try {
    s.gotoCycle(o);
  } catch (error) {
    s.reportUncaught(error);
  }
}

/**
 * A script registered for the frame a clip is on: while frame scripts
 * run, it runs after the walk of their round, in the order such scripts
 * were registered, though the clip's frame ran one already (lateScripts);
 * else it runs in the next round, again (`late-scripts`). `due`: the clip
 * had one due already (MovieClip.scriptDue).
 */
export function frameScriptRegistered(
  s: Scripting,
  clip: MovieClip,
  frame: number,
  due: boolean,
): void {
  // One of no ShowFrame is on no frame.
  if (frame !== clip.currentFrame || clip.lastPlayed === 0 || !clip.object) {
    return;
  }

  if (s.scriptDepth === 0) {
    clip.scriptAgain();
    if (s.lifecycle.stopped(clip)) {
      s.given.push(clip);
    }

    return;
  }

  if (clip.scriptLost === frame && clip.scriptedFrame === frame) {
    return;
  }

  // Due whether the walk has been by it or not, as a goto of its may find it (passFrame), but not
  // in the walk: that runs a new one only where the clip had one due.
  if (!due) {
    clip.scriptHeld = true;
    clip.scriptAgain();
  }

  s.lateScripts.push(clip);
  scriptWork.changes++;
}

/**
 * A goto before version 10, as frame scripts run, to another frame with a
 * script: that script runs after the walk, with those registered as
 * scripts ran, before those of the children it places. The walk runs it
 * too where the clip's frame had a script due as it began, not yet run;
 * else, its script run or its frame without one, it passes the clip by,
 * as adl has it. Each goto that happens has it run, each of several to one
 * frame too; of those the clip's own script asks for only the last does,
 * once that returned (`goto-twice-9`).
 */
export function lateGoto(s: Scripting, clip: MovieClip, frame: number): void {
  const target = Math.max(1, frame);
  if (
    s.scriptDepth === 0 ||
    target === clip.currentFrame ||
    target > clip.lastPlayed ||
    !clip.frameScripts.has(target)
  ) {
    return;
  }

  if (!clip.scriptDue) {
    clip.scriptHeld = true;
  }

  s.lateScripts.push(clip);
  scriptWork.changes++;
}

/**
 * The scripts registered for their clips' frames as frame scripts ran,
 * each its clip's current frame's, first registered first, those they
 * register after them: whether any ran.
 */
function runLateScripts(s: Scripting, stopped: () => boolean): boolean {
  let ran = false;
  for (let o = s.lateScripts.shift(); o; o = s.lateScripts.shift()) {
    o.scriptHeld = false;
    if (stopped() || !o.frameScripts.has(o.currentFrame)) {
      continue;
    }

    if (!lateRun(s, o)) {
      continue;
    }

    if (o.scriptedFrame !== o.currentFrame) {
      o.scriptedFrame = o.currentFrame;
      s.framesMarked++;
    }

    ran = true;
    runClipScript(s, o);
  }

  return ran;
}

/**
 * A pass of frame scripts begins: those registered in another, around
 * it, are its own, due in its walk, which runs them in its order, as adl
 * has a goto's cycle run them.
 */
function takeLateScripts(s: Scripting): void {
  for (const o of s.lateScripts) {
    const held = o.scriptHeld;
    o.scriptHeld = false;
    // The walk's run of it counts as one of them: a script that registers
    // itself again around a pass of its own would recurse without end.
    if (lateRun(s, o) && !held) {
      o.scriptAgain();
    }

    if (s.lifecycle.stopped(o)) {
      s.woken.push(o);
    }
  }

  s.lateScripts.length = 0;
}

/**
 * Whether `o` may run one more script registered as scripts ran, counted
 * if so. Scripts that send their clip back and forth, register themselves
 * again, or make a clip that does, keep the queue going: Flash hangs
 * (adl), and here the outermost pass of frame scripts runs at most 64 of
 * a clip's, as its gotos jump at most 64 times in a round, and 64 times
 * 64 in all. Past either, the clip's frame is taken as run, so that no
 * walk runs it either.
 */
function lateRun(s: Scripting, o: MovieClip): boolean {
  const count = s.lateRuns.get(o) ?? 0;
  if (count >= MAX_LATE_RUNS || s.lateTotal >= MAX_LATE_RUNS * MAX_LATE_RUNS) {
    o.scriptedFrame = o.currentFrame;
    return false;
  }

  s.lateRuns.set(o, count + 1);
  s.lateTotal++;
  return true;
}

/**
 * Whether a round may walk only what is marked for a frame script due
 * (queueDue): its queue then leaves out every clip that is not due as it
 * walks, which would run nothing where it stays so till its turn. One
 * that a script sends elsewhere meanwhile is due then, but a goto runs
 * its cycle, whose round runs its script at once, on the stage, while
 * gotos have not overflowed; that of a clip of a SWF before version 10,
 * whose gotos run none, runs after the walk, which passes the clip by
 * (lateGoto). Else the round walks them all, as the queue they make is the
 * order those run in.
 */
function pruning(s: Scripting): boolean {
  return !s.overflowed && s.stage !== null;
}

/**
 * The clips a round visits, in its order, into `queue`, from the orphans,
 * newest first, those stopped with a late script (Scripting.woken), `root`,
 * what scripts made, what holds those stopped that a listener gave a script
 * (Scripting.given), and what buttons being made or shown have for their
 * states (Scripting.unstated): every one with an AS3 object. `peeked` makes
 * it change nothing (scriptChildren). The count.
 */
function queueAll(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  peeked: Set<DisplayObject> | null,
): number {
  let count = 0;
  const visit = (o: DisplayObject) => {
    // The clips under a container from the list it keeps (walkList); a button is visited as it
    // is, for its states' first order.
    if (o instanceof Container && o.kind !== BUTTON) {
      const items = walkList(o).items;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === BUTTON) {
          visit(item);
        } else if (item.object) {
          queue[count++] = item as MovieClip;
        }
      }

      return;
    }

    if (o.kind === CLIP && o.object) {
      queue[count++] = o as MovieClip;
    }

    // An index, not for-of, and no call for a leaf.
    const children = scriptChildren(o, peeked);
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.kind !== OTHER || child.frameChildren.length !== 0) {
        visit(child);
      }
    }
  };
  s.lifecycle.eachOrphanRoot(visit);
  for (let i = 0; i < s.woken.length; i++) {
    visit(s.woken[i]);
  }

  visit(root);
  for (const display of s.lifecycle.fresh) {
    visit(display);
  }

  visitGiven(s, visit);
  for (let i = 0; i < s.unstated.length; i++) {
    visit(s.unstated[i]);
  }

  return count;
}

/** Visit what holds the clips of Scripting.given, each once, however many of them it holds. */
function visitGiven(s: Scripting, visit: (o: DisplayObject) => void): void {
  if (s.given.length === 0) {
    return;
  }

  const tops = new Set<DisplayObject>();
  for (let i = 0; i < s.given.length; i++) {
    tops.add(topOf(s.given[i]));
  }

  for (const top of tops) {
    visit(top);
  }
}

/**
 * The clips of queueAll's order that have a script to run as it walks: what
 * is marked alone walked (DisplayObject.scriptsDue), a clip not marked
 * passed by with all it holds, though it be on a frame without a script
 * that no round has been by (MovieClip.wantsRound). One still due on such a
 * frame is due no longer from then on, not from its turn, as Flash has it
 * (`still-due`). What it walks keeps its mark only with a script to run at
 * or under it, as those are yet to run, and a round inside this one's must
 * find them: a clip that plays on after a frame with a script is not walked
 * again till the next. `peeked` as queueAll's.
 */
function queueDue(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  peeked: Set<DisplayObject> | null,
): number {
  let count = 0;
  // A clip's own, before what it holds, as queueAll has them: whether a round inside this one's is
  // to find it too.
  const clip = (o: MovieClip) => {
    if (o.scriptedFrame === o.currentFrame) {
      return false;
    }

    if (!o.frameScripts.has(o.currentFrame) && !o.makingChildren) {
      o.scriptedFrame = o.currentFrame;
      s.framesMarked++;
      return false;
    }

    if (o.object) {
      queue[count++] = o;
    }

    return true;
  };
  // Whether a clip at or under `o` is due, walked if marked.
  const visit = (o: DisplayObject): boolean => {
    if (!o.scriptsDue) {
      return false;
    }

    let due = false;
    if (o.kind === BUTTON) {
      const children = scriptChildren(o, peeked);
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if ((child.kind !== OTHER || child.frameChildren.length !== 0) && visit(child)) {
          due = true;
        }
      }

      // Or one under a state it passed by, one that holds it.
      due ||= (o as ButtonObject).statesDue;
    } else if (o instanceof Container) {
      due = under(o);
    }

    settle(o, due);
    return due;
  };
  // A container's marked children, in its order: no kept list (walkList), which no frame's walk
  // makes any more, and which would walk the rest to be made again.
  const under = (c: Container): boolean => {
    if (c.avm1Root) {
      return false;
    }

    let any = c.kind === CLIP && clip(c as MovieClip);
    const children = c.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child.scriptsDue) {
        continue;
      }

      if (child.kind === BUTTON) {
        any = visit(child) || any;
      } else if (child.kind !== OTHER || child.frameChildren.length !== 0) {
        const due = under(child as Container);
        settle(child, due);
        any ||= due;
      }
    }

    return any;
  };
  s.lifecycle.eachOrphanRoot((o) => {
    if (!visit(o) && o.orphanEntry !== null) {
      o.orphanEntry.due = false;
    }
  }, true);

  for (let i = 0; i < s.woken.length; i++) {
    visit(s.woken[i]);
  }

  visit(root);
  for (const display of s.lifecycle.fresh) {
    visit(display);
  }

  visitGiven(s, visit);
  for (let i = 0; i < s.unstated.length; i++) {
    visit(s.unstated[i]);
  }

  return count;
}

/**
 * The checked build's round: queueDue's queue, which must be queueAll's
 * but for the clips with no script due (MovieClip.scriptDue) whose children
 * are not being made, and that queue run, each of those left out shown to
 * have no script to run in its turn: so the scripts the round runs are those
 * a walk of all would, in its order. queueDue walks first, settling the
 * marks as the unchecked round does, before queueAll's walk, which reads
 * none.
 */
function checkedRound(
  s: Scripting,
  queue: (MovieClip | null)[],
  root: DisplayObject,
  own: (o: MovieClip) => void,
  stopped: () => boolean,
): void {
  const firstDue = new Set<DisplayObject>();
  const count = queueDue(s, queue, root, firstDue);
  const firstAll = new Set<DisplayObject>();
  const all: (MovieClip | null)[] = [];
  const total = queueAll(s, all, root, firstAll);
  for (const button of firstAll) {
    if (!firstDue.has(button)) {
      throw new Error("a round of frame scripts left out a button's first scripts");
    }

    (button as ButtonObject).firstScripts = false;
  }

  const kept: boolean[] = [];
  let j = 0;
  for (let i = 0; i < total; i++) {
    const o = all[i] as MovieClip;
    const due = o.scriptedFrame !== o.currentFrame;
    kept[i] = due && j < count && queue[j] === o;
    if (kept[i]) {
      j++;
    } else if (o.scriptDue || (due && o.makingChildren)) {
      throw new Error(`a round of frame scripts left out a clip due at ${j}`);
    }
  }

  if (j !== count) {
    throw new Error(`a round of frame scripts walked ${count} clips due out of order at ${j}`);
  }

  queue.fill(null, 0, count);
  for (let i = 0; i < total; i++) {
    const o = all[i] as MovieClip;
    if (kept[i]) {
      own(o);
    } else if (
      // One a script sent meanwhile to a frame without a script is due, with none to run.
      o.scriptedFrame !== o.currentFrame &&
      !o.scriptHeld &&
      o.frameScripts.has(o.currentFrame) &&
      !stopped()
    ) {
      throw new Error("a clip a round of frame scripts left out had a script due");
    }
  }
}

/** How many scripts registered as scripts ran a clip runs in an outermost pass of frame scripts, and the square of it all clips (lateRun). */
const MAX_LATE_RUNS = 64;

/** `o`'s mark (scriptsDue) as a round's walk found it, `due`: its orphan entry's too. */
function settle(o: DisplayObject, due: boolean): void {
  if (o.scriptsDue !== due) {
    o.scriptsDue = due;
    if (o.orphanEntry !== null) {
      o.orphanEntry.due = due;
    }
  }
}
