// llms.txt and llms-full.txt, as llmstxt.org lays them out, for language models: what swf2es is
// and whose, each page of the guide with its first sentence, and the guide whole. Built from
// docs/guide.md as the guide's pages are (guide.ts, through astro.config.ts), at the site's
// address from SITE_ORIGIN and SITE_BASE (facts.ts). After Sxip's, from the site's redesign.
import guide from "virtual:swf2es/guide";
import { REPOSITORY } from "./site.ts";

interface Page {
  id: string;
  title: string;
  summary: string;
  body: string;
}

const { site, pages } = guide as { site: string; pages: Page[] };

/** The index: a title, a summary, a paragraph, and the guide's pages and others as lists. */
export function index(): string {
  const list = pages.map((page) => `- [${page.title}](${site}${page.id}/): ${page.summary}`);
  return `# swf2es

> swf2es plays SWF files in the browser, with no plug-in. It compiles their ActionScript 1, 2 and
> 3 to JavaScript as they load and draws them with WebGL 2.

swf2es is an open source project under the Apache-2.0 licence.
Its source is at ${REPOSITORY} and its site at ${site}.
On npm it is the \`swf2es\` browser build and the packages under \`@swf2es/\`: \`@swf2es/web\`
(the \`<swf2es-player>\` element), \`@swf2es/cli\` (the \`swf2es\` command) and
\`@swf2es/desktop\` (the desktop app).
It is a separate project from Ruffle and from Adobe's Flash Player.

## Guide

${list.join("\n")}

## Optional

- [Compatibility](${site}compatibility/): How much of ActionScript and Flash Player swf2es runs, worked out from its test results as the site builds.
- [Player](${site}play/): Plays a SWF in the browser. Nothing is uploaded.
- [Source](${REPOSITORY}): The repository, with the architecture notes in docs/.
- [Everything in one file](${site}llms-full.txt): The guide as Markdown.
`;
}

/** The guide whole: each page under its title and its address, split by rules. */
export function full(): string {
  return pages
    .map((page) => `# ${page.title}\n\nFrom ${site}${page.id}/\n\n${page.body}\n`)
    .join("\n---\n\n");
}

/** A response of `text` as Markdown, which llms.txt is, served as plain text. */
export const text = (body: string) =>
  new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
