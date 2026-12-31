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
  let now = 0;
  const errors: string[] = [];
  const streams = new Streams(
    () => now || assert.fail("no clock is asked where there is no stream"),
    (error) => errors.push((error as Error).message),
  );
  const look = (at: number) => {
    now = at;
    streams.look();
  };
  look(0);

  const [one, two] = [{}, {}] as Library[];
  streams.wake(fake("a", log), one);
  const b = fake("b", log, 1);
  streams.wake(b, two);
  // Its look unloads the first SWF, and with it the stream after it.
  streams.wake(fake("c", log, 2, { on: () => log.length > 4 && streams.end(one) }), two);
  streams.wake(fake("d", log), one);
  look(1);
  assert.deepEqual(log.splice(0), ["a at 1", "b at 1", "c at 1", "d at 1"]);
  log.push("", "", "");
  look(2);
  assert.deepEqual(log.splice(0), ["", "", "", "a at 2", "c at 2", "a ends", "d ends"]);
  look(3);
  assert.deepEqual(log.splice(0), []);
  streams.wake(b, two);
  streams.end(null);
  assert.deepEqual(log.splice(0), ["b ends"]);

  // One that rests is looked at no more, and ends too if it holds something.
  streams.wake(fake("held", log, 1, { holding: true }), one);
  streams.wake(fake("free", log, 1), one);
  look(4);
  look(5);
  streams.end(one);
  streams.end(null);
  assert.deepEqual(log.splice(0), ["held at 4", "free at 4", "held ends"]);

  // An error of one is told, and costs the others nothing.
  const broken = () => {
    throw new Error("broken");
  };
  streams.wake(fake("bad", log, 2, { on: broken }), one);
  streams.wake(fake("good", log), one);
  look(6);
  look(7);
  look(8);
  assert.deepEqual(log, ["bad at 6", "good at 6", "bad at 7", "good at 7", "good at 8"]);
  assert.deepEqual(errors, ["broken", "broken"]);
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
