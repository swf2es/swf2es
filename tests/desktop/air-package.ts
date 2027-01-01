// The desktop app's AIR applications opened packed, end to end: an AIR
// package (.air) named on the command line, a ZIP of its folder named by a
// second start, and one dropped on the window each run, their files on the
// disk under app:/ and by their native paths, the application's storage the
// same in all. What it was unpacked to goes as another opens and as the app
// quits. A file that cannot be opened is said in the window, and what plays
// plays on.
// Skipped, saying why, where Electron was not downloaded
// (pnpm --filter @swf2es/desktop fetch-electron).
//
//   node tests/desktop/air-package.ts
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { missing } from "../../apps/desktop/src/launch/electron.ts";
import { bare } from "../player/cases/common.ts";
import { libraryAbcs } from "../player/libraries.ts";
import { compileScripts } from "../player/scripts.ts";
import { zip } from "../zip-writer.ts";
import { type App, display, withApp } from "./app.ts";

const why = missing();
if (why) {
  console.log(`desktop AIR package test: skipped. ${why}`);
  process.exit(0);
}

const out = fileURLToPath(new URL("out/air-package/", import.meta.url));
const libraries = fileURLToPath(new URL("out/libraries/", import.meta.url));
mkdirSync(out, { recursive: true });
libraryAbcs(libraries);
const source = readFileSync(new URL("./AirPackaged.as", import.meta.url), "utf8");
const abc = compileScripts([{ name: "AirPackaged", source }], out).get("AirPackaged") as Uint8Array;
const files = (descriptor: string, folder = "") =>
  zip([
    {
      name: folder + descriptor,
      data: `<application xmlns="http://ns.adobe.com/air/application/51.3"><id>org.swf2es.packaged</id><filename>Packaged</filename><versionNumber>1.0</versionNumber><initialWindow><content>AirPackaged.swf</content><width>320</width><height>200</height></initialWindow></application>`,
      deflated: true,
    },
    { name: `${folder}AirPackaged.swf`, data: bare(abc, 1, "AirPackaged", 100, 50) },
    { name: `${folder}data/hello.txt`, data: "from the package", deflated: true },
  ]);
const write = (name: string, bytes: Uint8Array | string) => {
  writeFileSync(`${out}${name}`, bytes);
  return `${out}${name}`;
};
const air = write("App.air", files("META-INF/AIR/application.xml"));
const folder = write("folder.zip", files("Packaged-app.xml", "Packaged/"));
const other = write("other.zip", zip([{ name: "Main.swf", data: "FWS" }]));
const text = write("notes.txt", "no SWF at all");
// The app's messages on stderr in place of dialogs, which nobody here answers: each is answered
// with its first button, Run where it asks. Set before the app's own code runs, for what it says
// of its command line.
const stub = write(
  "dialogs.cjs",
  `if (process.type === "browser") {
    const stub = () => {
      let electron;
      try {
        electron = require("electron");
      } catch {
        setImmediate(stub);
        return;
      }

      electron.dialog.showMessageBox = async (_window, { message, detail }) => {
        process.stderr.write("dialog: " + message + " " + detail + "\\n");
        return { response: 0 };
      };
      globalThis.quitApp = () => (setTimeout(() => electron.app.quit()), true);
    };
    setImmediate(stub);
  }`,
);

const settings = {
  ...(process.env.SWF2ES_PLAYERGLOBAL === "adobe"
    ? { playerglobal: `${libraries}playerglobal-adobe.abc` }
    : {}),
  recent: [],
};
const screen = await display();
const env = { ...screen.env, NODE_OPTIONS: `--require=${JSON.stringify(stub)}` };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const drop = async ({ devtools }: App, path: string) => {
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await devtools.send("Input.dispatchDragEvent", {
      type,
      x: 100,
      y: 100,
      data: { items: [], files: [path], dragOperationsMask: 1 },
    });
  }
};

try {
  await withApp(env, settings, [air, "--inspect=0", "--", "one", "two words"], async (app) => {
    const { stdout, stderr, until, again, main, userData } = app;
    const packages = join(userData, "air-packages");
    const unpacked = () => (existsSync(packages) ? readdirSync(packages) : []);
    /** The `n`th run's traces, once it has loaded its file. */
    const run = async (n: number) => {
      await until(
        `run ${n}`,
        () => stdout.filter((l) => l === "packaged: loaded from the package").length === n,
      );
      const traces = stdout.filter((l) => l.startsWith("packaged: "));
      const own = traces.slice(traces.lastIndexOf("packaged: url app:/AirPackaged.swf"));
      const [directory] = own.splice(1, 1);
      // One directory on disk, the one it runs from, which its files are read from.
      assert.equal(unpacked().length, 1, unpacked().join());
      assert.equal(directory, `packaged: directory ${join(packages, unpacked()[0])}`);
      return own.sort();
    };
    const expected = (n: number, args: string) => [
      "packaged: file true true from the package",
      `packaged: invoke ${args}`,
      "packaged: loaded from the package",
      `packaged: run ${n}`,
      "packaged: url app:/AirPackaged.swf",
    ];
    assert.deepEqual(await run(1), expected(1, "one|two words"));

    assert.equal(await again([folder]), 0);
    assert.deepEqual(await run(2), expected(2, ""));

    // Chosen in passing, it is asked about first.
    await drop(app, air);
    assert.deepEqual(await run(3), expected(3, ""));
    const said = () =>
      stderr()
        .split("\n")
        .filter((l) => l.startsWith("dialog: "));
    // The command line had it in the recent list, which a drop of it is not asked for again.
    assert.deepEqual(said(), []);

    // What cannot be opened says so, and the application plays on.
    const playing = unpacked();
    const refusals: [string, RegExp][] = [
      [other, /^dialog: other\.zip could not be opened\. no AIR application descriptor/],
      [text, /^dialog: notes\.txt is not a SWF or an AIR application\. /],
      [`${out}gone.air`, /^dialog: gone\.air could not be opened\. ENOENT/],
      [`${out}gone.swf`, /^dialog: gone\.swf could not be opened\. There is no file /],
    ];
    for (const [i, [path, message]] of refusals.entries()) {
      assert.equal(await again([path]), 0);
      await until(`${path} refused`, () => said().length === i + 1);
      assert.match(said()[i], message);
    }

    await drop(app, other);
    await until("the drop's question and refusal", () => said().length === refusals.length + 2);
    assert.match(said()[refusals.length], /^dialog: Run other\.zip as an AIR application\?/);
    assert.match(said()[refusals.length + 1], refusals[0][1]);
    assert.deepEqual(unpacked(), playing);

    assert.equal(await main("quitApp()"), true);
    for (let waited = 0; existsSync(packages); waited += 100) {
      assert.ok(waited < 30_000, `still there after the app quit: ${unpacked().join()}`);
      await sleep(100);
    }

    // What it kept outlives the directory it ran from.
    assert.equal(
      readFileSync(join(userData, "air", "org.swf2es.packaged", "Local Store", "runs.txt"), "utf8"),
      "3",
    );
  });

  // Named on the first command line, with nothing playing yet.
  await withApp(env, settings, ["--software-gl", text], async ({ stderr, until }) => {
    await until("the file refused", () =>
      stderr().includes("dialog: notes.txt is not a SWF or an AIR application."),
    );
  });
  console.log("desktop AIR package test: ok");
} finally {
  screen.stop();
}
