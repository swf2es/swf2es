// What the host tells between frames, held for the next one, where scripts
// may run: a socket's data, a file's bytes, a download's progress, and
// LocalConnection's messages. And what the host was asked for and has yet
// to answer, which a host that steps frames by hand waits for.
import type { Scripting } from "../scripting.js";

/**
 * The LocalConnection messages a frame delivers at most, the rest the
 * frames after, first in first out (deferLocal). Flash polls them in
 * real time: at 30 fps, adl delivers a median of about 25 a frame of a
 * chain a handler keeps sending to itself, 12 of one between the host and
 * a movie, and 10 where each message sends two; Flash Player 32's
 * projector about 4, 2 and 2.
 */
const LOCAL_DELIVERIES = 16;

/** The host's events of one player, and its requests under way. */
export class HostEvents {
  /** What the next frame delivers, in the order it came. */
  private readonly ready: (() => void)[] = [];
  /** LocalConnection's deliveries, AS3's and the loaded AVM1 movies'. */
  private readonly local: (() => void)[] = [];
  /** The host's tasks still under way, apart from the order in which loads are prepared. */
  readonly asked = new Set<Promise<void>>();

  constructor(private readonly s: Scripting) {}

  /** Keep an asynchronous host task visible to settled(). */
  track(task: Promise<void>): void {
    this.asked.add(task);
    void task.then(
      () => this.asked.delete(task),
      () => this.asked.delete(task),
    );
  }

  /** Cross a host callback into the next player frame, where scripts may run. */
  defer(deliver: () => void): void {
    this.ready.push(deliver);
  }

  /**
   * A LocalConnection delivery, made where the frame's host events are:
   * in this frame's if it has not reached them yet, else the next's. What
   * a delivery sends is delivered in the same frame, as Flash delivers a
   * short chain of sends from AS3's handlers and an AVM1 movie's answer
   * before the next ENTER_FRAME (the `avm1-local-connection` case), up to
   * LOCAL_DELIVERIES a frame.
   */
  deferLocal(deliver: () => void): void {
    this.local.push(deliver);
  }

  /**
   * What came since the last frame, as the frame's loads come, and the
   * LocalConnections' messages after it. Each delivery is on its own: one
   * that throws is reported, and those after it still come; none does after
   * one that halts the movie.
   */
  deliver(): void {
    if (this.ready.length !== 0) {
      for (const deliver of this.ready.splice(0)) {
        if (this.s.halted) {
          return;
        }

        try {
          deliver();
        } catch (error) {
          this.s.reportUncaught(error);
        }
      }
    }

    for (let n = 0; n < LOCAL_DELIVERIES && this.local.length !== 0 && !this.s.halted; n++) {
      const deliver = this.local.shift() as () => void;
      try {
        deliver();
      } catch (error) {
        this.s.reportUncaught(error);
      }
    }
  }
}
