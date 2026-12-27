// The configuration dist/polyfill.js was given, for swf2es.js to have before
// it defines the element, which starts the players already in the markup.
// Nothing else sets it: a page's own import of swf2es.js configures nothing.
import { type Configuration, configure } from "@swf2es/web/config";

const given = (globalThis as { [key: symbol]: Configuration | undefined })[
  Symbol.for("swf2es.configuration")
];
if (given) {
  configure(given);
}
