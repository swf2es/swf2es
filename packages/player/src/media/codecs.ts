// The decoders the browser has, WebCodecs' classes: the player has none of
// its own for H.264 and AAC, and takes a host's where there is no browser.

/**
 * WebCodecs' classes, as a page has them: a package that implements them
 * for node is given as it is. Those of video decode H.264, those of audio
 * AAC; a NetStream plays on without what none is there for. A decoder has to
 * send `dequeue` (`ondequeue`) as it takes a chunk, as it gets the next then,
 * and to answer `flush()`, which is waited for before other setup data.
 */
export interface MediaCodecs {
  readonly VideoDecoder?: typeof VideoDecoder;
  readonly EncodedVideoChunk?: typeof EncodedVideoChunk;
  readonly AudioDecoder?: typeof AudioDecoder;
  readonly EncodedAudioChunk?: typeof EncodedAudioChunk;
}

/** Whether two decoders' setup data say the same: a file may send it again and again. */
export const sameSetup = (a: Uint8Array | null, b: Uint8Array | null): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((byte, i) => byte === b[i]));

/** The page's own, which it has over https and on localhost only; none in node. */
export function browserCodecs(): MediaCodecs {
  const { VideoDecoder, EncodedVideoChunk, AudioDecoder, EncodedAudioChunk } =
    globalThis as MediaCodecs;
  return { VideoDecoder, EncodedVideoChunk, AudioDecoder, EncodedAudioChunk };
}
