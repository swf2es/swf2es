# Videos of the tests

Small streams for the player's cases of video in a SWF (`../cases/videos.ts`),
the unit tests and `tests/fuzz/video.ts`. A `.vid` file has the codec in a
byte, as DefineVideoStream numbers it, then each frame: its length in four
bytes, the lowest first, and its bytes, as VideoFrame has them.
`../videos.ts` reads them.

- `sorenson.vid`, `sorenson-odd.vid`, `sorenson-fixed.vid`,
  `sorenson-wide.vid`, `sorenson-droppable.vid`, `vp6-simple.vid`,
  `vp6-advanced.vid`, `vp6-huffman.vid` and `vp6-alpha.vid` are those of
  [swf2es/video-decoders](https://github.com/swf2es/video-decoders)
  (`tests/streams/`, v0.1.0), whose `tools/streams.mjs` draws the pictures
  and says how each is coded.
- `lit.vid`, 12 frames of 80 by 48, tells which of its frames were decoded:
  frame n turns the n-th block of 16 by 16 pixels from black to white, left to
  right and row by row, and leaves the rest as it was, but for the key frames,
  0 and 5, which have every block up to their own white. FFmpeg's encoder made
  it of raw pictures of luma 16 and 235 and chroma 128:

  ```sh
  ffmpeg -f rawvideo -pix_fmt yuv420p -s 80x48 -r 25 -i lit.yuv \
    -c:v flv1 -q:v 4 -motion_est zero -g 1000 -sc_threshold 1000000000 \
    -force_key_frames "expr:eq(n,0)+eq(n,5)" -bitexact lit.flv
  ```

  and the frames are the FLV's, without the byte before each.

All are swf2es' own work, under the repository's Apache-2.0 license.
