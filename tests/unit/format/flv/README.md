# FLV files of the reader's test

What `../flv.test.ts` reads as real files, a second each, made with FFmpeg
7.1 of its own test sources (`testsrc`, `sine`):

```sh
ffmpeg -f lavfi -i testsrc=size=80x60:rate=10:duration=1 \
  -f lavfi -i sine=frequency=440:sample_rate=22050:duration=1 \
  -c:v flv1 -g 5 -q:v 8 -c:a libmp3lame -b:a 16k -ar 22050 -ac 1 \
  -bitexact sorenson-mp3.flv
ffmpeg -f lavfi -i testsrc=size=160x120:rate=10:duration=1 \
  -f lavfi -i sine=frequency=440:sample_rate=22050:duration=1 \
  -c:v h264_nvenc -g 5 -bf 2 -b:v 40k -pix_fmt yuv420p \
  -c:a aac -b:a 16k -ar 22050 -ac 1 -bitexact h264-aac.flv
```

The H.264 has frames that are decoded before others shown earlier.

Each `.framecrc` is what FFmpeg's own FLV reader finds in the file: a line
for each packet with its stream, when it is decoded and shown in ms, its
length in time and in bytes, its Adler-32 counted from 0, and `F=0x0` where
it is no key frame:

```sh
ffmpeg -copyts -i sorenson-mp3.flv -map 0 -c copy -copyinkf -f framecrc sorenson-mp3.framecrc
```

All are swf2es' own work, under the repository's Apache-2.0 license.
