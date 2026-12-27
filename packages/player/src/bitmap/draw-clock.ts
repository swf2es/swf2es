// The time a draw takes, without the decoding of what it draws.

/** The ms that such decoding has taken. */
let decoding = 0;

/**
 * The clock draws are timed by, which stands still while an image is decoded
 * at its first use, or an embedded video's frame: that happens once,
 * whichever drawer comes first, so it must not count for or against one
 * (DrawChoice).
 */
export function drawClock(): number {
  return performance.now() - decoding;
}

/** `work` done while drawClock stands still, that within it counted once. */
export function untimed<T>(work: () => T): T {
  const start = drawClock();
  try {
    return work();
  } finally {
    decoding += drawClock() - start;
  }
}
