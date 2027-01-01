// The desktop app's AIR applications opened packed, in node
// (apps/desktop/src/main/air-package.ts): a package unpacked into a
// directory of its own, the application launched from there as one unpacked
// by hand, and the directory gone once it no longer plays.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { airLaunch, isAirFile, statOf } from "../../apps/desktop/src/main/air.ts";
import {
  AirPackages,
  type UnpackedAir,
  unusableName,
} from "../../apps/desktop/src/main/air-package.ts";
import { zip } from "../zip-writer.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "swf2es-air-package-")));
after(() => rmSync(home, { recursive: true, force: true }));

const packages = join(home, "air-packages");
const descriptor = (id: string) =>
  `<application><id>${id}</id><initialWindow><content>bin/Main.swf</content></initialWindow></application>`;

/** An AIR package of the application `id` on disk, with `more` files; its path. */
function packed(id: string, more: { name: string; data: string; deflated?: boolean }[] = []) {
  const path = join(home, `${id.replace(/\W/g, "_")}.air`);
  writeFileSync(
    path,
    zip([
      { name: "META-INF/AIR/application.xml", data: descriptor(id), deflated: true },
      { name: "bin/Main.swf", data: "FWS content" },
      ...more,
    ]),
  );
  return path;
}

const launched = (unpacked: UnpackedAir) =>
  airLaunch({ ...unpacked, arguments: [] }, home, join(home, "user"), {
    documents: home,
    desktop: home,
    cache: home,
  });

test("a package runs from its directory as an application unpacked by hand", async () => {
  const air = new AirPackages(packages);
  const path = packed("org.example.app", [
    { name: "assets/", data: "" },
    { name: "assets/deep/ä b.txt", data: "beside", deflated: true },
  ]);
  const unpacked = (await air.unpack(path)) as UnpackedAir;
  assert.equal(unpacked.root, join(packages, "org.example.app"));
  const { content, url, launch } = launched(unpacked);
  assert.equal(readFileSync(content, "utf8"), "FWS content");
  assert.equal(url, "app:/bin/Main.swf");
  assert.equal(launch.directories.application, unpacked.root);
  const file = join(unpacked.root, "assets", "deep", "ä b.txt");
  assert.equal(readFileSync(file, "utf8"), "beside");
  // When the package says it was changed, not when it was unpacked.
  assert.equal(statSync(file).mtimeMs, new Date(2026, 10, 7, 12, 34, 56).getTime());
  assert.equal(statOf(join(unpacked.root, "assets"))?.directory, true);

  // Opened again as it plays: another directory, which its own then gives way to. What the
  // application keeps is in the same place from both.
  air.play(unpacked.root);
  const again = (await air.unpack(path)) as UnpackedAir;
  assert.notEqual(again.root, unpacked.root);
  assert.equal(
    launched(again).launch.directories.applicationStorage,
    launch.directories.applicationStorage,
  );
  assert.ok(existsSync(file), "the one playing keeps its files");
  air.play(again.root);
  assert.deepEqual(readdirSync(packages), ["org.example.app-2"]);
  air.play(null);
  assert.deepEqual(readdirSync(packages), []);
  assert.ok(existsSync(launch.directories.applicationStorage), "its storage stays");
});

test("no name in a package leads out of its directory", async () => {
  const air = new AirPackages(join(home, "slip", "in", "air-packages"));
  const unpacked = (await air.unpack(
    packed("org.example.slip", [
      { name: "../../evil.txt", data: "evil" },
      { name: "bin/../../../evil.txt", data: "evil" },
      { name: "..\\evil.txt", data: "evil" },
      { name: "/rooted.txt", data: "rooted" },
    ]),
  )) as UnpackedAir;
  assert.deepEqual(readdirSync(unpacked.root).sort(), ["META-INF", "bin", "rooted.txt"]);
  assert.deepEqual(readdirSync(join(home, "slip")), ["in"]);
  assert.deepEqual(readdirSync(join(home, "slip", "in")), ["air-packages"]);
  assert.deepEqual(readdirSync(join(home, "slip", "in", "air-packages")), ["org.example.slip"]);

  // Nor does an id: a name of its own under the packages' directory.
  for (const [n, id] of ["..", ".", "../../up", "a/b"].entries()) {
    const own = new AirPackages(join(home, `ids-${n}`, "air-packages"));
    const { root } = (await own.unpack(packed(id))) as UnpackedAir;
    assert.equal(join(root, ".."), join(home, `ids-${n}`, "air-packages"), id);
    assert.match(root, /[/\\][\w.-]+$/);
    assert.deepEqual(readdirSync(join(home, `ids-${n}`)), ["air-packages"]);
  }

  // Windows reads these as a drive, a file's stream and another file.
  for (const name of ["C:", "a.txt:stream", "a.", "a ", "a\u0001", "a?"]) {
    assert.equal(unusableName(name, true), true, name);
    assert.equal(unusableName(name, false), false, name);
  }

  assert.equal(unusableName("ä b-1.2.txt", true), false);
});

test("a package that cannot be unpacked says why and leaves nothing", async () => {
  const air = new AirPackages(join(home, "broken"));
  const left = () => (existsSync(join(home, "broken")) ? readdirSync(join(home, "broken")) : []);
  const write = (name: string, bytes: Uint8Array | string) => {
    writeFileSync(join(home, name), bytes);
    return join(home, name);
  };
  await assert.rejects(air.unpack(join(home, "gone.air")), /ENOENT/);
  await assert.rejects(
    air.unpack(write("text.air", "not a package at all, at any length")),
    /ZIP/i,
  );
  await assert.rejects(
    air.unpack(write("plain.zip", zip([{ name: "Main.swf", data: "FWS" }]))),
    /no AIR application descriptor/,
  );
  // A file where another file's directory should be, found with some of it written.
  await assert.rejects(
    air.unpack(
      packed("org.example.clash", [
        { name: "a", data: "file" },
        { name: "a/b", data: "in it" },
      ]),
    ),
  );
  assert.deepEqual(left(), []);

  // Something else opened as it unpacks.
  let asked = 0;
  assert.equal(await air.unpack(packed("org.example.late"), () => ++asked < 2), null);
  assert.deepEqual(left(), []);
});

test("what a crash left is removed as the app starts", async () => {
  const root = join(home, "crashed");
  mkdirSync(join(root, "org.example.old", "bin"), { recursive: true });
  writeFileSync(join(root, "org.example.old", "bin", "Main.swf"), "old");
  const air = new AirPackages(root);
  air.clear();
  assert.equal(existsSync(root), false);
  // And a package unpacks after it.
  assert.ok(await air.unpack(packed("org.example.next")));
});

test("an AIR application is told by its name alone, which no SWF's passes for", () => {
  for (const name of ["a-app.xml", "a.AIR", "a.zip"]) {
    assert.equal(isAirFile(name), true, name);
  }

  assert.equal(isAirFile("a.air.swf"), false);
  assert.equal(isAirFile("a.bin"), false);
});
