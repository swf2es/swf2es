// A thread that decodes JPEG XR files for players on another (JpegXrDecode),
// for a host's worker script to run (@swf2es/player-hosts'
// web-jpegxr-thread.ts): none of the player but the decoding, so that a
// thread loads only what it decodes with.
import { readJpegXr } from "./bitmap/jpegxr-file.js";
import type { BitmapPixels } from "./display/timeline.js";

/** A file to decode, by the number its answer has. */
export interface JpegXrJob {
  id: number;
  file: Uint8Array;
}

/** What the thread posts: that it runs, to a ping, and each job's pixels, null for a file it cannot read. */
export type JpegXrAnswer = "ready" | { id: number; image: BitmapPixels | null };

/** How the thread hears its caller and answers it: a worker's port. */
export interface JpegXrPort {
  post(answer: JpegXrAnswer, transfer: ArrayBuffer[]): void;
  listen(receive: (job: JpegXrJob | "ping") => void): void;
}

/** Decodes each file posted, in the order they come, and hands its pixels over without a copy. */
export function serveJpegXrThread(port: JpegXrPort): void {
  port.listen((job) => {
    if (job === "ping") {
      port.post("ready", []);
      return;
    }

    const image = readJpegXr(job.file);
    port.post({ id: job.id, image }, image ? [image.pixels.buffer as ArrayBuffer] : []);
  });
}
