// The images in a SWF's JPEG tags, decoded when the SWF is linked, before
// its scripts run, so that a bitmap class's constructor finds its pixels
// at hand as Flash's does. The host may give a decoder; the browser's
// serves otherwise, and where there is no browser's (node, Deno, Bun),
// Wuffs' in @swf2es/native/image. A host that gives null decodes none,
// and every image is then one Flash cannot read. Where the host asks for
// it (ImageDecoding), each is decoded at its first use instead, always by
// Wuffs, which answers at once (LateImage).
import { imageAlpha, imageFile, type TagImage } from "@swf2es/format";
import {
  type BitmapCharacter,
  type BitmapPixels,
  type BitmapShape,
  type Character,
  type DeferredImage,
  INVALID_PIXELS,
  isSharedBitmap,
  type Library,
} from "../display/timeline.js";
import { loadDecoders, needsDecoders } from "../media/embedded-video.js";
import { untimed } from "./draw-clock.js";
import { withoutExif } from "./exif.js";
import { decodeJpegXr, type JpegXrThreads } from "./jpegxr.js";
import { isJpegXr, jpegXrArea } from "./jpegxr-file.js";

/**
 * When a SWF's images are decoded: "load", all of them as the SWF loads,
 * or "first-use", each as something first needs its pixels.
 */
export type ImageDecoding = "load" | "first-use";

/** A decoded image: straight (not premultiplied) RGBA, row by row. */
export interface DecodedImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** Decodes a JPEG, PNG or GIF; null for one it cannot. */
export type ImageDecode = (
  data: Uint8Array,
  format: "jpeg" | "png" | "gif",
) => Promise<DecodedImage | null>;

/**
 * The browser's decoder. A PNG's or GIF's frame comes from WebCodecs'
 * ImageDecoder as it is, straight alpha (asking `copyTo` for RGBA goes
 * through premultiplied values and loses low alphas' colours), or from an
 * ImageBitmap where ImageDecoder's is not (straightFrames); a JPEG,
 * opaque, and anything WebCodecs will not take, through
 * createImageBitmap and a canvas. Neither is let turn it (withoutExif).
 */
export async function decodeInBrowser(
  file: Uint8Array,
  format: "jpeg" | "png" | "gif",
): Promise<DecodedImage | null> {
  const type = `image/${format}`;
  const data = withoutExif(file, format);
  try {
    if (format !== "jpeg" && typeof ImageDecoder !== "undefined") {
      // What WebCodecs refuses, the canvas below may still read.
      const first = await straightFrames();
      const decoded = first && (await decodeFrame(first, data, type).catch(() => null));
      if (decoded) {
        return decoded;
      }
    }

    if (typeof createImageBitmap === "undefined" || typeof OffscreenCanvas === "undefined") {
      return null;
    }

    const bitmap = await createImageBitmap(new Blob([data as Uint8Array<ArrayBuffer>], { type }), {
      premultiplyAlpha: "none",
      colorSpaceConversion: "none",
    });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    // A canvas in memory, not on the GPU: its pixels are read back once, which from a GPU
    // canvas waits for the GPU (about 1.7 times as long on an Intel iGPU, 60 times on SwiftShader).
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      return null;
    }

    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    return { width: canvas.width, height: canvas.height, rgba: new Uint8Array(pixels.buffer) };
  } catch {
    return null;
  }
}

/**
 * The player's decoder unless its host gives one: the browser's
 * (decodeInBrowser) where there is a 2D canvas to draw on, and elsewhere
 * decodeNatively, which gives the same pixels as Chrome's decoders.
 */
export function decodeImage(
  data: Uint8Array,
  format: "jpeg" | "png" | "gif",
): Promise<DecodedImage | null> {
  return hasCanvas2d() ? decodeInBrowser(data, format) : decodeNatively(data, format);
}

/**
 * The decoder of a player whose SWFs' images wait for their first use
 * (decodeImages). An image file of its own, which a load brings to be
 * shown, is decoded as it comes, as by decodeImage.
 */
export const decodeAtUse: ImageDecode = (data, format) => decodeImage(data, format);

/**
 * The decoder a player's options ask for: the host's own, or null for
 * none, whatever `imageDecoding` says, as its answer comes too late for a
 * first use; else the player's.
 */
