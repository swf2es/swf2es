// Whose SWF an answer is, by how it was served: asked of whatever the page's side fetched and of
// what the worker did.
import { FLASH_TYPES } from "@swf2es/web/tags";

/** The origin of what is no site's, as Chrome writes one that names none. */
export const NOBODY = "null";

/** What a server sends for a file that it does not know: Flash played those, and so did browsers. */
const UNKNOWN_TYPES = ["", "application/octet-stream", "text/plain"];

/** Whether `bytes` begin as a SWF's do: FWS, CWS or ZWS. */
export const isSwf = (bytes: ArrayLike<number>) =>
  /^[FCZ]WS$/.test(String.fromCharCode(bytes[0], bytes[1], bytes[2]));

/**
 * The site it came from, which then has it read and save as that site; or nobody's, which plays
 * but has no site's rights. The first bytes make no SWF of a site's: what an endpoint repeats, or
 * serves of its visitors' files, can begin with them too. So it is the site's only where the site
 * calls it Flash, or nothing in particular without forbidding to guess, and does not say that it
 * is to be downloaded or that it has no origin (`sandbox`), which Flash Player went by as well.
 */
export function originOf(url: string, headers: readonly (readonly [string, string])[]): string {
  const { protocol, origin } = new URL(url);
  const header = (wanted: string) =>
    headers.find(([name]) => name.toLowerCase() === wanted)?.[1].toLowerCase() ?? "";
  const type = header("content-type").split(";")[0].trim();
  const isFlash =
    FLASH_TYPES.has(type) ||
    (UNKNOWN_TYPES.includes(type) && !header("x-content-type-options").includes("nosniff"));
  const isDownload = /^\s*attachment/.test(header("content-disposition"));
  const isSandboxed = /(^|[;,])\s*sandbox/.test(header("content-security-policy"));
  // blob: is of the page's origin, whose bytes may be anyone's.
  return /^https?:$/.test(protocol) && isFlash && !isDownload && !isSandboxed ? origin : NOBODY;
}
