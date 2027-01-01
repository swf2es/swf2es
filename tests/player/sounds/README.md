Sounds made for the player's tests: a quarter second of a 440 Hz sine on
the left and a 660 Hz one on the right, at 44.1 kHz stereo and 96 kbit/s
without LAME's header frame (`tone.mp3`) and with it (`tone-tagged.mp3`),
and the two mixed to mono at 22.05 kHz and 32 kbit/s (`tone22.mp3`). They
are this repository's own. FFmpeg n9.0.2 and LAME 4.0 made them, byte for
byte, with:

```sh
ffmpeg -loglevel error -y \
  -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=0.25" \
  -f lavfi -i "sine=frequency=660:sample_rate=44100:duration=0.25" \
  -filter_complex "[0:a]volume=0.5[l];[1:a]volume=0.25[r];[l][r]join=inputs=2:channel_layout=stereo[a]" \
  -map "[a]" -c:a pcm_s16le tone.wav
lame --quiet -t -b 96 --resample 44.1 -m s tone.wav tone.mp3
lame --quiet -b 96 --resample 44.1 -m s tone.wav tone-tagged.mp3
ffmpeg -loglevel error -y -i tone.wav -ar 22050 -ac 1 tone22.wav
lame --quiet -t -b 32 --resample 22.05 -m m tone22.wav tone22.mp3
```

`tone22.nelly` is the two tones mixed at 22.05 kHz, as above but with
their own levels, in Nellymoser (DefineSound's format 6): the 64-byte
blocks of FFmpeg's encoder, out of an FLV's audio tags without their
flag bytes. `tone22-nelly.pcm` is what FFmpeg's decoder makes of them,
16-bit little-endian. FFmpeg 7.1.2 made them with:

```sh
ffmpeg -loglevel error -y \
  -f lavfi -i "sine=frequency=440:sample_rate=22050:duration=0.25" \
  -f lavfi -i "sine=frequency=660:sample_rate=22050:duration=0.25" \
  -filter_complex "[0:a]volume=0.5[a];[1:a]volume=0.25[b];[a][b]amix=inputs=2:normalize=0[m]" \
  -map "[m]" -c:a pcm_s16le tone22n.wav
ffmpeg -loglevel error -y -i tone22n.wav -c:a nellymoser -f flv tone22.flv
# each FLV audio tag's payload after its first byte, back to back: tone22.nelly
ffmpeg -loglevel error -y -i tone22.flv -f s16le -acodec pcm_s16le tone22-nelly.pcm
```

`beeps.mp3` is three seconds of silence but for a quarter second of a
440 Hz sine at the end of each, at 22.05 kHz mono and 16 kbit/s, no frame
of it reading another's bits: decoded, it is loud from 0.8 to 1.1 s, 1.8
to 2.1 s and 2.8 to 3.05 s. FFmpeg 7.1.5 made it with:

```sh
ffmpeg -loglevel error -y \
  -f lavfi -i "sine=frequency=440:sample_rate=22050:duration=3" \
  -af "volume='if(lt(mod(t,1),0.75),0,2)':eval=frame" \
  -c:a libmp3lame -b:a 16k -reservoir 0 -write_xing 0 -id3v2_version 0 beeps.mp3
```

`beeps.aac` is the same sound in AAC LC at 22.05 kHz mono and 16 kbit/s, in
ADTS frames, loud at the same times. The same FFmpeg made it with that command,
but for its last line:

```sh
  -c:a aac -b:a 16k -bitexact beeps.aac
```
