// What AAC's setup data says: the AudioSpecificConfig of ISO/IEC 14496-3,
// 1.6.2.1, which an FLV has in its first tag of sound and an MP4 in its index.

/** The rates by their index. */
const RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

/** The channels by their layout's number, 0 for one it does not have. Layout 0 is told further on: two, mostly. */
const CHANNELS = [2, 1, 2, 3, 4, 5, 6, 8, 0, 0, 0, 7, 8, 24, 8, 0];

/** The object types that say the sound is coded at half its rate (SBR), and one channel as two (PS). */
const SBR = 5;
const PS = 29;

export interface AacSetup {
  /** The object type it says first, and that of what is under SBR or PS. */
  type: number;
  core: number;
  /** Its samples a second once decoded, 0 for a number that says none. */
  rate: number;
  /** As coded, PS's one; 0 for a layout there is not. */
  channels: number;
  /** Whether its packets have 960 samples in place of 1,024. */
  short: boolean;
}

/** What `setup` says; null where that is cut short. */
export function readAacSetup(setup: Uint8Array): AacSetup | null {
  let at = 0;
  const bits = (count: number): number => {
    let value = 0;
    for (const end = at + count; at < end; at++) {
      value = value * 2 + ((setup[at >> 3] >> (7 - (at & 7))) & 1);
    }

    return value;
  };
  const objectType = () => {
    const type = bits(5);
    return type === 31 ? 32 + bits(6) : type;
  };
  const sampleRate = () => {
    const index = bits(4);
    return index === 15 ? bits(24) : (RATES[index] ?? 0);
  };

  const type = objectType();
  let rate = sampleRate();
  const channels = CHANNELS[bits(4)];
  let core = type;
  if (type === SBR || type === PS) {
    rate = sampleRate();
    core = objectType();
  }

  const short = bits(1) === 1;
  return at > setup.length * 8 ? null : { type, core, rate, channels, short };
}
