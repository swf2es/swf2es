// A decoder's VideoFrame as a picture the player shows. The browser has few
// of them for a decoder, which stands still until they are closed: one is
// kept only while its picture is the newest of a stream that plays. What is
// kept for longer is a canvas's copy.
import type { DecodedPicture, VideoPicture } from "../video.js";

/** A picture a decoder gave, let go of once another is shown. */
export interface Decoded {
  readonly picture: VideoPicture | DecodedPicture;
  /** The same picture without what the decoder needs back; null where that is `picture` itself. */
  still(): VideoPicture | null;
  close(): void;
}

/** The most pixels either way that a frame is stretched to, as many as an embedded video's may have. */
const LARGEST = 4096;

/** The size `frame` is shown at: its pixels' shape has a part in it, as in Flash, but not where that makes a giant of it. */
function shownSize(frame: VideoFrame): { width: number; height: number } {
  const { displayWidth: width, displayHeight: height, visibleRect } = frame;
  const own = visibleRect ?? { width, height };
  const most = Math.max(LARGEST, own.width, own.height);
  return Math.max(width, height) > most ? own : { width, height };
}

/** Whether a frame can be drawn on the CPU at once, as a page's can: else its pixels are copied as it comes. */
export const drawsFrames = (): boolean => typeof OffscreenCanvas !== "undefined";

/** Frames as pictures the GPU takes as they are, and the CPU by a canvas. */
export class FramePictures {
  /** Where frames are read, made as a script first draws one. */
  private reader: OffscreenCanvasRenderingContext2D | null = null;

  /** `frame` with the size it is shown at; where that is not what the GPU would make of it, a copy. */
  of(frame: VideoFrame): Decoded {
    const { width, height } = shownSize(frame);
    const still = () => canvasPicture(drawn(null, frame, width, height));
    if (width !== frame.displayWidth || height !== frame.displayHeight) {
      try {
        return { picture: still(), still: () => null, close: () => {} };
      } finally {
        frame.close();
      }
    }

    return {
      picture: {
        width,
        height,
        image: frame,
        opaque: true,
        retain: still,
        readPixels: () => {
          this.reader = drawn(this.reader, frame, width, height);
          return this.reader.getImageData(0, 0, width, height).data;
        },
      },
      still,
      close: () => frame.close(),
    };
  }
}

/** `frame` drawn at `width` by `height`, into `context`'s canvas where there is one. */
function drawn(
  context: OffscreenCanvasRenderingContext2D | null,
  frame: VideoFrame,
  width: number,
  height: number,
): OffscreenCanvasRenderingContext2D {
  const to =
    context ?? new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
  if (!to) {
    throw new Error("A video's frame needs a 2D canvas");
  }

  const { canvas } = to;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  to.drawImage(frame, 0, 0, width, height);
  return to;
}

function canvasPicture(context: OffscreenCanvasRenderingContext2D): VideoPicture {
  const { canvas } = context;
  const { width, height } = canvas;
  return {
    width,
    height,
    image: canvas,
    opaque: true,
    retain: () => {
      const copy = new OffscreenCanvas(width, height).getContext("2d", {
        willReadFrequently: true,
      }) as OffscreenCanvasRenderingContext2D;
      copy.drawImage(canvas, 0, 0);
      return canvasPicture(copy);
    },
    readPixels: () => context.getImageData(0, 0, width, height).data,
  };
}

/** `frame`'s pixels where there is no canvas, as in node, and the frame closed. */
export async function copied(frame: VideoFrame): Promise<Decoded> {
  try {
    const { width, height } = frame.visibleRect ?? {
      width: frame.codedWidth,
      height: frame.codedHeight,
    };
    const pixels = new Uint8Array(width * height * 4);
    await frame.copyTo(pixels, { format: "RGBA" });
    const shown = shownSize(frame);
    const picture = stretched({ width, height, pixels }, shown.width, shown.height);
    return { picture, still: () => null, close: () => {} };
  } finally {
    frame.close();
  }
}

/** `picture` at the size it is shown at: another than its own where its pixels are not square. */
function stretched(picture: DecodedPicture, width: number, height: number): DecodedPicture {
  if (width === picture.width && height === picture.height) {
    return picture;
  }

  const from = new Uint32Array(picture.pixels.buffer);
  const pixels = new Uint32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(((y + 0.5) * picture.height) / height) * picture.width;
    for (let x = 0; x < width; x++) {
      pixels[y * width + x] = from[row + Math.floor(((x + 0.5) * picture.width) / width)];
    }
  }

  return { width, height, pixels: new Uint8Array(pixels.buffer) };
}
