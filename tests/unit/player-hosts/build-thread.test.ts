// The Web Workers' script tree (packages/player-hosts/build-thread.ts):
// every module it imports is in it by a relative path, so that a worker,
// which sees no import map, loads it wherever the package is served.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const tree = fileURLToPath(new URL("../../../packages/player-hosts/dist/thread/", import.meta.url));

/** An import's or export's specifier: statements alone, as a comment may quote a "from". */
const STATEMENT = /^(?:import|export|})[^"\n]*\bfrom\s*"([^"]+)"/gm;

function modules(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? modules(join(dir, entry.name))
      : entry.name.endsWith(".js")
        ? [join(dir, entry.name)]
        : [],
  );
}

test("the worker script's modules import one another by relative paths within the tree", () => {
  assert.ok(existsSync(join(tree, "player-hosts/web-worker.js")), "no dist/thread/: pnpm build");
  const files = modules(tree);
  assert.ok(files.some((f) => f.endsWith("player/workers/thread.js")));
  assert.ok(files.some((f) => f.endsWith("player-hosts/web-raster-thread.js")));
  assert.ok(files.some((f) => f.endsWith("player-hosts/web-jpegxr-thread.js")));

  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const [, specifier] of source.matchAll(STATEMENT)) {
      assert.match(specifier, /^\.\.?\//, `${file} imports ${specifier}`);
      const target = resolve(dirname(file), specifier);
      assert.ok(target.startsWith(tree), `${file} imports ${specifier}, outside the tree`);
      assert.ok(existsSync(target), `${file} imports ${specifier}, which is not there`);
    }

    assert.doesNotMatch(source, /sourceMappingURL/, file);
  }
});

test("the JPEG XR worker's script is its decoder alone", () => {
  const seen = new Set<string>();
  const pending = [join(tree, "player-hosts/web-jpegxr-thread.js")];
  for (let file = pending.pop(); file; file = pending.pop()) {
    if (seen.has(file)) {
      continue;
    }

    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const [, specifier] of source.matchAll(STATEMENT)) {
      pending.push(resolve(dirname(file), specifier));
    }
  }

  // No player, renderer or runtime comes with it into a page's workers.
  const outside = [...seen]
    .map((file) => file.slice(tree.length))
    .filter((file) => !file.startsWith("native/"));
  assert.deepEqual(outside.sort(), [
    "player-hosts/web-jpegxr-thread.js",
    "player/bitmap/jpegxr-file.js",
    "player/jpegxr-thread.js",
  ]);
});

// The CPU drawer's raster threads import the native kernel alone.
test("the tree holds no CPU backend nor CPU drawer, which no worker imports", () => {
  assert.ok(existsSync(join(tree, "render/index.js")), "no dist/thread/: pnpm build");
  assert.ok(!existsSync(join(tree, "render/cpu")), "render/cpu is in the workers' tree");
  assert.ok(existsSync(join(tree, "player/player.js")), "no player in the tree");
  assert.ok(!existsSync(join(tree, "player/cpu")), "player/cpu is in the workers' tree");
});