export function imageDecoder(options: {
  decodeImage?: ImageDecode | null;
  imageDecoding?: ImageDecoding;
}): ImageDecode | null {
  if (options.decodeImage !== undefined) {
    return options.decodeImage;
  }

  return options.imageDecoding === "first-use" ? decodeAtUse : decodeImage;
}

/** Whether `decode` is the player's own, whose pixels nothing else holds. */
const isOwn = (decode: ImageDecode): boolean => decode === decodeImage || decode === decodeAtUse;

let canvas2d: boolean | null = null;

/**
 * Whether decodeInBrowser can draw: Deno has createImageBitmap and an
 * OffscreenCanvas, but no 2D context on it. Asked once.
 */
function hasCanvas2d(): boolean {
  if (canvas2d === null) {
    try {
      canvas2d =
        typeof createImageBitmap !== "undefined" &&
        typeof OffscreenCanvas !== "undefined" &&
        new OffscreenCanvas(1, 1).getContext("2d") !== null;
    } catch {
      canvas2d = false;
    }
  }

  return canvas2d;
}

type NativeImage = typeof import("@swf2es/native/image");

let native: Promise<NativeImage | null> | null = null;

/**
 * Wuffs' decoders, loaded the first time they are asked for, as their
 * module is 250 KB: in a browser only for images that wait for their first
 * use, a chunk of its own in a bundle. Null where it cannot be loaded.
 */
function nativeImage(): Promise<NativeImage | null> {
  native ??= import("@swf2es/native/image").catch(() => null);
  return native;
}

/** Wuffs' decoder; null where it cannot be loaded or read the image. */
async function decodeNatively(
  data: Uint8Array,
  format: "jpeg" | "png" | "gif",
): Promise<DecodedImage | null> {
  return (await nativeImage())?.decodeImage(data, format) ?? null;
}

/** An image's first frame, for the caller to close. */
type FirstFrame = (data: Uint8Array, type: string) => Promise<VideoFrame>;

async function decoderFrame(data: Uint8Array, type: string): Promise<VideoFrame> {
  const decoder = new ImageDecoder({ data, type, colorSpaceConversion: "none" });
  try {
    return (await decoder.decode()).image;
  } finally {
    decoder.close();
  }
}

async function bitmapFrame(data: Uint8Array, type: string): Promise<VideoFrame> {
  const bitmap = await createImageBitmap(new Blob([data as Uint8Array<ArrayBuffer>], { type }), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  try {
    return new VideoFrame(bitmap, { timestamp: 0 });
  } finally {
    bitmap.close();
  }
}

/** A PNG of one pixel, red at an alpha of 128. */
const TRANSLUCENT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DQAAAEgQGALFXOsAAAAABJRU5ErkJggg==";

let straight: Promise<FirstFrame | null> | null = null;

/**
 * How to a frame of straight alpha: ImageDecoder's, unless it gives the
 * colours multiplied by their alpha in a format that says they are not, as
 * Firefox's does (159), which would darken what is translucent twice; an
 * ImageBitmap's then. Null where neither is straight. Asked once.
 */
function straightFrames(): Promise<FirstFrame | null> {
  straight ??= (async () => {
    const png = Uint8Array.from(atob(TRANSLUCENT), (c) => c.charCodeAt(0));
    for (const first of [decoderFrame, bitmapFrame]) {
      const pixel = await decodeFrame(first, png, "image/png").catch(() => null);
      if (pixel?.rgba[0] === 255) {
        return first;
      }
    }

    return null;
  })();
  return straight;
}

/** The first frame's pixels as WebCodecs gives them, in a format of four bytes a pixel; null for another. */
async function decodeFrame(
  first: FirstFrame,
  data: Uint8Array,
  type: string,
): Promise<DecodedImage | null> {
  const image = await first(data, type);
  try {
    const order = image.format?.startsWith("BGR") ? 2 : 0;
    const opaque = image.format?.endsWith("X");
    if (!image.format || !/^(RGB|BGR)[AX]$/.test(image.format)) {
      return null;
    }

    const raw = new Uint8Array(image.allocationSize());
    const [plane] = await image.copyTo(raw);
    const width = image.displayWidth;
    const height = image.displayHeight;
    // Rows packed from the buffer's start, as they usually are, are put in order where they lie.
    if (plane.offset === 0 && plane.stride === width * 4 && raw.length === width * height * 4) {
      for (let at = 0; at < raw.length; at += 4) {
        if (order) {
          const blue = raw[at];
          raw[at] = raw[at + 2];
          raw[at + 2] = blue;
        }

        if (opaque) {
          raw[at + 3] = 255;
        }
      }

      return { width, height, rgba: raw };
    }

    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const from = plane.offset + y * plane.stride + x * 4;
        const to = (y * width + x) * 4;
        rgba[to] = raw[from + order];
        rgba[to + 1] = raw[from + 1];
        rgba[to + 2] = raw[from + 2 - order];
        rgba[to + 3] = opaque ? 255 : raw[from + 3];
      }
    }

    return { width, height, rgba };
  } finally {
    image.close();
  }
}

