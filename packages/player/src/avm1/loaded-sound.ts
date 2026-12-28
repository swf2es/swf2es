// What a Sound object's loadSound loads: its bytes as they come, its tags,
// how long it is, and the sounds the object started of it, which take a
// transform of the object's own. Measured in Flash Player 32 and adl
// (docs/avm1.md, "Sounds loaded by URL").
import type { SoundCharacter } from "../display/timeline.js";
import type { FetchResult } from "../hosts.js";
import { ArrivingSound } from "../media/arriving-sound.js";
import { hasId3v1, type Id3, readId3 } from "../media/id3.js";
import { ArrivingMp3 } from "../media/mp3.js";
import {
  type SoundHost,
  startArrivingSound,
  startScriptSound,
  stopTimelineSound,
  type TimelineSound,
} from "../media/sounds.js";
import type { Pieces } from "../pieces.js";
import { type Avm1SoundTransform, FULL, mixOfTransform } from "./sound-transform.js";

/** What a load asks of the movie. */
export interface SoundLoadHost {
  readonly sounds: SoundHost;
  /** `_soundbuftime`, in seconds. */
  readonly soundBufferTime: number;
  /** `url` asked for as the movie's content is, `deliver` given its result between frames, after its `pieces`. */
  requestSound(
    url: string,
    signal: AbortSignal,
    pieces: Pieces,
    deliver: (result: FetchResult) => void,
  ): void;
}

/** What hears of a load, each between frames. */
interface SoundLoadEvents {
  id3(): void;
  loaded(success: boolean): void;
}

export class LoadedSound {
  transform: Avm1SoundTransform = FULL;
  /** getBytesLoaded and getBytesTotal, as Flash tells them: -1 both while no length is told. */
  bytesLoaded = 0;
  bytesTotal: number | undefined = undefined;
  /** In ms: a streaming sound's as far as it has come, an event sound's once it all has. */
  duration = 0;
  /** Its tags, once told of. */
  id3: Id3 | null = null;
  /** An event sound, once it has all come. */
  private character: SoundCharacter | null = null;
  private readonly mp3 = new ArrivingMp3();
  private readonly aborting = new AbortController();
  private pending = true;
  /** Whether a response that is no error came: what it brought before it broke off is kept. */
  private answered = false;
  private playing: TimelineSound[] = [];

  constructor(
    private readonly host: SoundLoadHost,
    url: string,
    readonly streaming: boolean,
    private readonly events: SoundLoadEvents,
  ) {
    host.requestSound(
      url,
      this.aborting.signal,
      {
        open: (head, total) => {
          this.answered = head.status < 400;
          if (this.pending && this.answered) {
            this.told(0, total);
          }
        },
        data: (chunk, loaded, total) => {
          if (this.pending && this.answered) {
            this.told(loaded, total);
            this.append(chunk);
          }
        },
      },
      (result) => {
        if (this.pending) {
          this.finish(result.bytes);
        }
      },
    );
  }

  /** Whether it is still to tell whether it loaded. */
  get loading(): boolean {
    return this.pending;
  }

  /**
   * It played from `start` ms by a SWF of `version`, a streaming sound once,
   * in place of where it was playing, an event sound `loops` times beside
   * its others; null where there is nothing to play.
   */
  start(start: number, loops: number, version: number, onEnd: () => void): TimelineSound | null {
    if (this.streaming) {
      const nothing = !this.pending && this.mp3.whole.length === 0;
      return nothing ? null : this.stream(start, true, onEnd);
    }

    if (this.character === null || start >= this.duration) {
      return null;
    }

    return this.started(
      startScriptSound(
        this.host.sounds,
        null,
        this.character,
        start,
        loops,
        version,
        onEnd,
        this.own,
      ),
    );
  }

  /**
   * It played from `start` ms as it comes: at once, as its load plays it,
   * or `buffered`, once `_soundbuftime` of it is ahead, as a start does.
   */
  stream(start: number, buffered: boolean, onEnd: () => void): TimelineSound | null {
    this.stop();
    const { sounds } = this.host;
    const bufferMs = () => this.host.soundBufferTime * 1000;
    return this.started(
      startArrivingSound(
        sounds,
        new ArrivingSound(sounds, this.mp3, start, buffered, bufferMs),
        this.own,
        onEnd,
      ),
    );
  }

  /** Every sound of it stops. */
  stop(): void {
    for (const sound of this.playing) {
      stopTimelineSound(this.host.sounds, sound);
    }

    this.playing = [];
  }

  /** Another load takes its place: nothing of it is heard or told any more. */
  drop(): void {
    this.stop();
    if (this.pending) {
      this.pending = false;
      this.bytesLoaded = Math.max(0, this.bytesTotal ?? 0);
      this.aborting.abort();
    }
  }

  private readonly own = () => mixOfTransform(this.transform);

  private started(sound: TimelineSound | null): TimelineSound | null {
    if (sound !== null) {
      this.playing = this.playing.filter((s) => !s.stopped);
      this.playing.push(sound);
    }

    return sound;
  }

  private told(loaded: number, total: number): void {
    this.bytesTotal = total > 0 ? total : -1;
    this.bytesLoaded = total > 0 ? loaded : -1;
  }

  /** The next bytes: a streaming sound's tag is told of as soon as it is in, before how long it is. */
  private append(chunk: Uint8Array): void {
    const { mp3 } = this;
    mp3.append(chunk);
    if (this.streaming) {
      if (this.id3 === null) {
        this.tell(readId3(mp3.bytes, false));
      }

      this.duration = mp3.durationMs;
    }
  }

  private tell(id3: Id3 | null): void {
    if (id3 !== null) {
      this.id3 = id3;
      this.events.id3();
    }
  }

  private finish(all: Uint8Array | null): void {
    const { mp3 } = this;
    const bytes = all ?? (this.answered && mp3.bytes.length > 0 ? mp3.bytes : null);
    this.bytesTotal = bytes?.length || undefined;
    this.bytesLoaded = bytes?.length ?? 0;
    if (bytes !== null) {
      mp3.finish(bytes);
      if (this.streaming) {
        mp3.leaveOutFollowed();
        this.duration = mp3.durationMs;
      }

      // A streaming sound heard of the tag at its start already, unless it came all at once.
      if (!this.streaming || this.id3 === null || hasId3v1(bytes)) {
        this.tell(readId3(bytes, true));
      }
    }

    // onID3 may have loaded another.
    if (!this.pending) {
      return;
    }

    this.pending = false;
    if (mp3.whole.length === 0) {
      this.stop();
    } else if (!this.streaming) {
      const sampleCount = mp3.frames * mp3.samplesPerFrame;
      this.duration = (sampleCount * 1000) / mp3.rate;
      this.character = {
        type: "sound",
        id: 0,
        definition: {
          id: 0,
          format: 2,
          sampleRate: mp3.rate,
          sampleSize: 16,
          channels: mp3.channels,
          sampleCount,
          seekSamples: 0,
          data: mp3.bytes,
        },
      };
    }

    this.events.loaded(bytes !== null);
  }
}
