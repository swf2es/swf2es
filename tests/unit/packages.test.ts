// What the published packages carry besides their code: the repository's
// LICENSE and the notices of what each holds from elsewhere, as
// tools/notices.ts writes them, a `license` that says as much, and the
// avmplus ABCs embedded in them as the submodule has them
// (tools/avmplus-libraries.ts). tests/packages packs and installs them.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { builtinLibrary } from "@swf2es/runtime/avm2";
import { shellToplevelLibrary } from "../../packages/cli/dist/shell-toplevel-library.js";
import { VERSION } from "../../packages/player/dist/version.js";
import { abcOf, embedded, LIBRARIES } from "../../tools/avmplus-libraries.ts";
import {
  APP_DEPENDENCIES,
  BUNDLED_PACKAGES,
  expected,
  type Origin,
  origins,
  PUBLIC_PACKAGES,
  PUBLISHED,
  spdx,
  THREAD_PACKAGES,
} from "../../tools/notices.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const skip = !existsSync(`${root}oracle/avmplus/generated/builtin.abc`) && "oracle/avmplus missing";
const packageJson = (name: string) =>
  JSON.parse(readFileSync(`${root}packages/${name}/package.json`, "utf8"));

test("every package is published, and tools/notices.ts knows them all", () => {
  const packages = readdirSync(`${root}packages`).filter((name) =>
    existsSync(`${root}packages/${name}/package.json`),
  );
  assert.deepEqual(packages.sort(), [...PUBLIC_PACKAGES].sort());
  for (const name of PUBLIC_PACKAGES) {
    assert.ok(!packageJson(name).private, name);
  }
});

test("the packages are at one version, which is the one the player says it is", () => {
  const versions = PUBLISHED.map(
    (dir) => JSON.parse(readFileSync(`${root}${dir}/package.json`, "utf8")).version,
  );
  assert.deepEqual(
    [...new Set(versions)],
    [VERSION],
    "set it with node tools/version.ts <version>, then pnpm build",
  );
});

test("each package's LICENSE and LICENSE.third-party are tools/notices.ts's", { skip }, () => {
  for (const [path, text] of expected()) {
    const file = root + path;
    assert.ok(
      existsSync(file) && readFileSync(file, "utf8") === text,
      `${path} is stale: run node tools/notices.ts --update`,
    );
  }
});

test("each package's license names what it holds, and it ships its notices", { skip }, () => {
  for (const name of PUBLIC_PACKAGES) {
    const pkg = packageJson(name);
    assert.equal(pkg.license, spdx(name), name);
    assert.equal(
      pkg.files.includes("LICENSE.third-party"),
      existsSync(`${root}packages/${name}/LICENSE.third-party`),
      name,
    );
    assert.deepEqual(
      pkg.repository,
      {
        type: "git",
        url: "git+https://github.com/swf2es/swf2es.git",
        directory: `packages/${name}`,
      },
      name,
    );
  }
});

test("the desktop app's notices are those of every dependency from elsewhere it loads", () => {
  const pkg = JSON.parse(readFileSync(`${root}apps/desktop/package.json`, "utf8"));
  const loaded = Object.keys(pkg.dependencies).filter(
    (name) => !name.startsWith("@swf2es/") && name !== "electron",
  );
  assert.deepEqual(loaded.sort(), [...APP_DEPENDENCIES.desktop].sort());
  const notices = readFileSync(`${root}apps/desktop/LICENSE.third-party`, "utf8");
  for (const name of loaded) {
    const license = readFileSync(`${root}apps/desktop/node_modules/${name}/LICENSE`, "utf8");
    assert.ok(notices.includes(license), `${name}'s LICENSE`);
  }

  assert.ok(pkg.files.includes("LICENSE.third-party"));
  // It holds none of their code: its own licence is the repository's.
  assert.equal(pkg.license, "Apache-2.0");
});

