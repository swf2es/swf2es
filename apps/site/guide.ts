// The site's guide pages, from docs/guide.md as the repository keeps it, so
// that there is one copy: each `##` section a page of its own, in order, its
// introduction at the top of the first (its `#` title is the site's "Guide"). Links to other
// files of the repository go to them on GitHub, and links to a heading of
// the guide to the page that has it.
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path/posix";
import type { Loader } from "astro/loaders";

/** The guide, by its path in the repository. */
const GUIDE = "docs/guide.md";

export interface GuidePage {
  /** Its path under the site, "docs/<slug>" by its section's heading ("docs" for a guide of none). */
  id: string;
  title: string;
  /** Its place in the guide, from 0. */
  order: number;
  body: string;
  /** Its section's first sentence as plain text, for llms.txt. */
  summary: string;
}

/**
 * The first sentence of `markdown`'s first paragraph of prose, as plain text, at most about
 * 200 characters. After Sxip's, from the site's redesign.
 */
export function summary(markdown: string): string {
  const lines = markdown.split("\n");
  const code = fenced(lines);
  // Its paragraphs of prose, not its code, headings, quotes, tables or lists, and whether each
  // goes on mid-sentence from a code block above it.
  const paragraphs: { lines: string[]; goesOn: boolean }[] = [];
  let current: string[] = [];
  let afterCode = false;

  for (const [i, line] of lines.entries()) {
    // Not a list item (1., *, +) nor a link's reference definition ([label]: url).
    const prose =
      !code[i] &&
      /^[^\s#>|<-]/.test(line) &&
      !/^(\d+\.|\*|\+)\s/.test(line) &&
      !/^\[[^\]]+\]:/.test(line);
    if (prose) {
      if (current.length === 0) {
        paragraphs.push({ lines: current, goesOn: afterCode && /^[a-z]/.test(line) });
      }
      current.push(line.trim());
    } else {
      current = [];
    }

    if (line.trim() !== "") {
      afterCode = code[i];
    }
  }

  const first = paragraphs[0] ?? { lines: [], goesOn: false };
  const plain = first.lines
    .join(" ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/[*_]{1,2}([^*_]+)[*_]{1,2}/g, "$1");
  // One that goes on from the command above it ("writes TypeScript declarations…") starts its
  // sentence here.
  const text = first.goesOn ? plain.charAt(0).toUpperCase() + plain.slice(1) : plain;
  // "e.g." and "i.e." end no sentence: they are held aside while it is cut.
  const held = text.replace(/\b(?:e\.g|i\.e)\./g, (abbreviation) =>
    abbreviation.replaceAll(".", "\u0000"),
  );
  const sentence = (/^.*?[.!?:](?=\s|$)/.exec(held)?.[0] ?? held)
    .replace(/:$/, ".")
    .replaceAll("\u0000", ".");
  if (sentence.length <= 200) {
    return sentence;
  }

  return `${sentence.slice(0, sentence.lastIndexOf(" ", 197))}…`;
}

/** A heading's anchor as GitHub and Astro make it, before a repeated one is numbered. */
function slug(heading: string): string {
  return heading
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** Anchors for the headings of one document, a repeated one numbered as GitHub does: x, x-1, x-2. */
function slugger(): (heading: string) => string {
  const occurrences = new Map<string, number>();
  return (heading) => {
    const plain = slug(heading);
    let anchor = plain;

    while (occurrences.has(anchor)) {
      const n = (occurrences.get(plain) ?? 0) + 1;
      occurrences.set(plain, n);
      anchor = `${plain}-${n}`;
    }

    occurrences.set(anchor, 0);
    return anchor;
  };
}

/**
 * Whether each of `lines` is in a fenced code block, its fences included: a
 * fence of three or more backticks or tildes, indented up to three spaces,
 * closes only on a fence of the same character at least as long.
 */
export function fenced(lines: string[]): boolean[] {
  let open: { char: string; length: number } | null = null;
  return lines.map((line) => {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open === null) {
      // A backtick fence's info string has no backtick.
      if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
        open = { char: fence[1][0], length: fence[1].length };
        return true;
      }

      return false;
    }

    const closes =
      fence !== null &&
      fence[1][0] === open.char &&
      fence[1].length >= open.length &&
      fence[2].trim() === "";
    if (closes) {
      open = null;
    }

    return true;
  });
}

