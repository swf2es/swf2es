import { avm2 } from "@swf2es/runtime";
import { CONTENT, type VideoObject } from "../../../display/display.js";
import { attachCamera } from "../../../media/camera.js";
import { attachStream } from "../../../media/stream/streams.js";
import type { Scripting } from "../../../scripting.js";
import { streamOf } from "../net/NetStream.js";

type Value = avm2.Value;

export function videoNatives(s: Scripting): avm2.Natives {
  const natives: avm2.Natives = {};

  class VideoNatives {
    declare $display: VideoObject;
    declare $deblocking: number | undefined;

    /**
     * Ints, as the constructor takes them: a negative one is RangeError
     * 2006, a 0 either way the default 320 by 240. A timeline's video
     * keeps its stream's box, whatever a class bound to it passes on.
     */
    "flash.media:Video::ctor"(width: Value, height: Value): void {
      const w = s.rt.toInt(width);
      const h = s.rt.toInt(height);
      if (w < 0 || h < 0) {
        throw s.rt.error("RangeError", 2006);
      }

      if (w > 0 && h > 0 && !this.$display.character) {
        this.$display.boxWidth = w;
        this.$display.boxHeight = h;
        // A script may have put it in a container, and measured that, before it called super.
        this.$display.invalidate(CONTENT);
      }
    }

    get videoWidth(): number {
      return this.$display.source?.width ?? 0;
    }

    get videoHeight(): number {
      return this.$display.source?.height ?? 0;
    }

    get deblocking(): number {
      const stream = this.$display.character;
      return stream?.type === "video" ? stream.deblocking : (this.$deblocking ?? 0);
    }

    set deblocking(v: Value) {
      const value = s.rt.toInt(v);
      const stream = this.$display.character;
      if (stream?.type === "video") {
        // The stream's, for all its videos, and for the frames they show from now on.
        stream.deblocking = Math.max(0, Math.min(7, value));
      } else {
        this.$deblocking = value;
      }
    }

    get smoothing(): boolean {
      return this.$display.smoothing;
    }

    set smoothing(v: Value) {
      this.$display.smoothing = !!v;
      this.$display.pixelsChanged(false);
    }

    attachNetStream(stream: Value): void {
      const before = this.$display.attached;
      attachCamera(this.$display, null);
      const object = (stream ?? null) as avm2.AsObject | null;
      const source = (object && streamOf(object)?.source) || null;
      // A camera taken off leaves its last picture; a stream none.
      if (source || this.$display.attached === before) {
        attachStream(this.$display, source, source && object);
      }
    }

    attachCamera(camera: Value): void {
      attachCamera(this.$display, camera);
    }

    clear(): void {
      this.$display.clear();
    }
  }

  avm2.registerNativeClass(natives, "flash.media::Video", VideoNatives);
  return natives;
}
