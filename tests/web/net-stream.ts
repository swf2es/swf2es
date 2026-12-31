// A FLV file with sound that a NetStream plays in the web element, in
// headless Chrome, with a real AudioContext: played to its end, its time
// and pictures in step with what is heard; and where the browser holds the
// sound back until a click, played on without it, the sound then heard at
// its place. So in AS3, and played to its end in ActionScript 2.
//
//   node tests/web/net-stream.ts
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { flashAssembler, script } from "../avm1-script.ts";
import { flv, flvTag } from "../flv-writer.ts";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";
import { numbered, numberOf, videoTag } from "../stream-media.ts";
import * as w from "../swf-writer.ts";

/** ms from one picture to the next; each says its number. */
const PICTURE = 100;
/** How long the pictures and the sound of the file go on. */
const LENGTH = 3000;
/** When beeps.mp3, decoded, is loud, in ms (tests/player/sounds/README.md). */
const BEEPS = [
  [800, 1100],
  [1800, 2100],
  [2800, 3050],
];

/** beeps.mp3's frames: 16 kbit/s at 22.05 kHz, MPEG-2's 576 samples each. */
function beeps(): { time: number; tag: Uint8Array }[] {
  const mp3 = new Uint8Array(readFileSync(new URL("../player/sounds/beeps.mp3", import.meta.url)));
  const tags = [];
  for (let at = 0, n = 0; at < mp3.length; n++) {
    const length = Math.floor((72 * 16000) / 22050) + ((mp3[at + 2] >> 1) & 1);
    const time = Math.floor((n * 576_000) / 22050);
    // MP3, at 22 kHz, of 16 bits, mono.
    tags.push({ time, tag: flvTag(8, [0x2a, ...mp3.subarray(at, at + length)], { time }) });
    at += length;
  }

  return tags;
}

const pictures = Array.from({ length: LENGTH / PICTURE }, (_, n) => {
  const [time, key] = [n * PICTURE, n % 10 === 0];
  return { time, tag: videoTag(time, numbered(n, { key }), { key }) };
});
const streams = fileURLToPath(new URL("out/net-stream/streams/", import.meta.url));
mkdirSync(streams, { recursive: true });
writeFileSync(
  `${streams}step.flv`,
  flv([...pictures, ...beeps()].sort((a, b) => a.time - b.time).map(({ tag }) => tag)),
);

const abc = compiler(fileURLToPath(new URL("out/net-stream/", import.meta.url)))(
  "StreamInStep",
  readFileSync(new URL("scripts/StreamInStep.as", import.meta.url), "utf8"),
);
const as3 = bare(abc, 1, "StreamInStep");
/** The same as scripts/StreamInStep.as in ActionScript 2. */
const as2 = w.swf({
  version: 8,
  width: 16,
  height: 16,
  frameRate: 24,
  frameCount: 1,
  tags: [
    w.videoStream(1, 16, 16),
    w.place({ depth: 1, character: 1, name: "video" }),
    w.doAction([
      ...script(
        `var connection = new NetConnection(); connection.connect(null);
         var stream = new NetStream(connection);
         stream.onStatus = function(info) { trace("status " + info.code); };
         video.attachVideo(stream);
         var shown = new flash.display.BitmapData(16, 16, false, 0);
         onEnterFrame = function() {
           shown.draw(_root);
           trace("frame " + stream.time + " " + (shown.getPixel(8, 8) & 255));
         };
         stream.play("/streams/step.flv");`,
        8,
      )(flashAssembler())
        .end()
        .bytes(),
    ]),
    w.showFrame(),
    w.end(),
  ],
});

/** A frame of the SWF: the page's time, the stream's, the picture's blue, and the loudness then. */
type Frame = [now: number, time: number, blue: number, loudness: number];

interface Run {
  frames: Frame[];
  /** The stream's NetStatusEvents, each with the frames before it. */
  statuses: [string, number][];
  events: string[];
  said: string[];
  /** The page's time the context began to run at; null if it does not. */
  ran: number | null;
}

/** Run in the page: the SWF in an element, whose sound the page listens to as it leaves. */
const setup = `
const run = { frames: [], statuses: [], events: [], said: [], ran: null };
let analyser = null;
const connect = AudioNode.prototype.connect;
AudioNode.prototype.connect = function (to, ...rest) {
  if (to === this.context.destination && !analyser) {
    analyser = new AnalyserNode(this.context, { fftSize: 1024 });
    const ran = () => {
      if (this.context.state === "running") run.ran ??= performance.now();
    };
    ran();
    this.context.addEventListener("statechange", ran);
  }
  if (to === this.context.destination) connect.call(this, analyser);
  return connect.call(this, to, ...rest);
};
const samples = new Float32Array(1024);
const loudness = () => {
  analyser?.getFloatTimeDomainData(samples);
  return samples.reduce((loudest, sample) => Math.max(loudest, Math.abs(sample)), 0);
};
globalThis.streamRun = run;
globalThis.streamStart = async (bytes) => {
  const web = await import("@swf2es/web");
  web.configure({
    logger: {
      info: (line) => {
        const [what, ...rest] = line.split(" ");
        if (what === "frame") {
          run.frames.push([performance.now(), ...rest.map(Number), loudness()]);
        } else {
          run.statuses.push([rest[0].replace("NetStream.", ""), run.frames.length]);
        }
      },
      warn: (line) => run.said.push(line),
      error: (line) => run.said.push(line),
    },
  });
  const element = document.createElement("swf2es-player");
  for (const type of ["audioblocked", "audiounblocked"]) {
    element.addEventListener(type, () => run.events.push(type));
  }
  document.body.prepend(element);
  await element.load(Uint8Array.from(bytes));
  const { left, top } = element.getBoundingClientRect();
  return [left, top];
};
true`;