/** An ATX heading's level and text. */
function heading(line: string): [number, string] | null {
  const match = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
  return match ? [match[1].length, match[2]] : null;
}

/** `markdown` with its headings outside code moved up or down together, its highest at `top`. */
export function topHeading(markdown: string, top: number): string {
  const lines = markdown.split("\n");
  const code = fenced(lines);
  const levels = lines.map((line, i) => (code[i] ? null : heading(line)?.[0]) ?? null);
  const highest = Math.min(...levels.filter((level) => level !== null));
  if (!Number.isFinite(highest)) {
    return markdown;
  }

  return lines
    .map((line, i) => {
      const level = levels[i];
      return level === null
        ? line
        : line.replace(/^( {0,3})#+/, `$1${"#".repeat(Math.min(6, level - highest + top))}`);
    })
    .join("\n");
}

/**
 * The pages of `markdown`, the guide at `path` in the repository, its links
 * made to work under `base` (the site's base path) with `blob`, the prefix of
 * a file's URL on GitHub.
 */
export function guidePages(
  markdown: string,
  path: string,
  base: string,
  blob: string,
): GuidePage[] {
  const lines = markdown.split("\n");
  const code = fenced(lines);
  const anchorOf = slugger();
  const parts: { title: string; anchor: string; lines: string[] }[] = [
    { title: "", anchor: "", lines: [] },
  ];
  // Each heading, by its anchor on GitHub: the part it is in, and its anchor on that page,
  // where Astro numbers repeated headings afresh. A section's heading is its page's title.
  const targets = new Map<string, { part: number; anchor: string }>();
  let pageAnchor = slugger();

  for (const [i, line] of lines.entries()) {
    const found = code[i] ? null : heading(line);
    if (found === null) {
      parts[parts.length - 1].lines.push(line);
      continue;
    }

    const [level, text] = found;
    const anchor = anchorOf(text);
    if (level === 1 && parts.length === 1 && parts[0].title === "") {
      parts[0].title = text;
    } else if (level === 2) {
      // The introduction shares the first section's page, and so its numbering.
      if (parts.length > 1) {
        pageAnchor = slugger();
      }
      parts.push({ title: text, anchor, lines: [] });
    } else {
      parts[parts.length - 1].lines.push(line);
    }

    targets.set(anchor, { part: parts.length - 1, anchor: level <= 2 ? "" : pageAnchor(text) });
  }

  // Each section's own text, before the introduction joins the first: what its summary is of.
  const own = parts.slice(parts.length > 1 ? 1 : 0).map((part) => part.lines.join("\n"));
  // The introduction goes at the top of the first section's page, under that section's title: a
  // page of its own would only list the sections, which the sidebar lists already.
  if (parts.length > 1) {
    const [intro, first] = [parts[0], parts[1]].map((part) => part.lines.join("\n").trim());
    parts[1].lines = [intro, "", first];
    parts.shift();
    for (const target of targets.values()) {
      target.part = Math.max(0, target.part - 1);
    }
  }

  // GitHub's anchors are unique in the guide, so a section's makes its page's path.
  const pages = parts.map(({ title, anchor, lines }, order) => ({
    id: anchor === "" ? "docs" : `docs/${anchor}`,
    title: title || "Guide",
    order,
    body: lines.join("\n").trim(),
    summary: summary(own[order] ?? lines.join("\n")) || title || "Guide",
  }));
  const dir = dirname(path);
  const link = (target: string, from: number): string => {
    // A scheme (https:, mailto:) or another host (//host/x) is somewhere else.
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) {
      return target;
    }

    const hash = target.indexOf("#");
    const file = hash < 0 ? target : target.slice(0, hash);
    const anchor = hash < 0 ? "" : target.slice(hash + 1);
    // GitHub takes a path from the root as one from the repository's root.
    const repository = file.startsWith("/") ? normalize(file.slice(1)) : normalize(join(dir, file));
    if (file !== "" && repository !== path) {
      return `${blob}${repository}${hash < 0 ? "" : `#${anchor}`}`;
    }

    const to = targets.get(anchor);
    if (to === undefined) {
      return `#${anchor}`;
    }

    if (to.part === from && to.anchor !== "") {
      return `#${to.anchor}`;
    }

    return `${base}${pages[to.part].id}/${to.anchor ? `#${to.anchor}` : ""}`;
  };

  for (const page of pages) {
    page.body = rewriteLinks(page.body, (target) => link(target, page.order));
  }

  return pages;
}

