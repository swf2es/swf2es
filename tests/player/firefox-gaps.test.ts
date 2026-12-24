// The known gaps' keeping (firefox-gaps.ts): a listed case that fails as
// listed is well, and one mended, worse or failing otherwise is not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FIREFOX_GAPS, firefoxProblems } from "./firefox-gaps.ts";

const [name, { problems }] = Object.entries(FIREFOX_GAPS).find(
  ([, gap]) => gap.problems.length > 1,
) as [string, (typeof FIREFOX_GAPS)[string]];

test("a listed case failing as listed has no problem", () => {
  assert.deepEqual(firefoxProblems(name, [...problems]), []);
});

test("a listed case that passes, or fails less or more, has one", () => {
  assert.match(firefoxProblems(name, []).join(), /take it off/);
  assert.match(firefoxProblems(name, problems.slice(1)).join(), /no more so: frame/);
  assert.match(firefoxProblems(name, [...problems, "timeout"]).join(), /not as .* it: timeout/);
});

test("a case not listed keeps its own", () => {
  assert.deepEqual(firefoxProblems("no such case", ["timeout"]), ["timeout"]);
  assert.deepEqual(firefoxProblems("no such case", []), []);
});
