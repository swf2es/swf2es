// What the NetStreams of an AS3 player ask of it (media/stream).
import { soundHostOf } from "../media/sounds.js";
import type { StreamsHost } from "../media/stream/streams.js";
import type { Scripting } from "../scripting.js";

export function streamsHostOf(s: Scripting): StreamsHost {
  return {
    get swfVersion() {
      return s.rt.swfVersion;
    },
    get sounds() {
      return soundHostOf(s);
    },
    get codecs() {
      return s.codecs;
    },
    get live() {
      return s.timers.realTime !== null;
    },
    now: () => s.timers.current(),
    fetch: (url, signal, progress) => {
      const request = { url, method: "GET", headers: [], body: null };
      return s.fetch
        ? s.fetch({ ...request, purpose: "content", errorBody: true }, signal, progress)
        : Promise.reject(new Error("the host fetches nothing"));
    },
    track: (task) => s.hostEvents.track(task),
    warn: (message) => s.warn(message),
    failed: (error) => s.reportUncaught(error),
  };
}
