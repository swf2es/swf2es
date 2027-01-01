// A script of ActionScript 1 or 2 with NetStreams, played in node through the
// whole player stepped by hand, a frame each 50 ms, and what it traced.
import type { FetchRequest } from "../../../../packages/player/dist/hosts.js";
import type { AudioHost } from "../../../../packages/player/dist/media/audio.js";
import type { MediaCodecs } from "../../../../packages/player/dist/media/codecs.js";
import { loadDecoders } from "../../../../packages/player/dist/media/embedded-video.js";
import { flv, flvTag } from "../../../flv-writer.ts";
import { numbered, scriptTag, streamFile, videoTag } from "../../../stream-media.ts";
import * as w from "../../../swf-writer.ts";
import { CODED, CODED_MP4 } from "../media/stream/late-codecs.ts";
import { actions, files, type Played, playSwf, take } from "./network.ts";

// Loaded once for all: a stream then waits for it no longer than for its file.
await loadDecoders();

const cue = (time: number, name: string, ...values: Parameters<typeof scriptTag>[1][]) => ({
  time,
  tag: scriptTag(time, name, ...values),
});

/** What a stream may ask for. */
export const FILES: Record<string, Uint8Array> = {
  "both.flv": streamFile({ video: 1000, sound: 1100 }),
  "video.flv": streamFile({ video: 1000 }),
  "sound.flv": streamFile({ sound: 1000 }),
  "long.flv": streamFile({ video: 9000, sound: 9000, width: 32, height: 16 }),
  "cues.flv": streamFile({
    video: 500,
    more: [
      cue(100, "onCuePoint", { name: "a", time: 0.1, parameters: { b: 1 } }),
      cue(200, "onFoo", 1, "two", null, true),
      cue(200, "onStatus", { code: "no" }),
      cue(200, "close"),
    ],
  }),
  "screen.flv": flv([0, 100, 200].map((time) => videoTag(time, new Uint8Array(9), { codec: 3 }))),
  "coded.flv": CODED,
  "coded.mp4": CODED_MP4,
  "broken.flv": flv([
    // A number, then an object whose second value is cut.
    flvTag(18, [
      ...[2, 0, 5, ...new TextEncoder().encode("onOdd")],
      ...[0, 0x40, 0x14, 0, 0, 0, 0, 0, 0],
      ...[3, 0, 1, 97, 0, 1, 2],
    ]),
    videoTag(0, numbered(1)),
  ]),
  "page.html": new TextEncoder().encode("<html>Not here</html>"),
};

/** Functions the scripts tell with: `open` a stream on a connection of its own, `told` what a value has. */
export const HEAD = `
function told(o) {
  if (typeof o != "object") { return o; }
  var s = "";
  for (var k in o) { s += (s == "" ? "" : ",") + k + ":" + told(o[k]); }
  return "{" + s + "}";
}
function short(info) { return info.code.substr(10); }
function hear(ns, who) {
  ns.onStatus = function(info) { trace(who + short(info) + (info.level == "error" ? " error" : "")); };
  ns.onMetaData = function(info) { trace(who + "meta " + info.width); };
  return ns;
}
function connect() { var c = new NetConnection(); c.connect(null); return c; }
nc = connect();
function open(who) { return hear(new NetStream(nc), who); }
`;

interface Options {
  version?: number;
  audio?: AudioHost | null;
  codecs?: MediaCodecs | null;
  placed?: Uint8Array[];
  /** SWFs beside the streams' files. */
  swfs?: Record<string, Uint8Array>;
  asked?: FetchRequest[];
}

export interface Run extends Played {
  /** `frames` more, what comes from the network there before each. */
  tick(frames: number): Promise<Run>;
}

/** Plays `source` after HEAD. */
export async function run(
  source: string,
  { version = 8, audio = null, codecs = null, placed = [], swfs = {}, asked = [] }: Options = {},
): Promise<Run> {
  const swf = w.swf({
    version,
    width: 200,
    height: 100,
    frameRate: 20,
    frameCount: 1,
    tags: [...placed, actions(HEAD + source, version), w.showFrame(), w.end()],
  });
  const fetch = files({ ...FILES, ...swfs }, asked);
  const played = await playSwf(swf, { audio, codecs, fetch, url: "http://example.test/app.swf" });
  const tick = async (frames: number) => {
    for (let i = 0; i < frames; i++) {
      await played.avm1.settled();
      played.player.tick();
    }

    return played as Run;
  };
  return Object.assign(played, { tick });
}

/** What `source` traced in `frames`, the player gone after. */
export async function trace(source: string, frames: number, options?: Options): Promise<string[]> {
  const played = await run(source, options);
  await played.tick(frames);
  const lines = take(played);
  played.player.destroy();
  return lines;
}

/** A device that logs the volume and pan of its streams, and their stops. */
export function device(): { audio: AudioHost; log: string[]; take(): string[] } {
  const log: string[] = [];
  let count = 0;
  const audio: AudioHost = {
    decode: () => Promise.reject(new Error("not a stream")),
    stream({ volume, leftToLeft, rightToRight }) {
      const n = ++count;
      const round = (x: number) => Math.round(x * 100) / 100;
      const show = (volume: number, left: number, right: number) =>
        log.push(`${n}: ${round(volume)} ${round(left)} ${round(right)}`);
      show(volume, leftToLeft, rightToRight);
      return {
        positionMs: 0,
        append: () => {},
        finish: () => {},
        stop: () => log.push(`${n} stops`),
        setMix: (mix) => show(mix.volume, mix.leftToLeft, mix.rightToRight),
      };
    },
  };
  return { audio, log, take: () => log.splice(0).filter((line, i, all) => line !== all[i - 1]) };
}
