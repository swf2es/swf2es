// What the desktop app says of itself (apps/desktop/src/main/about.ts): its version, the details
// it copies, the report it opens and the Help menu that offers them. smoke.ts has the app do it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildLabel,
  helpMenu,
  type Runtime,
  reportUrl,
  versionDetails,
} from "../../apps/desktop/src/main/about.ts";

const runtime = (platform: NodeJS.Platform, system: string): Runtime => ({
  platform,
  arch: "x64",
  versions: { electron: "44.10.2", chrome: "152.0.1.2" },
  getSystemVersion: () => system,
});

test("the label is the version, with the commit where launch.ts gives a checkout's", () => {
  assert.equal(buildLabel("0.1.66", "e33d2e3c5007"), "0.1.66 (e33d2e3c5007)");
  for (const none of [undefined, "", "0.1.66", "not a commit"]) {
    assert.equal(buildLabel("0.1.66", none), "0.1.66", String(none));
  }
});

test("the details name the versions, the system and its architecture", () => {
  assert.equal(
    versionDetails("0.1.66", runtime("win32", "10.0.26100")),
    "swf2es 0.1.66\nElectron 44.10.2, Chromium 152.0.1.2\nWindows 10.0.26100, x64",
  );
  assert.match(versionDetails("0.1.66", runtime("darwin", "26.1")), /^macOS 26\.1, x64$/m);
  assert.match(versionDetails("0.1.66", runtime("linux", "6.12.0")), /^Linux 6\.12\.0, x64$/m);
  assert.match(versionDetails("0.1.66", runtime("freebsd", "15.0")), /^freebsd 15\.0, x64$/m);
});

test("the report fills in text fields of the form that there are, and nothing else", () => {
  const url = new URL(reportUrl("0.1.66 (e33d2e3c5007)", runtime("linux", "6.12.0")));
  assert.equal(`${url.origin}${url.pathname}`, "https://github.com/swf2es/swf2es/issues/new");
  const { template, title, body, ...fields } = Object.fromEntries(url.searchParams);
  assert.equal(title, "Desktop: ");
  assert.match(body, /^swf2es 0\.1\.66 \(e33d2e3c5007\)\nElectron /);
  assert.deepEqual(fields, {
    where: "desktop app",
    version: "0.1.66 (e33d2e3c5007)",
    environment: "Electron 44.10.2, Chromium 152.0.1.2\nLinux 6.12.0, x64",
  });
  const form = readFileSync(
    new URL(`../../.github/ISSUE_TEMPLATE/${template}`, import.meta.url),
    "utf8",
  );
  for (const id of Object.keys(fields)) {
    assert.match(form, new RegExp(`- type: (input|textarea)\\n    id: ${id}\\n`));
  }
});

test("Help reports, copies and names the version, but on macOS, whose own About does", () => {
  const got: string[] = [];
  const items = (platform: NodeJS.Platform) =>
    helpMenu(
      "0.1.66",
      runtime(platform, "1"),
      (text) => got.push(`copied ${text}`),
      (url) => got.push(`opened ${url}`),
    ).submenu as { id?: string; label?: string; click?: () => void }[];
  assert.deepEqual(
    items("linux").map(({ id, label }) => [id, label]),
    [
      ["report-problem", "&Report a Problem"],
      ["copy-version", "&Copy Version Details"],
      [undefined, undefined],
      ["about", "&About swf2es 0.1.66"],
    ],
  );
  assert.deepEqual(
    items("darwin").map(({ id }) => id),
    ["report-problem", "copy-version"],
  );

  for (const item of items("win32")) {
    item.click?.();
  }

  const windows = runtime("win32", "1");
  assert.deepEqual(got, [
    `opened ${reportUrl("0.1.66", windows)}`,
    `copied ${versionDetails("0.1.66", windows)}`,
    "opened https://swf2es.dev/",
  ]);
});
