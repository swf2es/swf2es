// JPEG XR images decoded on Web Workers (the player's JpegXrDecode), which
// no browser decodes and which take a page 25 ms a million pixels: the
// first large one a page loads starts a worker, web-jpegxr-thread.ts, one
// that comes while it is at work a second, and both end once they have
// had nothing to do for a while. The players of a page share them.
import type { JpegXrDecode } from "@swf2es/player";
import type { JpegXrAnswer, JpegXrJob } from "@swf2es/player/jpegxr-thread";
import { ownScript, scriptAt, type WorkerScript } from "./start-worker.js";

/** The most workers a page has at a time, each with the memory of the image it decodes. */
const THREADS = 2;

/** How long the workers stay with nothing to decode, in ms. */
const IDLE = 10_000;

/**
 * How long a worker may take to run its script, in seconds the page's own
 * thread is free to hear it; past it, its images are the player's to
 * decode, as where none starts.
 */
const START_SECONDS = 10;

export interface WebJpegXrOptions {
  /**
   * The worker script: by default this package's dist/thread/'s
   * web-jpegxr-thread.js; one from another origin starts as
   * WebWorkerHostOptions' `url` does, and needs the same of a
   * Content-Security-Policy.
   */
  url?: string | URL;
}

interface Job {
  /** The file's length, which tells the busier worker. */
  size: number;
  done(image: Awaited<ReturnType<JpegXrDecode>>): void;
  failed(error: unknown): void;
}

interface Thread {
  worker: Worker;
  /** Its images under way, by their number. */
  jobs: Map<number, Job>;
  /** Counts the seconds until it runs its script; null once it does. */
  starting: ReturnType<typeof setInterval> | null;
}

/** The page's workers on one script. */
class JpegXrPool {
  private readonly threads: Thread[] = [];
  private jobs = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  /** How many workers there may be: as many as ran, once one did not start, so that none is tried again. */
  private limit = Math.min(
    THREADS,
    Math.max(1, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1),
  );
  /** What the last worker lost was lost to. */
  private failure: Error | null = null;

  constructor(private readonly script: WorkerScript) {}

  decode(file: Uint8Array): ReturnType<JpegXrDecode> {
    const thread = this.take();
    if (!thread) {
      return Promise.reject(this.failure);
    }

    return new Promise((done, failed) => {
      clearTimeout(this.idle);
      const job: JpegXrJob = { id: this.jobs++, file: file.slice() };
      thread.jobs.set(job.id, { size: file.length, done, failed });
      thread.worker.postMessage(job, [job.file.buffer as ArrayBuffer]);
    });
  }

  /** The worker with the least to do, one more started where all have something; null where none starts. */
  private take(): Thread | null {
    if (this.threads.length < this.limit && this.threads.every((thread) => thread.jobs.size > 0)) {
      this.start();
    }

    let least: Thread | null = null;
    let work = Infinity;
    for (const thread of this.threads) {
      let size = 0;
      for (const job of thread.jobs.values()) {
        size += job.size;
      }

      if (size < work) {
        least = thread;
        work = size;
      }
    }

    return least;
  }

  private start(): void {
    let worker: Worker;
    try {
      worker = this.script.start();
    } catch (error) {
      this.failure = error instanceof Error ? error : new Error(String(error));
      this.limit = this.threads.length;
      return;
    }

    let seconds = 0;
    const thread: Thread = {
      worker,
      jobs: new Map(),
      starting: setInterval(() => {
        // Not one timer of the whole time: that would be due, before the
        // worker's word, after a script of the page's that ran that long.
        if (++seconds === START_SECONDS) {
          this.fail(thread, `it did not run within ${START_SECONDS} s`);
        }
      }, 1000),
    };
    this.threads.push(thread);
    worker.onmessage = (event) => this.answered(thread, event.data as JpegXrAnswer);
    worker.onerror = (event) => {
      event.preventDefault();
      this.fail(thread, event.message || "its script did not load, or a policy refuses it");
    };
    // Answered with "ready" once its script runs, however long its first image takes.
    worker.postMessage("ping");
  }

  private answered(thread: Thread, answer: JpegXrAnswer): void {
    this.started(thread);
    if (answer === "ready") {
      return;
    }

    const job = thread.jobs.get(answer.id);
    thread.jobs.delete(answer.id);
    this.rest();
    job?.done(answer.image);
  }

  /** With nothing under way, the workers end after a while. */
  private rest(): void {
    clearTimeout(this.idle);
    if (this.threads.length > 0 && this.threads.every((thread) => thread.jobs.size === 0)) {
      this.idle = setTimeout(() => this.end(), IDLE);
    }
  }

  private started(thread: Thread): void {
    if (thread.starting !== null) {
      clearInterval(thread.starting);
      thread.starting = null;
    }
  }

  /** A worker that did not start, or stopped with an error: its images go back to who asked. */
  private fail(thread: Thread, reason: string): void {
    const error = new Error(`the JPEG XR worker failed: ${reason}`);
    const ran = thread.starting === null;
    this.stop(thread);
    this.threads.splice(this.threads.indexOf(thread), 1);
    this.failure = error;
    if (!ran) {
      this.limit = this.threads.length;
    }

    this.rest();
    for (const job of thread.jobs.values()) {
      job.failed(error);
    }
  }

  private end(): void {
    for (const thread of this.threads.splice(0)) {
      this.stop(thread);
    }
  }

  private stop(thread: Thread): void {
    this.started(thread);
    thread.worker.onmessage = null;
    thread.worker.onerror = null;
    thread.worker.terminate();
  }
}

const pools = new Map<string, JpegXrPool>();

const THREAD = ownScript(
  "./thread/player-hosts/web-jpegxr-thread.js",
  () =>
    new Worker(new URL("./thread/player-hosts/web-jpegxr-thread.js", import.meta.url), {
      type: "module",
    }),
);

/** A page's decoding of JPEG XR on Web Workers, for `new Scripting(codegen, { decodeJpegXr })`. */
export function webJpegXrDecode(options: WebJpegXrOptions = {}): JpegXrDecode {
  const script = options.url === undefined ? THREAD : scriptAt(options.url);
  return (file) => {
    let pool = pools.get(script.key);
    if (!pool) {
      pool = new JpegXrPool(script);
      pools.set(script.key, pool);
    }

    return pool.decode(file);
  };
}
