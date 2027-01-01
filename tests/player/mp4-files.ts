// The MP4s that the cases "streamed-mp4-files" play: each with something
// else that onMetaData tells, or a reason not to play. A picture is a few
// bytes of H.264 that every decoder takes (h264-writer.ts).
import { readFileSync } from "node:fs";
import { aacTags, h264Tags } from "../h264-writer.ts";
import {
  amf0,
  box,
  fullBox,
  mp4,
  soundTrack,
  type Track,
  textSample,
  tx3g,
  u32,
  uuidBox,
  videoTrack,
  XMP,
} from "../mp4-writer.ts";
import { scriptTag } from "../stream-media.ts";

const text = (value: string): number[] => [...new TextEncoder().encode(value)];
const item = (name: string, kind: number, data: readonly number[]): Uint8Array =>
  box(name, box("data", u32(kind, 0), data));
/** One of 3GPP's boxes of text, in Finnish. */
const noted = (name: string, value: string): Uint8Array =>
  fullBox(name, 0, 0, [0x1a, 0x6e], text(value), [0]);

const size = { width: 64, height: 48 };
/** `count` pictures of a tenth of a second, a key frame each second. */
const pictures = (count: number, more: Partial<Track> = {}): Track =>
  videoTrack(h264Tags({ ...size, count, frame: 100, key: 10 }), { ...size, ...more });
/** The same at 30,000 / 1,001 a second, a key frame each fifth. */
const broadcast = (count: number): Track => {
  const track = pictures(count, { scale: 30000 });
  const samples = track.samples.map((sample) => ({ ...sample, length: 1001, shift: 0 }));
  return { ...track, samples };
};
const aac = aacTags(new Uint8Array(readFileSync(new URL("sounds/beeps.aac", import.meta.url))));
const sound = (more: Partial<Track> = {}): Track => soundTrack(aac, { rate: 22050, ...more });
const texts = (...values: string[]): Track => ({
  scale: 1000,
  entries: [tx3g()],
  samples: values.map((value) => ({ data: textSample(value), length: 300 })),
});

const foreign: Track = {
  ...{ scale: 1000, entries: [box("hvc1", new Uint8Array(78))] },
  samples: pictures(3).samples,
};

const ONE = 0x10000;
/** By a quarter to the right. */
const TURNED = [0, ONE, 0, -ONE, 0, 0, 48 * ONE, 0, 0x40000000];

const whole = mp4([pictures(12), sound({ language: "fin" })]);

export const mp4Files: Record<string, Uint8Array> = {
  "all.mp4": mp4(
    [
      broadcast(24),
      sound({ language: "fin" }),
      texts("One", "", "Kolme \u00e4\u20ac"),
      {
        scale: 1000,
        entries: [amf0()],
        samples: [
          { data: new Uint8Array(0), length: 400 },
          { data: scriptTag(0, "onFoo", 1, "two").subarray(11), length: 400 },
        ],
      },
    ],
    {
      before: [uuidBox(XMP, text("<x:xmpmeta/>"))],
      more: [
        box(
          "udta",
          fullBox(
            ...(["meta", 0, 0] as const),
            fullBox("hdlr", 0, 0, u32(0), text("mdirappl"), u32(0, 0), [0]),
            box(
              "ilst",
              item("\xa9nam", 1, text("A title")),
              item("\xa9ART", 1, text("An artist")),
              item("trkn", 0, [0, 0, 0, 3, 0, 9, 0, 0]),
              item("tmpo", 21, [0, 120]),
              item("cpil", 21, [1]),
              item("covr", 14, [1, 2, 3]),
            ),
          ),
          noted("titl", "Nimi"),
          noted("auth", "Tekij\u00e4"),
        ),
      ],
    },
  ),
  "turned.mp4": mp4([pictures(12, { matrix: TURNED })]),
  "sound.mp4": mp4([sound()], { index: "last" }),
  "second.mp4": mp4([foreign, pictures(12), pictures(5, { scale: 600 })]),
  "broken.mp4": whole.slice(0, 400),
  "text.mp4": mp4([texts("Alone", "in a file")]),
  "foreign.mp4": mp4([foreign]),
  "seek.mp4": mp4([pictures(30)]),
};
