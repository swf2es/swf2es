// How much of an answer is read, and for how long, whoever asked for it.

const MAX_RESPONSE = 128 * 1024 * 1024;
const DEADLINE = 300_000;

/** Aborted as `signal` is, and once an answer took too long. */
export const withDeadline = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(DEADLINE)]);

/** Gives a response's body to `take` as it comes, up to `max` bytes. */
export async function read(
  response: Response,
  take: (bytes: Uint8Array<ArrayBuffer>) => void,
  max = MAX_RESPONSE,
): Promise<void> {
  let size = 0;
  const reader = response.body?.getReader();
  for (;;) {
    const { done, value } = (await reader?.read()) ?? { done: true, value: undefined };
    if (done) {
      return;
    }

    size += value.length;
    if (size > max) {
      await reader?.cancel();
      throw new Error(`more than ${max} bytes`);
    }

    take(value);
  }
}

/** The parts of a body, together. */
export const joined = async (parts: Uint8Array<ArrayBuffer>[]) =>
  new Uint8Array(await new Blob(parts).arrayBuffer());