// What a file's header says it comes from.
const MARKERS: [Origin, RegExp][] = [
  ["avmplus", /mozilla\.org\/MPL\/2\.0/],
  ["ruffle", /Ruffle[\s/*]*LLC/],
  ["w3c", /W3C®/],
  ["assemblyscript", /Copyright the[\s/]*AssemblyScript[\s/]*authors/],
];

function headerOrigins(dir: string): Set<Origin> {
  const found = new Set<Origin>();
  if (!existsSync(dir)) {
    return found;
  }

  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!/\.(ts|zig|c)$/.test(file)) {
      continue;
    }

    const text = readFileSync(join(dir, file), "utf8");
    for (const [origin, marker] of MARKERS) {
      if (marker.test(text)) {
        found.add(origin);
      }
    }
  }

  return found;
}

const sourcesOf = (name: string) => [`${root}packages/${name}/src`];
// codegen's zig/ is compiled into codegen.wasm, which codegen and the
// browser build ship; player-hosts' dist/thread/ holds codegen's modules alone.
const shipsWasm = (name: string) => name === "codegen" || name === "swf2es";

test("each package's notices cover what its files' headers say came from elsewhere", () => {
  // native's notices are its build's, which checks them against what it compiles.
  for (const name of PUBLIC_PACKAGES.filter((n) => n !== "native")) {
    // player-hosts' dist/thread/ holds the modules of the others, and swf2es' bundle theirs.
    const others = (list: string[]) => [name, ...list.filter((n) => n !== "native")];
    const held =
      name === "player-hosts"
        ? others(THREAD_PACKAGES)
        : name === "swf2es"
          ? others(BUNDLED_PACKAGES)
          : [name];
    const dirs = held.flatMap(sourcesOf);
    if (shipsWasm(name)) {
      dirs.push(`${root}packages/codegen/zig/src`);
    }

    const found = new Set(dirs.flatMap((dir) => [...headerOrigins(dir)]));
    for (const origin of found) {
      assert.ok(origins(name).includes(origin), `${name} holds ${origin}'s code but no notice`);
    }
  }

  assert.ok(origins("player-hosts").includes("native"));
  assert.ok(origins("swf2es").includes("native"));
});

test("player-hosts' dist/thread/ holds the packages whose notices it carries", () => {
  const thread = `${root}packages/player-hosts/dist/thread`;
  const held = readdirSync(thread).filter((name) => name !== "player-hosts");
  assert.deepEqual(held.sort(), [...THREAD_PACKAGES].sort());
});

test("swf2es' bundle holds the packages whose notices it carries", () => {
  const dist = `${root}packages/swf2es/dist/`;
  const held = new Set<string>();
  for (const file of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".js.map")) {
      continue;
    }

    const { sources } = JSON.parse(readFileSync(dist + file, "utf8")) as { sources: string[] };
    for (const source of sources) {
      const match = source.match(/^webpack:\/\/swf2es\/\.\.\/([^/]+)\/dist\//);
      if (match) {
        held.add(match[1]);
      }
    }
  }

  assert.deepEqual([...held].sort(), [...BUNDLED_PACKAGES].sort());
});

test("swf2es' bundle and the Web Workers' tree hold the decoders loaded on demand apart from the rest", () => {
  for (const module of ["image", "video"]) {
    holdsApart(module);
  }
});

/** The bundle and the tree have @swf2es/native/<module> in a file of its own. */
function holdsApart(module: string): void {
  // A run from the middle of its binary, which no other module shares.
  const binary = readFileSync(`${root}packages/native/dist/${module}/binary.js`, "utf8");
  const start = binary.indexOf('"AGFzbQ') + 50_000;
  const marker = binary.slice(start, start + 64);
  const holding = (dist: string) => {
    assert.ok(existsSync(dist), `no ${dist}: pnpm build`);
    return readdirSync(dist, { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".js") && readFileSync(dist + file, "utf8").includes(marker),
    );
  };

  // One chunk, not the entries, which nothing but its import loads (tests/web/cdn.ts).
  const bundle = `${root}packages/swf2es/dist/`;
  const [chunk, ...more] = holding(bundle);
  assert.match(chunk, /^chunks\/[0-9a-f]+\.js$/);
  assert.deepEqual(more, []);
  const { sources } = JSON.parse(readFileSync(`${bundle + chunk}.map`, "utf8")) as {
    sources: string[];
  };
  for (const source of sources) {
    assert.ok(source.includes(`native/dist/${module}/`), `${chunk} holds it alone: ${source}`);
  }

  const thread = `${root}packages/player-hosts/dist/thread/`;
  assert.deepEqual(holding(thread), [`native/${module}/binary.js`]);
  const imported = new RegExp(`from\\s*"[^"]*/${module}/(index|binary)\\.js"`);
  for (const file of readdirSync(thread, { recursive: true, encoding: "utf8" })) {
    if (file.endsWith(".js") && !file.startsWith(`native/${module}/`)) {
      assert.doesNotMatch(readFileSync(thread + file, "utf8"), imported, file);
    }
  }
}

test("the embedded avmplus ABCs are the submodule's", { skip }, () => {
  for (const library of LIBRARIES) {
    const source = readFileSync(root + library.module, "utf8");
    assert.ok(
      Buffer.from(embedded(source)).equals(abcOf(library)),
      `${library.module} is stale: run node tools/avmplus-libraries.ts --update`,
    );
  }

  assert.ok(Buffer.from(builtinLibrary).equals(abcOf(LIBRARIES[0])));
  assert.ok(Buffer.from(shellToplevelLibrary).equals(abcOf(LIBRARIES[1])));
});
