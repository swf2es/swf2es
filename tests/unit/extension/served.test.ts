// Whose SWF the browser extension takes an answer for (apps/extension/src/shared/served.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOBODY, originOf } from "../../../apps/extension/src/shared/served.ts";

const FLASH = "application/x-shockwave-flash";

test("a SWF is its site's only where the site serves it as one", () => {
  const site = "https://site.test";
  const nosniff = { "X-Content-Type-Options": "nosniff" };
  const cases: [headers: Record<string, string>, isTheSites: boolean][] = [
    [{ "Content-Type": FLASH }, true],
    [{ "Content-Type": "Application/X-Shockwave-Flash; charset=binary", ...nosniff }, true],
    [{ "content-type": "application/vnd.adobe.flash.movie" }, true],
    [{}, true],
    [{ "Content-Type": "application/octet-stream" }, true],
    [{ "Content-Type": "text/plain; charset=utf-8" }, true],
    // Not to be guessed.
    [nosniff, false],
    [{ "Content-Type": "application/octet-stream", ...nosniff }, false],
    [{ "Content-Type": "text/plain", ...nosniff }, false],
    // Something else, said to be so or not to be guessed otherwise.
    [{ "Content-Type": "application/json" }, false],
    [{ "Content-Type": "image/gif" }, false],
    [{ "Content-Type": "text/html", ...nosniff }, false],
    [{ "Content-Type": `application/json, ${FLASH}` }, false],
    // A download, and a file whose site gives it no origin.
    [{ "Content-Type": FLASH, "Content-Disposition": "Attachment; filename=a.swf" }, false],
    [{ "Content-Type": FLASH, "Content-Disposition": "inline; filename=attachment.swf" }, true],
    [{ "Content-Type": FLASH, "Content-Security-Policy": "default-src 'none'; Sandbox" }, false],
    [{ "Content-Type": FLASH, "Content-Security-Policy": "img-src *, sandbox" }, false],
    [{ "Content-Type": FLASH, "Content-Security-Policy": "default-src 'none'" }, true],
  ];
  for (const [headers, isTheSites] of cases) {
    const told = JSON.stringify(headers);
    const origin = originOf(`${site}/a/movie.swf?b`, Object.entries(headers));
    assert.equal(origin, isTheSites ? site : NOBODY, told);
  }

  assert.equal(originOf("blob:https://site.test/1", [["content-type", FLASH]]), NOBODY);
  assert.equal(originOf(`data:${FLASH},FWS`, [["content-type", FLASH]]), NOBODY);
});
