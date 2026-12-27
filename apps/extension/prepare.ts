// Gathers in dist/public what the extension serves as plain files, which Vite copies as they are:
// static/, the browser build of swf2es (Manifest V3 forbids remote code, so every file is
// shipped) with its licences, and the two scripts that run where Vite's modules cannot: in the
// sandboxed frame and among a page's own.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

const path = (url: string) => fileURLToPath(new URL(url, import.meta.url));

/** The folder, made anew. */
export function prepare(): string {
  const to = path("./dist/public/");
  const swf2es = path("./node_modules/swf2es/");
  if (!existsSync(`${swf2es}dist/swf2es.js`)) {
    throw new Error("the browser build is missing: run `pnpm build` at the root first");
  }

  rmSync(to, { recursive: true, force: true });
  cpSync(path("./static/"), to, { recursive: true });
  // Without the source maps, most of its size.
  cpSync(`${swf2es}dist`, `${to}swf2es`, {
    recursive: true,
    dereference: true,
    filter: (file) => !file.endsWith(".map") && !file.endsWith(".tsbuildinfo"),
  });
  for (const licence of ["LICENSE", "LICENSE.third-party"]) {
    cpSync(swf2es + licence, `${to}swf2es/${licence}`);
  }

  for (const script of ["player/player", "page/ruffle"]) {
    mkdirSync(path(`./dist/public/${script}/..`), { recursive: true });
    const source = readFileSync(path(`./src/${script}.ts`), "utf8");
    writeFileSync(`${to}${script}.js`, stripTypeScriptTypes(source));
  }

  return to;
}
