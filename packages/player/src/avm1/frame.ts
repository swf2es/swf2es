// A frame of an AVM1 movie, and what comes between two (docs/avm1.md, "The
// frame"): what the network answered, the clips playing on, the timers due
// and the queue, in the order Flash has them, as Ruffle's
// (https://github.com/ruffle-rs/ruffle) Avm1::run_frame has it: MIT OR
// Apache-2.0, Copyright (c) 2018-2022 Ruffle LLC and Ruffle contributors.
// Where adl parts from Ruffle, adl decides.
import { ClipEvent } from "@swf2es/format";
import type { MovieClip } from "../display/display.js";
import { pictureDrawn } from "../display/picture.js";
import { finishTimelineSounds } from "../media/sounds.js";
import type { Avm1 } from "./avm1.js";

/** What plays a movie's frames. */
export class Frames {
  private stops = false;

  constructor(private readonly movie: Avm1) {}

  /** Whether the SWF stops for good as the next frame comes, before a clip's enterFrame. */
  get stopping(): boolean {
    return this.stops;
  }

  /** The SWF stops for good as the next frame comes. */
  stopNext(): void {
    this.stops = true;
  }

  /** The first frame, which the clips are in already: its actions run, as its scripts start. */
  first(): void {
    const { movie } = this;
    this.start();
    movie.timers.begin();
    try {
      // The main movie's root gets its load once its first frame's actions
      // have run: an onLoad they set is called (the corpus's root_onload).
      const root = movie.root as MovieClip | null;
      if (root !== null) {
        movie.events.method(root, ClipEvent.load, false);
      }

      movie.queue.run();
      // Its remoting calls go now too: before anything the network delivers on the next.
      this.end();
    } finally {
      movie.timers.end();
    }
  }

  /**
   * The next frame: the clips play, the newest first, those a clip before
   * them took off the display list left out, each dispatching its
   * enterFrame and queueing the actions of the frame it enters; then the
   * timers due fire and the queue runs, and the short timers due by the
   * next frame fire.
   */
  tick(): void {
    const { movie } = this;
    // A clip's enterFrame comes whether the root moved or not.
    if (this.stops) {
      movie.halted = true;
    }

    if (movie.halted) {
      this.close();
      return;
    }

    movie.timers.begin();
    try {
      this.start();
      // Before anything of the frame runs, what the network answered among it (Flash Player 32).
      movie.handlers.look();
      movie.removals.drop();
      // What the last frame's scripts, and the events since, did to the fields' scroll.
      movie.fields.tellScrollers();
      // Sounds whose time has run are over before the clips play on, as AS3's are: a stream
      // starts again at its first block, a NoMultiple may start again.
      movie.media.frames++;
      // What the network answered since the last frame, and what the streams tell, before the
      // clips play on.
      const answered = this.delivered();
      if (movie.streams.look() || answered) {
        movie.queue.run();
      }

      finishTimelineSounds(movie.sounds);
      movie.contents.dispatchLoads();
      const clips = movie.clips.list;
      for (let i = clips.length - 1; i >= 0; i--) {
        const clip = clips[i];
        if (movie.removed(clip) || movie.clips.waits(clip)) {
          continue;
        }

        // A clip a load has just filled enters its first frame, its enterFrame before what that
        // places and runs; one of no frames, unloaded or in error, stays before it, but has its
        // event (Flash Player 32).
        if (clip.currentFrame !== 0) {
          movie.events.enterFrame(clip);
          clip.advance();
        } else {
          movie.events.enterFrame(clip);
          if (clip.totalFrames > 0) {
            clip.enterFirstFrame();
          }
        }

        if (movie.halted) {
          return;
        }
      }

      movie.clips.played();
      movie.clips.sweep(clips);
      movie.handlers.sweep();
      // The timers due come with the frame, once its clips have played on and before its actions
      // run, those they queue then after its own (Flash Player 32).
      movie.timers.withFrame();
      // A load's onLoadInit after the frame's actions of what it loaded and those their gotos
      // queued, as adl runs them: a first frame that sends a clip to a frame that stops it has
      // stopped it before onLoadInit can send it on (Ruffle queues onLoadInit before those).
      movie.queue.run();
      movie.loads.loadsInitialized();
      movie.queue.run();
      // onSoundComplete runs with the frame's actions, and what it queues runs with them too.
      if (movie.media.soundsCompleted()) {
        movie.queue.run();
      }

      this.end();
    } finally {
      movie.timers.end();
    }
  }

