// "Report a problem" (apps/site/src/report.ts): the link that fills in the repository's form.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { reportUrl } from "../../../apps/site/src/report.ts";

const facts = {
  build: "0.1.66 (0123456789ab)",
  userAgent: "a browser",
  renderer: "WebGL 2",
  quality: "high",
  scale: "showAll",
  sharpBitmaps: false,
  interpolate: false,
  swf: null,
};
const swf = {
  origin: "https://example.com/a/movie.swf?token=secret#x",
  version: 10,
  compression: "zlib",
  avm: "AVM2" as const,
  bytes: 1,
  width: 1,
  height: 1,
  frameRate: 30,
  frameCount: 1,
};
const query = (url: string) => new URL(url).searchParams;
const errorsOf = (errors: string[]) => query(reportUrl({ ...facts, errors })).get("errors");

test("the report fills in text fields of the form that there are", () => {
  const url = new URL(reportUrl({ ...facts, swf, errors: ["an error"] }));
  assert.equal(`${url.origin}${url.pathname}`, "https://github.com/swf2es/swf2es/issues/new");
  const { template, title, body, ...fields } = Object.fromEntries(url.searchParams);
  assert.equal(title, "Site: an AVM2 SWF (version 10) ");
  assert.equal(fields.where, "swf2es.dev");
  assert.equal(fields.version, "0.1.66 (0123456789ab)");
  assert.match(fields.environment, /^- Browser: a browser$/m);
  assert.equal(fields.errors, "an error");
  const form = readFileSync(
    new URL(`../../../.github/ISSUE_TEMPLATE/${template}`, import.meta.url),
    "utf8",
  );
  for (const id of ["where", "version", "environment", "swf", "errors"]) {
    assert.ok(fields[id], id);
  }

  // GitHub fills no dropdown from a link.
  for (const id of Object.keys(fields)) {
    assert.match(form, new RegExp(`- type: (input|textarea)\\n    id: ${id}\\n`));
  }

  // A blank issue, which GitHub opens where it knows no such form, has them all but the errors.
  assert.match(body, /^swf2es 0\.1\.66 \(0123456789ab\) on swf2es\.dev\n/);
  assert.ok(body.includes(fields.environment) && body.includes(fields.swf));
});

test("a report before any SWF played says nothing of one", () => {
  const params = query(reportUrl({ ...facts, errors: [] }));
  assert.equal(params.get("title"), "Site: ");
  assert.deepEqual([params.has("swf"), params.has("errors")], [false, false]);
});

test("no line of an error ends the code block the form shows them in", () => {
  assert.equal(errorsOf(["a ``` b", "c"]), "a ``` b\nc");
  assert.equal(errorsOf(["a\n```\n  ````` \n`` b"]), "a\n    ```\n    ````` \n`` b");
});

test("the report's URLs lose their queries and fragments, an error's among them", () => {
  const url = reportUrl({
    ...facts,
    swf,
    errors: [
      'Could not fetch https://example.com/b.swf?token=secret. Its server "http://c.example/#secret" is gone.',
      "Error #2044 at https://example.com/plain.js:12:3",
    ],
  });
  const params = query(url);
  assert.match(params.get("swf") ?? "", /From: https:\/\/example\.com\/a\/movie\.swf\n/);
  assert.equal(
    params.get("errors"),
    'Could not fetch https://example.com/b.swf Its server "http://c.example/" is gone.\n' +
      "Error #2044 at https://example.com/plain.js:12:3",
  );
  assert.doesNotMatch(decodeURIComponent(url), /secret/);
});

test("the link fits what GitHub's sign-in carries, the oldest errors cut first", () => {
  // As it goes into the sign-in's return_to.
  const length = (url: string) => encodeURIComponent(url).length;
  const errors = Array.from({ length: 20 }, (_, i) => `${i}: ${"an error, of many: ".repeat(40)}`);
  const long = {
    ...facts,
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) ".repeat(6),
    renderer: "WebGL 2, ANGLE (a card, a driver) ".repeat(6),
    swf: { ...swf, origin: `https://example.com/${"%E3%81%82".repeat(200)}.swf` },
  };
  for (const report of [facts, long]) {
    const url = reportUrl({ ...report, errors });
    assert.ok(length(url) <= 6800, String(length(url)));
    const kept = (query(url).get("errors") ?? "").split("\n").map((e) => Number.parseInt(e, 10));
    assert.ok(kept.length > 1, String(kept.length));
    assert.deepEqual(
      kept,
      kept.map((_, i) => 20 - kept.length + i),
    );
  }
});
