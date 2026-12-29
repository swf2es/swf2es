// flash.media.Video's natives, called as its class does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Container, VideoObject } from "../../../../../../packages/player/dist/display/display.js";
import { extentThrough } from "../../../../../../packages/player/dist/display/reported-bounds.js";
import { videoNatives } from "../../../../../../packages/player/dist/playerglobal/flash/media/Video.js";
import type { Scripting } from "../../../../../../packages/player/dist/scripting.js";

test("a container measured before a Video in it is constructed has the constructed one's size after", () => {
  // A subclass that puts itself on a list before super(50, 60); Flash lists it only after.
  const scripting = { rt: { toInt: Number } } as unknown as Scripting;
  const construct = videoNatives(scripting)["flash.media::Video#flash.media:Video::ctor"](
    scripting.rt,
  );
  const video = new VideoObject();
  const holder = new Container();
  const outer = new Container();
  outer.addChildAt(holder, 0);
  holder.addChildAt(video, 0);
  const size = (d: Container) =>
    [true, false].map((horizontal) => extentThrough(d, d.matrix, horizontal) / 20);

  assert.deepEqual(
    [size(holder), size(outer)],
    [
      [320, 240],
      [320, 240],
    ],
  );
  construct.call({ $display: video }, 50, 60);
  assert.deepEqual(
    [size(holder), size(outer)],
    [
      [50, 60],
      [50, 60],
    ],
  );
});