/**
 * Whether decodeImages has still to see to `character`: never a lossless
 * bitmap, whose pixels are inflated when asked for.
 */
function isUndecoded(character: Character): character is BitmapCharacter {
  return (
    character.type === "bitmap" &&
    character.definition.type === "image" &&
    !character.pixels &&
    !character.late
  );
}

/** Whether `library` has an image decodeImages has still to decode, or video it has to load decoders for. */
export function hasUndecoded(library: Library): boolean {
  for (const character of library.characters.values()) {
    if (isUndecoded(character) || (character.type === "video" && needsDecoders(character))) {
      return true;
    }
  }

  return false;
}

/**
 * Decode every image of `library` not yet decoded, or of `characters` of
 * it alone, all at once; by decodeAtUse, have each ready to be decoded at
 * its first use, once the decoder is loaded. With them the decoders of its
 * embedded video, if it has any, are loaded.
 */
export async function decodeImages(
  library: Library,
  decode: ImageDecode | null,
  characters: Iterable<Character> = library.characters.values(),
): Promise<void> {
  const undecoded: BitmapCharacter[] = [];
  let video: Promise<void> | null = null;
  for (const character of characters) {
    if (isUndecoded(character)) {
      undecoded.push(character);
    } else if (character.type === "video" && needsDecoders(character)) {
      video = loadDecoders();
    }
  }

  if (video) {
    await video;
  }

  if (decode === decodeAtUse && undecoded.length > 0) {
    const decoders = await nativeImage();
    if (decoders) {
      for (const character of undecoded) {
        character.late = lateImage(character.definition as TagImage, decoders);
      }

      return;
    }

    // Without it they are decoded now, as they would be unasked.
    console.warn("swf2es: @swf2es/native/image did not load: images are decoded as a SWF loads");
  }

  await Promise.all(undecoded.map((character) => decodeOne(character, decode)));
}

/**
 * An image decoded at its first use. Its pixels are kept, as those of an
 * image decoded up front are.
 */
class LateImage implements DeferredImage {
  made: BitmapPixels | null = null;
  private told: BitmapShape | null = null;

  constructor(
    private definition: TagImage | null,
    private readonly decoders: NativeImage,
  ) {}

  get shape(): BitmapShape {
    // What its file does not tell, decoding it does.
    this.told ??= this.made ?? untimed(() => this.shapeInFile()) ?? this.pixels;
    return this.told;
  }

  get pixels(): BitmapPixels {
    this.made ??= untimed(() => this.decode());
    return this.made;
  }

  private decode(): BitmapPixels {
    const definition = this.definition as TagImage;
    const file = imageFile(definition);
    const pixels = madeOf(definition, file, this.decoders.decodeImage(file, definition.format));
    // Damage that decoding alone finds, as in a PNG's codes, leaves the image empty at the size
    // its file tells, which may have been told already and which Flash gives it too.
    const told = pixels === INVALID_PIXELS ? (this.told ?? this.shapeInFile()) : null;
    this.definition = null;
    dropTag(definition);
    return told ? { ...told, pixels: new Uint32Array(told.width * told.height) } : pixels;
  }

  /** The shape its file's headers tell; null where only decoding tells. */
  private shapeInFile(): BitmapShape | null {
    const definition = this.definition as TagImage;
    const file = imageFile(definition);
    const size = this.decoders.imageSize(file, definition.format);
    const alpha = size && alphaOf(definition, size.width * size.height);
    return size && alpha !== undefined
      ? { ...size, transparent: isTransparent(definition, file, alpha) }
      : null;
  }
}

