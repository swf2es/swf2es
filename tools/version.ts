// Sets the version of every published package (tools/notices.ts'
// PUBLISHED, the packages and the desktop app) at once, as they are released
// together: a page or a project takes them all at one version. The player's
// own copy of it (packages/player/src/version.ts), which its context menu
// shows, is set with them.
//
//   node tools/version.ts <version>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED } from "./notices.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = process.argv[2] ?? "";
// Semver's form, a prerelease's or build's suffix included.
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("usage: node tools/version.ts <version>, as 0.1.1 or 0.2.0-beta.1");
  process.exit(2);
}

/** Set the version `pattern` finds in `file`, in place, so that nothing else changes. */
function setVersion(file: string, pattern: RegExp): void {
  const path = join(root, file);
  const text = readFileSync(path, "utf8");
  if (!pattern.test(text)) {
    throw new Error(`${file} has no version to set`);
  }

  writeFileSync(
    path,
    text.replace(pattern, (_, before: string) => `${before}"${version}"`),
  );
}

for (const dir of PUBLISHED) {
  setVersion(`${dir}/package.json`, /^(\s*"version": )"[^"]*"/m);
}

setVersion("packages/player/src/version.ts", /^(export const VERSION = )"[^"]*"/m);

console.log(`${PUBLISHED.length} packages at ${version}`);
