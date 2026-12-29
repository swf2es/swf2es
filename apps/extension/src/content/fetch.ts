// Fetches for a player's frame what the page itself could, with its cookies on its own site.
import { joined, read, withDeadline } from "../shared/limits.ts";
import type { FromPage, PageAnswer, ToPage } from "../shared/page.ts";

/** The page's own request got no answer that the browser would let it see. */
class Unseen extends Error {}

/**
 * How another site is asked from the page: without the user's cookies or the page's address, and
 * as the worker does, at public addresses alone, whether or not the user lets the page itself
 * reach the local network.
 */
const AS_ANYONE: RequestInit & { targetAddressSpace: string } = {
  credentials: "omit",
  referrerPolicy: "no-referrer",
  targetAddressSpace: "public",
};

async function fetched(
  { request, asPage }: Extract<ToPage, { kind: "fetch" }>,
  signal: AbortSignal,
): Promise<PageAnswer> {
  const response = await fetch(request.url, {
    ...(asPage ? { credentials: "same-origin" } : AS_ANYONE),
    method: request.method,
    headers: request.headers.map(([name, value]) => [name, value]),
    body: request.body as Uint8Array<ArrayBuffer> | null,
    signal: withDeadline(signal),
  }).catch((error) => {
    throw signal.aborted ? error : new Unseen(String(error));
  });
  const wanted = response.ok || request.errorBody;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  if (wanted) {
    await read(response, (bytes) => parts.push(bytes));
  } else {
    await response.body?.cancel();
  }

  return {
    url: response.url || request.url,
    status: response.status,
    headers: [...response.headers],
    bytes: wanted ? await joined(parts) : null,
  };
}

/** Fetches what the frame at the port's other end asks for, until it goes. */
export function serve(port: MessagePort): void {
  const fetches = new Map<number, AbortController>();
  port.onmessage = async ({ data }: MessageEvent<ToPage>) => {
    switch (data.kind) {
      case "fetch": {
        const { id } = data;
        const abort = new AbortController();
        fetches.set(id, abort);
        try {
          const answer = await fetched(data, abort.signal);
          const bytes = answer.bytes ? [answer.bytes.buffer] : [];
          port.postMessage({ id, answer } satisfies FromPage, bytes);
        } catch (error) {
          const isUnseen = error instanceof Unseen;
          const text = error instanceof Error ? error.message : String(error);
          port.postMessage({ id, error: text, isUnseen } satisfies FromPage);
        } finally {
          fetches.delete(id);
        }
        break;
      }
      case "abort":
        fetches.get(data.id)?.abort();
        break;
      case "gone":
        for (const abort of fetches.values()) {
          abort.abort();
        }

        port.close();
        break;
    }
  };
}