/** Each definition's image left to its first use, which the SWFs that define it alike share. */
const lateImages = new WeakMap<TagImage, LateImage>();

function lateImage(definition: TagImage, decoders: NativeImage): LateImage {
  let late = lateImages.get(definition);
  if (!late) {
    late = new LateImage(definition, decoders);
    lateImages.set(definition, late);
  }

  return late;
}

/**
 * Each image's pixels, decoding or decoded, by the decoder and its
 * definition, which the SWFs that define it alike share (timeline.ts'
 * sharedBitmaps): decoded once for them all, and held as long as the
 * definition is. A host's own decoder decodes for itself.
 */
const decoded = new WeakMap<ImageDecode, WeakMap<TagImage, Promise<BitmapPixels>>>();

async function decodeOne(character: BitmapCharacter, decode: ImageDecode | null): Promise<void> {
  const definition = character.definition as TagImage;
  if (!decode) {
    character.pixels = INVALID_PIXELS;
    dropTag(definition);
    return;
  }

  let byDefinition = decoded.get(decode);
  if (!byDefinition) {
    byDefinition = new WeakMap();
    decoded.set(decode, byDefinition);
  }

  let pixels = byDefinition.get(definition);
  if (!pixels) {
    const cache = byDefinition;
    const file = imageFile(definition);
    pixels = decode(file, definition.format).then(
      (image) => {
        const made = madeOf(definition, file, image, isOwn(decode));
        dropTag(definition);
        return made;
      },
      // A decoder that failed is asked again by the next load, as before it was shared.
      (error) => {
        cache.delete(definition);
        throw error;
      },
    );
    byDefinition.set(definition, pixels);
  }

  character.pixels = await pixels;
}

const NONE = new Uint8Array(0);

/**
 * Let go of the tag of an image now decoded, a view that would keep all of
 * its SWF for as long as a domain its classes went into. A shared one stays
 * with its definition, which another decoder may be given for another SWF.
 */
function dropTag(definition: TagImage): void {
  if (!isSharedBitmap(definition)) {
    definition.data = NONE;
    definition.tables = null;
    definition.alphaData = null;
  }
}

/** The formats of an image file Flash loads, as its contentType has them after "image/". */
export type ImageFileFormat = "jpeg" | "png" | "gif" | "jpegxr";

/** An image file's format by its signature, as Flash sniffs a load's: null for none it shows. */
export function imageFormat(data: Uint8Array): ImageFileFormat | null {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "jpeg";
  }

  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return "png";
  }

  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) {
    return "gif";
  }

  return isJpegXr(data) ? "jpegxr" : null;
}

/**
 * The pixels of an image file a load brought, a JPEG opaque and a PNG's or
 * GIF's alpha its own; null where the decoder cannot read it, or there is
 * none. No browser reads JPEG XR: the player decodes it itself, whatever
 * decoder the host has, a large one on the host's `threads` where it has some.
 */
export async function decodeImageFile(
  data: Uint8Array,
  format: ImageFileFormat,
  decode: ImageDecode | null,
  threads: JpegXrThreads,
): Promise<BitmapPixels | null> {
  if (format === "jpegxr") {
    if (decode === null) {
      return null;
    }

    return threads.take(jpegXrArea(data)) ? threads.decode(data) : decodeJpegXr(data);
  }

  const image = decode === null ? null : await decode(data, format).catch(() => null);
  if (image === null || image.width === 0 || image.height === 0) {
    return null;
  }

  const definition: TagImage = {
    id: 0,
    type: "image",
    format,
    data,
    tables: null,
    alphaData: null,
    opaque: false,
  };
  return pixelsOf(definition, data, null, image, decode !== null && isOwn(decode));
}

/** The pixels Flash makes of `image`, `definition`'s `file` decoded; none for null or a corrupt alpha. */
function madeOf(
  definition: TagImage,
  file: Uint8Array,
  image: DecodedImage | null,
  owned = true,
): BitmapPixels {
  if (!image || image.width <= 0 || image.height <= 0) {
    return INVALID_PIXELS;
  }

  const alpha = alphaOf(definition, image.width * image.height);
  return alpha === undefined ? INVALID_PIXELS : pixelsOf(definition, file, alpha, image, owned);
}

