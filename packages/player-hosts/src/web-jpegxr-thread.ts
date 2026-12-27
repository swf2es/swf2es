// A Web Worker that decodes JPEG XR images (jpegxr.ts's webJpegXrDecode).
import { serveJpegXrThread } from "@swf2es/player/jpegxr-thread";

// The DOM's types, not a worker's, are this package's: its global scope as a worker sees it.
const scope = globalThis as unknown as {
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
};
serveJpegXrThread({
  post: (answer, transfer) => scope.postMessage(answer, transfer),
  listen: (receive) => {
    scope.onmessage = (event) => receive(event.data);
  },
});
