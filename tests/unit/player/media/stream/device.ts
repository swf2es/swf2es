// A sound device for the tests of streams, which keeps what it is given and plays it as the test's time goes by.
import type { AudioHost, SoundMix } from "../../../../../packages/player/dist/media/audio.js";

/** One stream of a device, as streaming-audio.ts has them. */
export interface Played {
  /** What it was given, of the left channel and the right. */
  samples: number[][];
  /** In how many runs. */
  runs: number;
  heard: number;
  finished: boolean;
  stopped: boolean;
  mix: SoundMix;
}

/** A device whose clock is its own: `speed` of the player's. */
export class Device {
  waiting = false;
  blocked = false;
  speed = 1;
  /** Whether it throws at what it is given. */
  broken = false;
  readonly streams: Played[] = [];
  readonly audio: AudioHost;

  constructor() {
    const device = this;
    this.audio = {
      decode: () => Promise.reject(new Error("not a stream")),
      get blocked() {
        return device.blocked;
      },
      stream(mix) {
        const played: Played = {
          samples: [[], []],
          runs: 0,
          heard: 0,
          finished: false,
          stopped: false,
          mix,
        };
        device.streams.push(played);
        return {
          get positionMs() {
            return played.heard;
          },
          get waiting() {
            return device.waiting;
          },
          get ended() {
            return played.stopped || (played.finished && played.heard >= lengthOf(played));
          },
          append(channels) {
            if (device.broken) {
              throw new Error("broken");
            }

            played.runs++;
            channels.forEach((channel, i) => {
              for (const sample of channel) {
                played.samples[i].push(sample);
              }
            });
          },
          finish() {
            played.finished = true;
          },
          stop() {
            played.stopped = true;
          },
          setMix(mix) {
            played.mix = mix;
          },
        };
      },
    };
  }

  /** The stream that plays now. */
  get last(): Played {
    return this.streams.at(-1) as Played;
  }

  pass(ms: number): void {
    const { last } = this;
    if (last && !this.waiting && !last.stopped) {
      last.heard = Math.min(lengthOf(last), last.heard + ms * this.speed);
    }
  }
}

/** How much a stream was given, in ms. */
export const lengthOf = ({ samples }: Played): number => samples[0].length / 44.1;