/**
 * DefineBitsJPEG3's alpha for a JPEG of `count` pixels: null for none, as
 * one of the wrong size is, and undefined for a corrupt one, whose bitmap
 * Flash cannot read.
 */
function alphaOf(definition: TagImage, count: number): Uint8Array | null | undefined {
  try {
    const alpha = imageAlpha(definition);
    return alpha && alpha.length >= count ? alpha : null;
  } catch {
    return undefined;
  }
}

/** Whether a bitmap reports itself transparent: a JPEG by its tag, another image by its file. */
function isTransparent(
  { format, opaque }: TagImage,
  file: Uint8Array,
  alpha: Uint8Array | null,
): boolean {
  return format === "jpeg" ? alpha !== null || opaque : hasAlpha(file, format);
}

/** Alpha capability comes from the file, even when every decoded pixel is opaque. */
function hasAlpha(data: Uint8Array, format: "png" | "gif"): boolean {
  if (format === "png") {
    if (data.length < 26 || (data[25] & 4) !== 0) {
      return true;
    }

    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let at = 8; at + 12 <= data.length; ) {
      const length = view.getUint32(at);
      if (length > data.length - at - 12) {
        break;
      }

      switch (view.getUint32(at + 4)) {
        case 0x74524e53: // tRNS
          return true;
        case 0x49444154: // IDAT: transparency, if any, precedes the pixels.
          return false;
      }

      at += length + 12;
    }
  } else if (data.length >= 13) {
    let at = 13 + ((data[10] & 0x80) !== 0 ? 3 * (2 << (data[10] & 7)) : 0);
    while (at < data.length) {
      switch (data[at]) {
        case 0x2c: // The first image uses the preceding graphic control extension.
        case 0x3b:
          return false;
        case 0x21:
          if (
            at + 7 < data.length &&
            data[at + 1] === 0xf9 &&
            data[at + 2] === 4 &&
            (data[at + 3] & 1) !== 0
          ) {
            return true;
          }

          at += 2;
          while (at < data.length && data[at] !== 0) {
            at += data[at] + 1;
          }

          at++;
          break;
        default:
          return true;
      }
    }
  }

  // A custom decoder may accept bytes with no recognizable header; keep their alpha.
  return true;
}

/**
 * The pixels Flash makes of a decoded image and its tag's alpha (alphaOf),
 * as adl shows them. An image the player's own decoder gave (`owned`),
 * which nothing else holds, has its buffer reused: each pixel's four bytes
 * are read before its word is written over them.
 */
function pixelsOf(
  definition: TagImage,
  file: Uint8Array,
  alpha: Uint8Array | null,
  image: DecodedImage,
  owned: boolean,
): BitmapPixels {
  const { width, height, rgba } = image;
  const count = width * height;
  const whole =
    owned &&
    rgba.byteOffset === 0 &&
    rgba.byteLength === count * 4 &&
    rgba.buffer.byteLength === count * 4 &&
    rgba.buffer instanceof ArrayBuffer;
  const pixels = whole ? new Uint32Array(rgba.buffer) : new Uint32Array(count);
  const transparent = isTransparent(definition, file, alpha);
  if (definition.format !== "jpeg") {
    // Flash uses an 8-bit shift for partial alpha, and preserves opaque channels.
    for (let i = 0; i < count; i++) {
      const p = i * 4;
      const a = rgba[p + 3];
      pixels[i] =
        a === 255
          ? (0xff000000 | (rgba[p] << 16) | (rgba[p + 1] << 8) | rgba[p + 2]) >>> 0
          : ((a << 24) |
              (((rgba[p] * a) >> 8) << 16) |
              (((rgba[p + 1] * a) >> 8) << 8) |
              ((rgba[p + 2] * a) >> 8)) >>>
            0;
    }

    return { width, height, transparent, pixels };
  }

  // DefineBitsJPEG3's colours are taken as premultiplied by its alpha
  // already, not premultiplied again; a colour above its alpha reads back
  // as 255, as it does from a colour clamped to the alpha, which keeps the
  // store a valid premultiplied one.
  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const a = alpha ? alpha[i] : 255;
    pixels[i] =
      ((a << 24) |
        (Math.min(rgba[p], a) << 16) |
        (Math.min(rgba[p + 1], a) << 8) |
        Math.min(rgba[p + 2], a)) >>>
      0;
  }

  return { width, height, transparent, pixels };
}