type PageRun = Parameters<typeof withPage<Run>>[1];
type Evaluate = Parameters<PageRun>[0];

async function answer<T>(evaluate: Evaluate, expression: string): Promise<T> {
  const { value, exception } = await evaluate<T>(expression);
  assert.equal(exception, null, exception ?? undefined);
  return value as T;
}

async function until(evaluate: Evaluate, what: string, test: (run: Run) => boolean): Promise<Run> {
  const start = Date.now();
  while (true) {
    const run = await answer<Run>(evaluate, "streamRun");
    if (test(run)) {
      return run;
    }

    assert.ok(Date.now() - start < 20_000, `${what}: ${JSON.stringify(run)}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

const playing = (policy: string, run: PageRun) =>
  withPage(
    "runSwf",
    async (...page) => {
      await answer(page[0], setup);
      return run(...page);
    },
    false,
    { args: [`--autoplay-policy=${policy}`], mounts: [["/streams/", streams]] },
  );

const start = (swf: Uint8Array): string => `streamStart(${JSON.stringify([...swf])})`;

const ended = ({ statuses }: Run) => statuses.some(([code]) => code === "Buffer.Empty");

/** The time never goes back, and the picture is the one nearest to it, or was until this frame. */
function inStep({ frames }: Run): void {
  // A busy machine draws few: each is looked at.
  assert.ok(frames.length >= 10, `${frames.length} frames`);
  let before = 0;
  for (const [, time, blue] of frames) {
    assert.ok(time >= before, `${time} after ${before}`);
    before = time;
    if (time > 0) {
      const shown = numberOf(Uint8Array.of(blue));
      const due = Math.min(Math.round((time * 1000) / PICTURE), pictures.length - 1);
      assert.ok(shown === due || shown === due - 1, `picture ${shown} at ${time}`);
    }
  }
}

/** What is heard at a frame is what the file has at the stream's time, by 80 ms. */
function heard({ frames }: Run, from: number): void {
  const APART = 80;
  let loud = 0;
  for (const [, seconds, , loudness] of frames) {
    const time = seconds * 1000;
    if (time < from || time > LENGTH) {
      continue;
    }

    if (BEEPS.some(([start, end]) => time > start + APART && time < end - APART)) {
      assert.ok(loudness > 0.1, `nothing heard at ${time}`);
      loud++;
    } else if (BEEPS.every(([start, end]) => time < start - APART || time > end + APART)) {
      assert.ok(loudness < 0.01, `${loudness} heard at ${time}`);
    }
  }

  assert.ok(loud > 1, `a beep heard at ${loud} frames`);
}

const codes = [
  "Play.Start",
  "Buffer.Full",
  "Video.DimensionChange",
  "Buffer.Flush",
  "Play.Stop",
  "Buffer.Empty",
];
for (const [name, swf] of [
  ["AS3", as3],
  ["ActionScript 2", as2],
] as const) {
  const run = await playing("no-user-gesture-required", async (evaluate) => {
    await answer(evaluate, start(swf));
    return until(evaluate, "the stream's end", ended);
  });
  const stopped = run.statuses.findIndex(([code]) => code === "Play.Stop");
  // ActionScript 2 is told of the end's flush too.
  assert.deepEqual(
    run.statuses.map(([code]) => code),
    swf === as3 ? codes : [...codes.slice(0, 3), "Buffer.Flush", ...codes.slice(3)],
  );
  assert.deepEqual([run.events, run.said], [[], []]);
  inStep(run);
  heard(run, 0);
  const [, time] = run.frames[run.statuses[stopped][1] - 1];
  assert.ok(time > 2.9 && time < 3.1, `ended at ${time}`);
  console.log(`ok NetStream: ${name} plays a file to its end, time and pictures as it is heard`);
}

const held = await playing("document-user-activation-required", async (evaluate, send) => {
  const [left, top] = await answer<[number, number]>(evaluate, start(as3));
  const blocked = await until(evaluate, "the sound held", (r) =>
    r.frames.some(([, time]) => time > 1.2),
  );
  assert.deepEqual([blocked.events, blocked.ran], [["audioblocked"], null]);
  const at = { x: left + 5, y: top + 5, button: "left", clickCount: 1 };
  await send("Input.dispatchMouseEvent", { ...at, type: "mousePressed" });
  await send("Input.dispatchMouseEvent", { ...at, type: "mouseReleased" });
  return until(evaluate, "the stream's end", ended);
});
assert.deepEqual(held.events, ["audioblocked", "audiounblocked"]);
assert.deepEqual(
  held.statuses.map(([code]) => code),
  codes,
);
inStep(held);
const joined = held.frames.find(([now]) => now > (held.ran as number));
assert.ok(joined && joined[1] < 1.7, `let go at ${joined?.[1]}`);
// The device takes a moment to open.
heard(held, joined[1] * 1000 + 200);
console.log("ok NetStream: sound the browser holds joins at its place once a click lets it");
