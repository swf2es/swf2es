// A file with sound that a NetStream plays in the web element, in
// headless Chrome, with a real AudioContext: played to its end, its time
// and pictures in step with what is heard; and where the browser holds the
// sound back until a click, played on without it, the sound then heard at
// its place. So in AS3, and played to its end in ActionScript 2; in Flash's
// own codecs, and in H.264 and AAC, which the browser decodes, in an FLV and
// in MP4s with their index first and last, and one whose frames come a while
// after its index; with the FLVs' bytes given by the script; with a page that has no WebCodecs, and the colours it makes
// of H.264.
//
//   node tests/web/net-stream.ts
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { flashAssembler, script } from "../avm1-script.ts";
import { flv, flvTag } from "../flv-writer.ts";
import { aacTags, greyOf, h264Tags, type Yuv } from "../h264-writer.ts";
import { mp4, soundTrack, videoTrack } from "../mp4-writer.ts";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";
import { numbered, numberOf, videoTag } from "../stream-media.ts";
import * as w from "../swf-writer.ts";

/** ms from one picture to the next; each says its number. */
const PICTURE = 100;
/** How long the pictures and the sound of the file go on. */
const LENGTH = 3000;
/** When beeps.mp3 and beeps.aac, decoded, are loud, in ms (tests/player/sounds/README.md). */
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
const aac = new Uint8Array(readFileSync(new URL("../player/sounds/beeps.aac", import.meta.url)));
// Two of every three pictures are shown before the one decoded ahead of them, which puts all of
// them a picture later.
const LATER = PICTURE;
const h264 = h264Tags({ count: LENGTH / PICTURE, frame: PICTURE, between: 2 });
for (const [name, tags] of [
  ["step", [...pictures, ...beeps()]],
  ["h264", [...h264, ...aacTags(aac)]],
] as const) {
  writeFileSync(
    `${streams}${name}.flv`,
    flv([...tags].sort((a, b) => a.time - b.time).map(({ tag }) => tag)),
  );
}

for (const index of ["first", "last"] as const) {
  const tracks = [videoTrack(h264), soundTrack(aacTags(aac), { rate: 22050 })];
  writeFileSync(`${streams}${index}.mp4`, mp4(tracks, { index }));
}

const compile = compiler(fileURLToPath(new URL("out/net-stream/", import.meta.url)));
const scripted = (name: string): Uint8Array =>
  bare(
    compile(name, readFileSync(new URL(`scripts/${name}.as`, import.meta.url), "utf8")),
    1,
    name,
    100,
    50,
    // Older ones are told less, as ActionScript 2's here is.
    32,
  );
