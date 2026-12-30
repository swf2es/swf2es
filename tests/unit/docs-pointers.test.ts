// Comments send their reader to a passage of the docs by its file and
// heading, docs/avm1.md, "Text fields" for one. Each must be there: a
// heading, with or without its number, or a paragraph's bold first words.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PLACES = ["packages", "apps", "tests", "tools", "oracle", "as3", "docs"];
/** What is made, installed or somebody else's. */
const PASSED = new Set(["node_modules", "dist", "dist-test", "out", "ruffle", "avmplus", "abcs"]);
const SOURCE = /\.(ts|zig|as|md|astro)$/;

function* sources(folder: string): Generator<string> {
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!PASSED.has(entry.name) && !entry.name.startsWith(".")) {
        yield* sources(path);
      }
    } else if (entry.isFile() && SOURCE.test(entry.name)) {
      yield path;
    }
  }
}

const plain = (name: string) => name.replace(/`|\.$/g, "").trim();

/** The headings of `doc` and its bold first words, null for no such file. */
const passages = new Map<string, Set<string> | null>();
function passagesOf(doc: string): Set<string> | null {
  let found = passages.get(doc);
  if (found === undefined) {
    found = null;
    if (existsSync(join(root, doc))) {
      const text = readFileSync(join(root, doc), "utf8");
      found = new Set();
      for (const [, heading] of text.matchAll(/^#+ +(.*)$/gm)) {
        found.add(plain(heading)).add(plain(heading.replace(/^\d+\. /, "")));
      }

      for (const [, bold] of text.matchAll(/^\s*(?:- |\d+\. )?\*\*([^*]+)\*\*/gm)) {
        found.add(plain(bold.replace(/\s+/g, " ")));
      }
    }

    passages.set(doc, found);
  }

  return found;
}

test("every passage of the docs a comment names is there", () => {
  const stale: string[] = [];
  let named = 0;
  for (const place of PLACES) {
    for (const path of sources(place)) {
      // A comment's lines joined, as a name may go on in the next.
      const text = readFileSync(join(root, path), "utf8").replace(/\n\s*(?:\/\/[/!]?|\*)? ?/g, " ");
      for (const [, doc, name] of text.matchAll(/(docs\/[\w./-]+\.md),? \(?"([^"]{2,80})"/g)) {
        named++;
        if (passagesOf(doc)?.has(plain(name)) !== true) {
          stale.push(`${path}: ${doc}, "${name}"`);
        }
      }
    }
  }

  assert.ok(named > 100, `${named} found`);
  assert.deepEqual(stale, []);
});
