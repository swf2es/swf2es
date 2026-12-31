import assert from "node:assert/strict";
import { test } from "node:test";
import { VideoObject } from "../../../../../packages/player/dist/display/display.js";
import type { Library } from "../../../../../packages/player/dist/display/timeline.js";
import type { NetStream } from "../../../../../packages/player/dist/media/stream/stream.js";
import { attachStream, Streams } from "../../../../../packages/player/dist/media/stream/streams.js";
import { VideoSource } from "../../../../../packages/player/dist/media/video.js";

/** A stream that says when it is looked at, and rests after `looks`, `holding` a decoder or not. */
function fake(
  name: string,
  log: string[],
  looks = Number.POSITIVE_INFINITY,
  { on = () => {}, holding = false } = {},
) {
  return {
    holding,
    get resting() {
      return looks <= 0;
    },
    look(now: number) {
      looks--;
      log.push(`${name} at ${now}`);
      on();
    },
    end: () => log.push(`${name} ends`),
  } as unknown as NetStream;
}

test("streams are looked at while they do not rest, and end with the SWF that made them", () => {
  const log: string[] = [];
  const streams = new Streams();
  streams.look(() => assert.fail("no clock is asked where there is no stream"));

  const [one, two] = [{}, {}] as Library[];
  streams.wake(fake("a", log), one);
  const b = fake("b", log, 1);
  streams.wake(b, two);
  // Its look unloads the first SWF, and with it the stream after it.
  streams.wake(fake("c", log, 2, { on: () => log.length > 4 && streams.end(one) }), two);
  streams.wake(fake("d", log), one);
  streams.look(() => 1);
  assert.deepEqual(log.splice(0), ["a at 1", "b at 1", "c at 1", "d at 1"]);
  log.push("", "", "");
  streams.look(() => 2);
  assert.deepEqual(log.splice(0), ["", "", "", "a at 2", "c at 2", "a ends", "d ends"]);
  streams.look(() => 3);
  assert.deepEqual(log.splice(0), []);
  streams.wake(b, two);
  streams.end(null);
  assert.deepEqual(log.splice(0), ["b ends"]);

  // One that rests is looked at no more, and ends too if it holds something.
  streams.wake(fake("held", log, 1, { holding: true }), one);
  streams.wake(fake("free", log, 1), one);
  streams.look(() => 4);
  streams.look(() => 5);
  streams.end(one);
  streams.end(null);
  assert.deepEqual(log.splice(0), ["held at 4", "free at 4", "held ends"]);
});

test("a stream shows in the Video it was attached to last", () => {
  const source = new VideoSource();
  const [first, second] = [new VideoObject(), new VideoObject()];
  attachStream(first, source);
  attachStream(first, source);
  assert.equal(first.source, source);
  attachStream(second, source);
  assert.deepEqual([first.source, second.source === source], [null, true]);
  attachStream(second, null);
  assert.equal(second.source, null);
});
