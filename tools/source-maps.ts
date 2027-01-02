// Takes the comment that names a source map out of the built files whose maps
// their package leaves out of npm, as its `files` says ("!dist/**/binary.*.map"):
// those of generated sources, left out too for their size. A bundler that
// reads its dependencies' maps, as webpack's source-map-loader, warns of each
// one a file names that is not there, and tsc has no setting for a file. Run
// by `pnpm build` after tsc:
//
//   node tools/source-maps.ts
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED } from "./notices.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

for (const dir of PUBLISHED) {
  const cwd = join(root, dir);
  const { files } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as {
    files: string[];
  };
  const left = files.filter((file) => /^!.*\.map$/.test(file)).map((file) => file.slice(1));
  for (const map of globSync(left, { cwd })) {
    const file = join(cwd, map.slice(0, -".map".length));
    const text = readFileSync(file, "utf8");
    const unnamed = text.replace(/^\/\/# sourceMappingURL=.*$/m, "");
    if (unnamed !== text) {
      writeFileSync(file, unnamed);
    }
  }
}