  /** The operand stack empty and the registers undefined, as each frame starts in Flash. */
  private start(): void {
    const { movie } = this;
    movie.st.length = 0;
    movie.rt.shared.registers.fill(undefined);
    movie.timers.frameStarted();
  }

  /**
   * The frame's actions have run: what they asked of loads and unloads goes,
   * the stage is drawn, the short timers due by the next frame fire, and
   * the remoting calls go, a packet for each connection.
   */
  private end(): void {
    const { movie } = this;
    movie.loads.actionsRan();
    this.pictured();
    movie.timers.afterFrame(movie.frameRate);
    movie.remoting.flush();
  }

  /**
   * The stage is drawn once a frame's actions have run and before the
   * timers after it fire, as a script's shape tests find it
   * (display/picture.ts); in a movie an AS3 Loader holds, as the AS3 frame is.
   * What its actions removed is gone by then (Flash Player 32).
   */
  private pictured(): void {
    const { movie } = this;
    movie.removals.drop();
    movie.rt.shared.redrawAsked = false;
    if (!movie.hosted) {
      pictureDrawn(movie.root.parent);
    }
  }

  /** After a timer or an event: a handler that asked updateAfterEvent has the stage drawn, likewise. */
  eventPictured(): void {
    if (this.movie.rt.shared.redrawAsked) {
      this.movie.rt.shared.redrawAsked = false;
      this.movie.redrawn();
      pictureDrawn();
    }
  }

  /** Between frames: what the network answered is delivered, the streams go on, and the timers due by the real clock fire. */
  idle(): void {
    // What the events since the last pass removed is gone for what comes now (Flash Player 32).
    this.movie.removals.drop();
    this.network();
    this.lookAtTimers();
  }

  /**
   * Between frames: what the network has answered since delivered, its
   * callbacks run and what they queued, as Flash's come between frames.
   */
  network(): void {
    const { movie } = this;
    if (movie.halted) {
      this.close();
      return;
    }

    if (!movie.loaded) {
      return;
    }

    movie.timers.begin();
    try {
      if (this.delivered()) {
        movie.queue.run();
      }
    } finally {
      movie.timers.end();
    }
  }

  /**
   * Between frames: the streams go on, telling their events, and the timers
   * due by the real clock fire. What the events queued runs after those, as
   * in Flash Player 32.
   */
  lookAtTimers(): void {
    const { movie } = this;
    if (movie.halted || !movie.loaded || !(movie.streams.size || movie.rt.shared.timers.size)) {
      return;
    }

    movie.timers.idleStarted();
    movie.timers.begin();
    try {
      const told = movie.streams.look();
      movie.timers.between();
      if (told) {
        movie.queue.run();
      }
    } finally {
      movie.timers.end();
    }
  }

  /**
   * The network's answers since the last frame delivered, each in the
   * root's activation as a callback runs, so that a setter or watcher it
   * sets off that throws or runs out of time ends that one alone, and an
   * error of the player's own goes to onUncaught and the rest go on:
   * whether there were any.
   */
  private delivered(): boolean {
    const { movie } = this;
    const ready = movie.net.take();
    const cx = movie.rootActivation();
    for (const { event } of ready) {
      if (movie.halted || cx === null) {
        break;
      }

      try {
        movie.rt.call(cx, event);
      } catch (error) {
        movie.onUncaught(error);
      }
    }

    return ready.length > 0;
  }

  /** A SWF stopped for good takes nothing more: its loads and connections end. */
  private close(): void {
    const { movie } = this;
    movie.fileLifetime.abort();
    movie.net.destroy();
    movie.localConnections.destroy(movie);
  }
}
