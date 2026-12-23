// The repository's issue forms (.github/ISSUE_TEMPLATE) against the rules GitHub documents for
// them, as it says nothing of a form it refuses but in the repository's own pages: the form is
// just not offered. The links that fill the bug form in are held to its fields by
// tests/unit/site/report.test.ts and tests/desktop/about.test.ts.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../../.github/ISSUE_TEMPLATE/", import.meta.url));
const read = (file: string) => readFileSync(dir + file, "utf8");

interface Field {
  type: string;
  id: string;
  label: string;
  required: boolean;
}

/** A form's keys and its fields, from the plain YAML these are written in. */
function form(text: string): { keys: string[]; fields: Field[] } {
  const [head, ...blocks] = text.split(/^ {2}- type: /m);
  return {
    keys: [...head.matchAll(/^(\w+):/gm)].map(([, key]) => key),
    fields: blocks
      .map((block) => ({
        type: /^\w+/.exec(block)?.[0] ?? "",
        id: /^ {4}id: (.*)$/m.exec(block)?.[1] ?? "",
        label: /^ {6}label: (.*)$/m.exec(block)?.[1] ?? "",
        required: /^ {4}validations:\n {6}required: true$/m.test(block),
      }))
      .filter(({ type }) => type !== "markdown"),
  };
}

test("each form has what GitHub asks for, and fields told apart", () => {
  const files = readdirSync(dir).filter((file) => file !== "config.yml");
  assert.deepEqual(files.sort(), ["bug.yml", "feature.yml"]);
  for (const file of files) {
    const { keys, fields } = form(read(file));
    assert.deepEqual(keys, ["name", "description", "labels", "body"], file);
    for (const { type, id, label } of fields) {
      assert.match(type, /^(input|textarea)$/, file);
      assert.match(id, /^[\w-]+$/, file);
      assert.ok(label, `${file}: ${id}`);
    }

    for (const key of ["id", "label"] as const) {
      assert.equal(new Set(fields.map((f) => f[key].toLowerCase())).size, fields.length, file);
    }
  }
});

test("a problem's form requires what happened, where and the version alone", () => {
  assert.deepEqual(
    form(read("bug.yml"))
      .fields.filter(({ required }) => required)
      .map(({ id }) => id),
    ["happened", "where", "version"],
  );
});

test("a blank issue may still be opened", () => {
  assert.match(read("config.yml"), /^blank_issues_enabled: true$/m);
});