const as3 = scripted("StreamInStep");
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
         stream.play(_root.file);`,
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
  /** What StreamColours tells: each file's colours. */
  colours: number[][];
  events: string[];
  said: string[];
  /** The page's time the context began to run at; null if it does not. */
  ran: number | null;
}

/** Run in the page: the SWF in an element, whose sound the page listens to as it leaves. */
const setup = `
const run = { frames: [], statuses: [], colours: [], events: [], said: [], ran: null };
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
globalThis.streamStart = async (bytes, file, without) => {
  for (const name of without) {
    delete globalThis[name];
  }
  const web = await import("@swf2es/web");
  web.configure({
    logger: {
      info: (line) => {
        const [what, ...rest] = line.split(" ");
        if (what === "frame") {
          run.frames.push([performance.now(), ...rest.map(Number), loudness()]);
        } else if (what === "colours") {
          run.colours.push(rest[0].split(",").map(Number));
        } else {
          run.statuses.push([rest[0].replace("NetStream.", ""), run.frames.length]);
        }
      },
      warn: (line) => run.said.push(line),
      error: (line) => run.said.push(line),
    },
  });
  const element = document.createElement("swf2es-player");
  element.setAttribute("flashvars", "file=" + file);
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

/** Plays `swf` with files, in a page without some of the browser's classes. */
const start = (swf: Uint8Array, files: string, without: string[] = []): string =>
  `streamStart(${JSON.stringify([...swf])}, "${files}", ${JSON.stringify(without)})`;

const ended = ({ statuses }: Run) => statuses.some(([code]) => code === "Buffer.Empty");

/**
 * The time never goes back, and the picture is the one nearest to it, or was
 * since the frame before, where its first, number `from`, is shown at `first`
 * ms, and until then.
 */
function inStep({ frames }: Pick<Run, "frames">, first = 0, from = 0): void {
  // A busy machine draws few: each is looked at.
  assert.ok(frames.length >= (from > 0 ? 5 : 10), `${frames.length} frames`);
  const nearest = (seconds: number) => {
    const n = from + Math.round((seconds * 1000 - first) / PICTURE);
    return Math.max(from, Math.min(n, pictures.length - 1));
  };
  let before = 0;
  for (const [, time, blue] of frames) {
    assert.ok(time >= before, `${time} after ${before}`);
    if (time > 0) {
      const shown = numberOf(Uint8Array.of(blue));
      const due = nearest(time);
      // A busy machine's frames may lie further apart than two pictures.
      const least = Math.min(due - 1, nearest(before));
      assert.ok(shown <= due && shown >= least, `picture ${shown} at ${time}, after ${before}`);
    }

    before = time;
  }
}

/** What is heard at a frame is what the file has at the stream's time, by 80 ms, which starts at `start` ms of it. */
function heard({ frames }: Pick<Run, "frames">, from: number, start = 0): number {
  const APART = 80;
  let loud = 0;
  for (const [, seconds, , loudness] of frames) {
    const time = seconds * 1000 + start;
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

  return loud;
}

/** That, and a beep was heard in more than one frame. */
function beeped(run: Run, from: number): void {
  const loud = heard(run, from);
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
/** ActionScript 2 is told of the end's flush too; an MP4's index told the pictures' size before. */
const toldOf = (file: string, avm1: boolean): string[] =>
  codes.flatMap((code) => {
    const known = file.endsWith(".mp4") && code === "Video.DimensionChange";
    return known ? [] : avm1 && code === "Buffer.Flush" ? [code, code] : [code];
  });
for (const [name, swf, file] of [
  ["AS3", as3, "step.flv"],
  ["ActionScript 2", as2, "step.flv"],
  ["AS3", as3, "h264.flv"],
  ["ActionScript 2", as2, "h264.flv"],
  ["AS3", as3, "first.mp4"],
  ["ActionScript 2", as2, "last.mp4"],
] as const) {
  const run = await playing("no-user-gesture-required", async (evaluate) => {
    await answer(evaluate, start(swf, `/streams/${file}`));
    return until(evaluate, "the stream's end", ended);
  });
  const stopped = run.statuses.findIndex(([code]) => code === "Play.Stop");
  assert.deepEqual(
    run.statuses.map(([code]) => code),
    toldOf(file, swf === as2),
  );
  assert.deepEqual([run.events, run.said], [[], []]);
  inStep(run, file === "step.flv" ? 0 : LATER);
  beeped(run, 0);
  const [, time] = run.frames[run.statuses[stopped][1] - 1];
  assert.ok(time > 2.9 && time < 3.1, `ended at ${time}`);
  console.log(`ok NetStream: ${name} plays ${file} to its end, time and pictures as it is heard`);
}

// The same bytes given by the script: whole, and from a key frame on once some of it was played.
for (const file of ["step.flv", "h264.flv"]) {
  const first = file === "step.flv" ? 0 : LATER;
  const given = (how: string) =>
    playing("no-user-gesture-required", async (evaluate) => {
      await answer(evaluate, start(as3, `/streams/${file}&given=${how}`));
      return until(evaluate, "the end of what was given", ended);
    });
  const told = ({ statuses }: Run) => statuses.map(([code]) => code);
  const whole = await given("whole");
  const shown = "Video.DimensionChange";
  const without = (codes: string[]) => codes.filter((code) => code !== shown);
  // The first picture may be shown before the buffer is full, or after.
  assert.equal(told(whole).filter((code) => code === shown).length, 1);
  assert.deepEqual(without(told(whole)), ["Buffer.Full", "Buffer.Flush", "Buffer.Empty"]);
  assert.deepEqual([whole.events, whole.said], [[], []]);
  inStep(whole, first);
  beeped(whole, 0);

  const sought = await given("sought");
  assert.deepEqual(without(told(sought)), [
    "Buffer.Full",
    "SeekStart.Notify",
    "Seek.Notify",
    "Buffer.Full",
    "Buffer.Flush",
    "Buffer.Empty",
  ]);
  assert.deepEqual(sought.said, []);
  const { frames } = sought;
  const again = frames.findIndex(([, time], i) => i > 0 && time < frames[i - 1][1]);
  const [before, after] = [frames.slice(0, again), frames.slice(again)];
  inStep({ frames: before }, first);
  const loud = heard({ frames: before }, 0);
  // The time starts at 0 there, at the picture of 2 s.
  inStep({ frames: after }, first, 20);
  // The sound's device is opened anew, which takes it a moment.
  assert.ok(loud + heard({ frames: after }, 2200, 2000) > 0, "no beep heard");
  console.log(`ok NetStream: the bytes of ${file} play as it does, and from a key frame on`);
}

// An MP4 as a slow server sends it: its index, and a while later a key frame of half a megabyte
// and the rest. In a page as busy as this all of it is there before the stream is looked at.
const large = { width: 640, height: 480 };
const sent = mp4([
  videoTrack(
    h264Tags({
      ...{ ...large, count: LENGTH / PICTURE, frame: PICTURE },
      // Of the other pictures only the middle, which the script looks at.
      paint: (n, column, row) =>
        n % 10 === 0 || (Math.abs(column - 20) < 4 && Math.abs(row - 15) < 4) ? greyOf(n) : null,
    }),
    large,
  ),
  soundTrack(aacTags(aac), { rate: 22050 }),
]);
const index = Buffer.from(sent).indexOf("mdat") + 4;
const server = createServer((_, response) => {
  response.writeHead(200, {
    "content-type": "video/mp4",
    "content-length": sent.length,
    "access-control-allow-origin": "*",
  });
  response.write(sent.subarray(0, index));
  setTimeout(() => response.end(sent.subarray(index)), 120);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const { port } = server.address() as AddressInfo;
const late = await playing("no-user-gesture-required", async (evaluate) => {
  await answer(
    evaluate,
    `const next = requestAnimationFrame.bind(globalThis);
     globalThis.requestAnimationFrame = (run) => setTimeout(next, 200, run);`,
  );
  await answer(evaluate, start(as2, `http://127.0.0.1:${port}/large.mp4`));
  return until(evaluate, "the end of a file whose frames come late", ended);
});
server.close();
assert.deepEqual(
  late.statuses.map(([code]) => code),
  toldOf("large.mp4", true),
);
assert.deepEqual(late.said, []);
inStep(late);
console.log("ok NetStream: an MP4 plays whose frames come a while after its index");

const held = await playing("document-user-activation-required", async (evaluate, send) => {
  const [left, top] = await answer<[number, number]>(evaluate, start(as3, "/streams/step.flv"));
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
beeped(held, joined[1] * 1000 + 200);
console.log("ok NetStream: sound the browser holds joins at its place once a click lets it");

const WEBCODECS = ["VideoDecoder", "EncodedVideoChunk", "AudioDecoder", "EncodedAudioChunk"];
for (const file of ["step", "h264"]) {
  const run = await playing("no-user-gesture-required", async (evaluate) => {
    await answer(evaluate, start(as3, `/streams/${file}.flv`, WEBCODECS));
    return until(evaluate, "the stream's end", ended);
  });
  if (file === "step") {
    assert.deepEqual(run.said, []);
    inStep(run);
    beeped(run, 0);
    continue;
  }

  assert.deepEqual(
    run.statuses.map(([code]) => code),
    codes.filter((code) => code !== "Video.DimensionChange"),
  );
  assert.equal(run.said.length, 2, run.said.join("\n"));
  assert.match(
    run.said.join("\n"),
    /H\.264, and its pictures are not shown: there is no WebCodecs/,
  );
  assert.match(run.said.join("\n"), /AAC, and its sound is not heard: there is no WebCodecs/);
  assert.ok(run.frames.every(([, , blue, loudness]) => blue === 0 && loudness === 0));
  const [stopped] = run.statuses.filter(([code]) => code === "Play.Stop");
  const [, time] = run.frames[stopped[1] - 1];
  assert.ok(time > 2.9 && time < 3.1, `ended at ${time}`);
}

console.log(
  "ok NetStream: a page without WebCodecs plays H.264 and AAC unseen and unheard, and the rest",
);

/** How much of red and of blue is in Y. */
const WEIGHTS = { 709: [0.2126, 0.0722], 601: [0.299, 0.114] } as const;
const COLOURS = [0xffffff, 0x000000, 0xff0000, 0x00ff00, 0x0000ff, 0xe0ac69, 0x336699, 0x808080];
const channels = (rgb: number) => [rgb >> 16, (rgb >> 8) & 255, rgb & 255];

/**
 * What a file says of its colours, how Flash Player 32 turns them into RGB,
 * to 2.5, and how far from that a browser may be: Chrome's software cannot
 * weigh blue by as much as BT.709 does, and has 242 for its 255.
 */
const FILES = [
  { name: "none", told: {}, by: 709, full: false, apart: 15 },
  { name: "bt709", told: { matrix: 1 }, by: 709, full: false, apart: 15 },
  { name: "bt601", told: { matrix: 6 }, by: 601, full: false, apart: 4 },
  { name: "bt601-full", told: { matrix: 6, full: true }, by: 601, full: true, apart: 4 },
] as const;
const coded = FILES.map(({ name, told, by, full }) => {
  const [red, blue] = WEIGHTS[by];
  const [black, bright, wide] = full ? [0, 255, 255] : [16, 219, 224];
  const yuv = COLOURS.map((rgb): Yuv => {
    const [r, g, b] = channels(rgb).map((channel) => channel / 255);
    const y = red * r + (1 - red - blue) * g + blue * b;
    const chroma = [(b - y) / (2 - 2 * blue), (r - y) / (2 - 2 * red)];
    const [u, v] = chroma.map((c) => Math.max(0, Math.min(255, Math.round(128 + wide * c))));
    return [Math.round(black + bright * y), u, v];
  });
  const paint = (_: number, column: number) => yuv[column];
  const tags = h264Tags({
    width: COLOURS.length * 16,
    height: 16,
    count: 2,
    key: 1,
    paint,
    ...told,
  });
  writeFileSync(`${streams}${name}.flv`, flv(tags.map(({ tag }) => tag)));
  return `${name}.flv`;
});
const { colours } = await playing("no-user-gesture-required", async (evaluate) => {
  await answer(evaluate, start(scripted("StreamColours"), coded.join()));
  return until(evaluate, "the colours", (run) => run.colours.length === FILES.length);
});
FILES.forEach(({ name, apart }, i) => {
  colours[i].forEach((got, k) => {
    const wanted = channels(COLOURS[k]);
    const by = Math.max(...channels(got).map((channel, c) => Math.abs(channel - wanted[c])));
    assert.ok(by <= apart, `${name}: ${got.toString(16)} for ${COLOURS[k].toString(16)}`);
  });
});
console.log("ok NetStream: H.264's colours are by the matrix that Flash takes");
