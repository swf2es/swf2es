// The database of compiled code (player/compiled.ts), which the settings page measures and clears.
import { indexedDbModuleCache } from "@swf2es/player-hosts/indexeddb";

/** Of all sites, as the web player has for one page. */
const MAX_BYTES = 64 * 1024 * 1024;

export const openCompiled = () => indexedDbModuleCache({ name: "compiled", maxBytes: MAX_BYTES });