/** `line` cut into the text between code spans (even indices) and the code spans (odd). */
function codeSpans(line: string): string[] {
  const parts: string[] = [];
  const runs = [...line.matchAll(/`+/g)];
  let text = 0;

  for (let i = 0; i < runs.length; i++) {
    // A span closes on the next run of as many backticks, no more and no fewer.
    const open = runs[i];
    const close = runs.findIndex((run, j) => j > i && run[0].length === open[0].length);
    if (close < 0) {
      continue;
    }

    const end = (runs[close].index ?? 0) + runs[close][0].length;
    parts.push(line.slice(text, open.index), line.slice(open.index, end));
    text = end;
    i = close;
  }

  parts.push(line.slice(text));

  return parts;
}

/** A link's destination, bare or in <>, and its title, if it has one. */
const DESTINATION = String.raw`(<[^<>\n]*>|[^\s()<>]+)(\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?`;
const INLINE = new RegExp(String.raw`\]\(\s*${DESTINATION}\s*\)`, "g");
const DEFINITION = new RegExp(String.raw`^( {0,3}\[[^\]]+\]:[ \t]*)${DESTINATION}(.*)$`);

/**
 * `markdown` with the destination of each link outside code replaced, inline
 * ([x](to "title"), [x](<to>)) and by reference definition ([x]: to).
 */
export function rewriteLinks(markdown: string, replace: (target: string) => string): string {
  const lines = markdown.split("\n");
  const code = fenced(lines);
  const destination = (to: string) =>
    to.startsWith("<") ? `<${replace(to.slice(1, -1))}>` : replace(to);

  return lines
    .map((line, i) => {
      if (code[i]) {
        return line;
      }

      const definition = DEFINITION.exec(line);
      if (definition) {
        const [, label, to, title = "", rest] = definition;
        return `${label}${destination(to)}${title}${rest}`;
      }

      const parts = codeSpans(line);

      for (let j = 0; j < parts.length; j += 2) {
        parts[j] = parts[j].replace(
          INLINE,
          (_, to: string, title = "") => `](${destination(to)}${title})`,
        );
      }

      return parts.join("");
    })
    .join("\n");
}

/** The guide's pages, read from the repository at `root`. */
export function readGuide(root: string, base: string, blob: string): GuidePage[] {
  return guidePages(readFileSync(join(root, GUIDE), "utf8"), GUIDE, base, blob);
}

/**
 * A content loader of the guide's pages, for Starlight's docs collection.
 * The sidebar lists them by their ids (astro.config.ts): they have no file
 * under the collection's directory for Starlight to list them by.
 */
export function guideLoader(options: { root: string; blob: string }): Loader {
  return {
    name: "swf2es-guide",
    async load({ store, parseData, renderMarkdown, generateDigest, config, watcher }) {
      const file = join(options.root, GUIDE);
      const base = config.base.endsWith("/") ? config.base : `${config.base}/`;
      const sync = async () => {
        store.clear();

        for (const page of readGuide(options.root, base, options.blob)) {
          // The section's h2 became the page title; its children now follow that h1.
          const body = topHeading(page.body, 2);
          const rendered = await renderMarkdown(body);
          // A page without headings of its own would list only "Overview" beside its text.
          // Starlight lists h2 and h3.
          const tableOfContents = (rendered.metadata?.headings ?? []).some(
            ({ depth }) => depth === 2 || depth === 3,
          );
          const data = await parseData({
            id: page.id,
            data: { title: page.title, tableOfContents },
          });
          store.set({
            id: page.id,
            data,
            body,
            digest: generateDigest(body),
            rendered,
          });
        }
      };

      watcher?.add(file);
      watcher?.on("change", (changed) => {
        if (changed === file) {
          void sync();
        }
      });

      await sync();
    },
  };
}
