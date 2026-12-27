/** How much the SWFs of one site may save. Flash kept 100 KB of a site's before it asked for more. */
export const SITE_QUOTA = 1024 * 1024;

/** What a save takes of it. */
export const sizeOf = (key: string, bytes: Uint8Array) => key.length + bytes.length;
