// What the host's log is told of a load that brought nothing to show. Its
// SWF may listen for no error, or drop it, and a browser's own log has no
// line for an answer that came whole and is no SWF or image, nor Firefox's
// for one that never did.
import type { Swf } from "@swf2es/format";

/** The warning of the load of `what`, its URL as a rule, which came to nothing for `why`. */
export function loadWarning(what: string, why: string): string {
  return `swf2es: ${what} did not load: ${why}`;
}

/** The warning of `swf`, loaded from `what`, where its end never came by its header's length; null for a whole one. */
export function cutWarning(what: string, { bytes, header }: Swf): string | null {
  return bytes.length < header.fileLength
    ? `swf2es: ${what} came cut short: ${bytes.length} of its ${header.fileLength} bytes`
    : null;
}

/** Why a request that ended in no bytes and `status` brought none. */
export function noAnswer(status: number): string {
  return status === 0 ? "no answer came, or not all of it" : `the server answered ${status}`;
}

/** Why `bytes`, which begin as nothing a Loader shows does, are no content. */
export function noContentIn(bytes: Uint8Array): string {
  return `its ${bytes.length} bytes are no SWF or image`;
}
