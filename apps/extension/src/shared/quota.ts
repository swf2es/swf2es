/**
 * How much the SWFs of one site may save, in the bytes of the base64 it is kept as. Every site's
 * saves and the popup's switches share chrome.storage's 10 MB, which one SWF could fill for all.
 * Flash kept 100 KB of a site's before it asked the user for more.
 */
export const SAVES_QUOTA = 1024 * 1024;
