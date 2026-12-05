import assert from "node:assert/strict";
import { test } from "node:test";
import { fenced, guidePages, rewriteLinks, summary, topHeading } from "../../../apps/site/guide.ts";

const GUIDE = `# Using it

The [README](../README.md) and [how it works](architecture.md#players).

## First steps

See [the second](#second-steps), [its detail](#a-detail) and [the web](https://example.com/).

\`\`\`js
// [not](a-link.md)
\`\`\`

## Second steps

Back to [the first](#first-steps), \`[code](x.md)\` and [a detail](#a-detail).

### A detail
`;

const pages = guidePages(GUIDE, "docs/guide.md", "/site/", "https://host/blob/abc/");
const page = (id: string) => pages.find((p) => p.id === id)?.body ?? "";
/** `target` as a link of the guide at docs/guide.md makes it. */
const link = (target: string) =>
  /\]\((.*)\)/.exec(
    guidePages(`# G\n\n[x](${target})\n`, "docs/guide.md", "/", "https://host/blob/abc/")[0].body,
  )?.[1];

test("each section is a page, the guide's introduction at the top of the first", () => {
  assert.deepEqual(
    pages.map(({ id, title, order }) => [id, title, order]),
    [
      ["docs/first-steps", "First steps", 0],
      ["docs/second-steps", "Second steps", 1],
    ],
  );
  assert.match(page("docs/first-steps"), /^The \[README\][^\n]*\n\nSee /);
  assert.match(page("docs/second-steps"), /^### A detail$/m);
});

test("a guide without sections is one page", () => {
  assert.deepEqual(
    guidePages("# G\n\nOnly this.\n", "g.md", "/", "").map(({ id, title, body }) => [
      id,
      title,
      body,
    ]),
    [["docs", "G", "Only this."]],
  );
});

test("the guide's links lead to the repository on GitHub, or to the page with the heading", () => {
  const first = page("docs/first-steps");
  assert.match(first, /\[README\]\(https:\/\/host\/blob\/abc\/README\.md\)/);
  assert.match(first, /\(https:\/\/host\/blob\/abc\/docs\/architecture\.md#players\)/);
  assert.match(first, /\[the second\]\(\/site\/docs\/second-steps\/\)/);
  assert.match(first, /\[its detail\]\(\/site\/docs\/second-steps\/#a-detail\)/);
  assert.match(first, /\[the web\]\(https:\/\/example\.com\/\)/);
  assert.match(first, /\/\/ \[not\]\(a-link\.md\)/);
  const second = page("docs/second-steps");
  assert.match(second, /\[the first\]\(\/site\/docs\/first-steps\/\)/);
  assert.match(second, /`\[code\]\(x\.md\)`/);
  assert.match(second, /\[a detail\]\(#a-detail\)/);
});

test("a scheme, another host and a path from the root are each left or taken as GitHub does", () => {
  assert.equal(link("mailto:a@example.com"), "mailto:a@example.com");
  assert.equal(link("https://example.com/x.md"), "https://example.com/x.md");
  assert.equal(link("//example.com/x.md"), "//example.com/x.md");
  assert.equal(link("/as3/README.md"), "https://host/blob/abc/as3/README.md");
  assert.equal(link("/docs/guide.md#g"), "/docs/");
  assert.equal(link("workers.md#sharing"), "https://host/blob/abc/docs/workers.md#sharing");
  assert.equal(link("../apps/x/"), "https://host/blob/abc/apps/x/");
});

test("a link's title, an angle-bracketed target and a reference definition keep their form", () => {
  const replace = (to: string) => `[${to}]`;
  assert.equal(rewriteLinks('[x](a.md "A title")', replace), '[x]([a.md] "A title")');
  assert.equal(rewriteLinks("[x](a.md 'A')", replace), "[x]([a.md] 'A')");
  assert.equal(rewriteLinks("[x](<a b.md>)", replace), "[x](<[a b.md]>)");
  assert.equal(rewriteLinks("![i](i.png (t))", replace), "![i]([i.png] (t))");
  assert.equal(rewriteLinks('[x]: a.md "t"', replace), '[x]: [a.md] "t"');
  assert.equal(rewriteLinks("   [x]: <a b.md>", replace), "   [x]: <[a b.md]>");
  assert.equal(
    rewriteLinks("`` [x](a.md) ` `` [y](b.md)", replace),
    "`` [x](a.md) ` `` [y]([b.md])",
  );
  assert.equal(rewriteLinks("`[x](a.md) [y](b.md)", replace), "`[x]([a.md]) [y]([b.md])");
});

test("a fence closes on its own character, at least as long, indented up to three spaces", () => {
  assert.deepEqual(
    fenced(["a", "  ````md", "```", "~~~", "````", "b", "~~~", "x", "   ~~~~ ", "c"]),
    [false, true, true, true, true, false, true, true, true, false],
  );
  // Four spaces is not a fence; a backtick fence's info string has no backtick.
  assert.deepEqual(fenced(["    ```", "``` a`b", "c"]), [false, false, false]);

  const pages = guidePages("# G\n\n````\n```\n## Not a page\n```\n````\n", "g.md", "/", "");
  assert.equal(pages.length, 1);
  assert.match(pages[0].body, /## Not a page/);
});

test("repeated headings are numbered as GitHub numbers them, and pages keep their own", () => {
  const guide = [
    "# Guide",
    "[one](#example) [two](#example-1) [setup](#setup-1)",
    "## Setup",
    "### Example",
    "## Setup",
    "### Example",
    "### Example",
    "[back](#example-2)",
  ].join("\n");
  const pages = guidePages(guide, "docs/guide.md", "/", "");
  assert.deepEqual(
    pages.map((p) => p.id),
    ["docs/setup", "docs/setup-1"],
  );
  // The introduction is on the first section's page, so its first Example is a local anchor.
  assert.match(pages[0].body, /\[one\]\(#example\)/);
  // On its own page, the second section's first Example is its first.
  assert.match(pages[0].body, /\[two\]\(\/docs\/setup-1\/#example\)/);
  assert.match(pages[0].body, /\[setup\]\(\/docs\/setup-1\/\)/);
  assert.match(pages[1].body, /\[back\]\(#example-1\)/);
});

test("the introduction's headings are numbered with the first section's, on the page they share", () => {
  const pages = guidePages(
    "# G\n### Note\n## A\n### Note\n[second](#note-1)\n",
    "docs/guide.md",
    "/",
    "",
  );
  assert.match(pages[0].body, /\[second\]\(#note-1\)/);
});

test("a summary is the first sentence of prose, past code, lists and reference definitions", () => {
  assert.equal(summary("```sh\nrun it\n```\n\nIt runs. Then more."), "It runs.");
  // Going on from the command above it, it starts its sentence.
  assert.equal(summary("```sh\nx\n```\n\nwrites the files. More."), "Writes the files.");
  assert.equal(
    summary("[x]: https://host/\n\n+ an item\n* another\n1. a step\n\nProse here."),
    "Prose here.",
  );
  assert.equal(
    summary("Use one (e.g. a SWF, i.e. a file) here. Then."),
    "Use one (e.g. a SWF, i.e. a file) here.",
  );
  assert.equal(
    summary("Plain [link](x.md), `code` and *emphasis*: more."),
    "Plain link, code and emphasis.",
  );
});

test("headings move together to their top level, code left as it is", () => {
  assert.equal(
    topHeading("### A\ntext\n#### B\n```sh\n# a comment\n```\n### C", 2),
    "## A\ntext\n### B\n```sh\n# a comment\n```\n## C",
  );
  assert.equal(topHeading("no headings", 2), "no headings");
});
