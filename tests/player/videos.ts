// The tests' video streams (videos/README.md), and the tags that put one in a SWF.
import { readFileSync } from "node:fs";
import * as w from "../swf-writer.ts";

export interface VideoFile {
  /** DefineVideoStream's codec: 2 is Sorenson H.263, 4 VP6 and 5 VP6 with alpha. */
  codec: number;
  frames: Uint8Array[];
}

/** videos/<name>.vid: its codec in a byte, then each frame's length in four and the frame. */
export function videoFile(name: string): VideoFile {
  const bytes = new Uint8Array(readFileSync(new URL(`./videos/${name}.vid`, import.meta.url)));
  const view = new DataView(bytes.buffer);
  const frames: Uint8Array[] = [];
  for (let at = 1; at < bytes.length; ) {
    const length = view.getUint32(at, true);
    frames.push(bytes.slice(at + 4, at + 4 + length));
    at += 4 + length;
  }

  return { codec: bytes[0], frames };
}

/** A DefineVideoStream `id` of a box of `width` by `height`, and a VideoFrame for each frame. */
export function videoTags(
  id: number,
  { codec, frames }: VideoFile,
  width: number,
  height: number,
  flags = 0,
): Uint8Array[] {
  return [
    w.videoStream(id, width, height, flags, codec, frames.length),
    ...frames.map((frame, i) => w.videoFrame(id, i, frame)),
  ];
}

/** A sprite `id` that shows the frames `ratios` of video `video`, one for each of its own; "v" is the video. */
export function videoClip(id: number, video: number, ratios: number[]): Uint8Array {
  return w.sprite(id, ratios.length, [
    ...ratios.flatMap((ratio, i) => [
      i === 0
        ? w.place({ depth: 1, character: video, ratio, name: "v" })
        : w.place({ depth: 1, move: true, ratio }),
      w.showFrame(),
    ]),
    w.end(),
  ]);
}

/** A Sorenson key frame that says it is 65520 by 65520 pixels, more than the decoders' memory can be. */
export function giantFrame(): Uint8Array {
  const [first] = videoFile("sorenson").frames;
  const fields = new w.BitWriter()
    .ub(17, 1)
    .ub(5, 0)
    .ub(8, 0)
    // The size in 16 bits each way.
    .ub(3, 1)
    .ub(16, 65520)
    .ub(16, 65520)
    // A key frame, not deblocked, its quantizer, and nothing extra.
    .ub(2, 0)
    .ub(1, 0)
    .ub(5, 4)
    .ub(1, 0)
    .done();
  const frame = new Uint8Array(fields.length + first.length);
  frame.set(fields);
  frame.set(first, fields.length);
  return frame;
}
