import assert from "node:assert/strict";
import { test } from "node:test";
import {
  madeForPhones,
  readAirDescriptor,
  readAirPackage,
  readZip,
  ZipError,
} from "@swf2es/format";
import { zip } from "../../zip-writer.ts";

const DESCRIPTOR = `<?xml version="1.0" encoding="utf-8" ?>
<application xmlns="http://ns.adobe.com/air/application/51.3">
    <id>org.example.app</id>
    <filename>App</filename>
    <!-- <content>Commented.swf</content> -->
    <initialWindow>
        <content>bin/Main.swf</content>
        <title>Tom &amp; Jerry&#39;s</title>
        <width>960</width>
        <height>550</height>
    </initialWindow>
</application>`;

test("a descriptor's id, and its first window's content, title and size", () => {
  assert.deepEqual(readAirDescriptor(DESCRIPTOR), {
    id: "org.example.app",
    content: "bin/Main.swf",
    title: "Tom & Jerry's",
    width: 960,
    height: 550,
  });
  // A size of nonsense is none; a content path written Windows' way is the URL's.
  assert.deepEqual(
    readAirDescriptor(
      "<application><id>a</id><initialWindow><content>sub\\Main.swf</content><width>-3</width></initialWindow></application>",
    ),
    { id: "a", content: "sub/Main.swf", title: null, width: null, height: null },
  );
  assert.throws(() => readAirDescriptor("<html/>"), /not an AIR application descriptor/);
  assert.throws(
    () =>
      readAirDescriptor(
        "<application><initialWindow><content>a.swf</content></initialWindow></application>",
      ),
    /no <id>/,
  );
  assert.throws(() => readAirDescriptor("<application><id>a</id></application>"), /no <content>/);
});

test("a phone's application is told by its first profile, else by its parts for phones", () => {
  const app = (parts: string, window = "") =>
    `<application><id>a</id>${parts}<initialWindow><content>a.swf</content>${window}</initialWindow></application>`;
  const profiles = (names: string) => `<supportedProfiles>${names}</supportedProfiles>`;
  const platforms = "<iPhone><InfoAdditions/></iPhone><android/>";
  const size = "<width>640</width><height>480</height>";
  // As adl, with no -profile, runs each: a phone's box, or the monitor.
  for (const names of [
    "mobileDevice",
    "mobileDevice desktop",
    "extendedMobileDevice mobileDevice",
  ]) {
    assert.equal(madeForPhones(app(profiles(names))), true, names);
    assert.equal(madeForPhones(app(profiles(` ${names} `), size)), true, names);
  }

  for (const names of ["desktop", "desktop mobileDevice", "extendedDesktop", "tv mobileDevice"]) {
    assert.equal(madeForPhones(app(profiles(names) + platforms)), false, names);
  }

  // None named: every profile is supported, and only a phone's packager needs a phone's part.
  assert.equal(madeForPhones(app(platforms)), true);
  assert.equal(
    madeForPhones(app("<android>\n<x/></android>", "<fullScreen>true</fullScreen>")),
    true,
  );
  assert.equal(madeForPhones(app(platforms, size)), false);
  assert.equal(madeForPhones(app(`<!-- ${platforms} -->`)), false);
  assert.equal(madeForPhones(app("", "<fullScreen>true</fullScreen>")), false);
  assert.equal(madeForPhones(DESCRIPTOR), false);
  assert.equal(madeForPhones(""), false);
});

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("a package's files by their paths under the application's directory, none above it", () => {
  const files = (names: string[]) =>
    readAirPackage(readZip(zip(names.map((name) => ({ name, data: name })))));
  // An AIR package's root is the application's directory, whatever descriptors it has besides.
  const air = files(["a-app.xml", "META-INF/AIR/application.xml", "bin/", "bin/Main.swf"]);
  assert.equal(air.descriptor, "META-INF/AIR/application.xml");
  assert.equal(air.xml, "META-INF/AIR/application.xml");
  assert.deepEqual(
    [...air.files.keys()],
    ["a-app.xml", "META-INF/AIR/application.xml", "bin/Main.swf"],
  );
  assert.equal(air.files.get("bin/Main.swf")?.size, 12);

  // A ZIP of a folder: the folder of its shallowest descriptor, and nothing beside it.
  const folder = files(["readme.txt", "App/lib/x-app.xml", "App/My-App.XML", "App\\data\\a.txt"]);
  assert.equal(folder.descriptor, "My-App.XML");
  assert.deepEqual([...folder.files.keys()], ["lib/x-app.xml", "My-App.XML", "data/a.txt"]);

  // Names that climb out are no files of it; ones that only seem to are where they lead.
  const slips = files([
    "App/a-app.xml",
    "../evil.txt",
    "App/../../evil.txt",
    "App/../evil.txt",
    "..\\evil.txt",
    "/App/rooted.txt",
    "App/x/../y.txt",
  ]);
  assert.deepEqual([...slips.files.keys()], ["a-app.xml", "rooted.txt", "y.txt"]);

  assert.throws(() => files(["Main.swf", "data.xml"]), /no AIR application descriptor/);
});

test("a ZIP's files read stored and deflated, with their sizes and times", () => {
  const entries = readZip(
    zip(
      [
        { name: "META-INF/AIR/application.xml", data: "<application/>", deflated: true },
        { name: "assets/", data: "" },
        { name: "assets/ünï.txt", data: "stored ".repeat(3) },
      ],
      "a comment, as packagers may leave",
    ),
  );
  assert.deepEqual(
    entries.map((e) => [e.name, e.size]),
    [
      ["META-INF/AIR/application.xml", 14],
      ["assets/", 0],
      ["assets/ünï.txt", 21],
    ],
  );
  assert.equal(text(entries[0].bytes()), "<application/>");
  assert.equal(text(entries[2].bytes()), "stored stored stored ");
  assert.equal(entries[0].modified, new Date(2026, 10, 7, 12, 34, 56).getTime());

  // Bytes some tool left after the archive's end do not hide it.
  const archive = zip([{ name: "a.txt", data: "after" }]);
  const trailed = new Uint8Array(archive.length + 5);
  trailed.set(archive);
  assert.equal(text(readZip(trailed)[0].bytes()), "after");
});

test("what is no ZIP, or one cut short, is refused with a ZipError", () => {
  assert.throws(() => readZip(new TextEncoder().encode("not an archive at all")), ZipError);
  const whole = zip([{ name: "a.txt", data: "hello", deflated: true }]);
  // The directory's end found, the directory itself cut away.
  const cut = whole.slice(0, 10);
  assert.throws(() => readZip(cut), ZipError);
  const entries = readZip(whole);
  // A file whose data the archive no longer holds.
  const broken = whole.slice();
  new DataView(broken.buffer).setUint32(0, 0, true);
  assert.throws(() => readZip(broken)[0].bytes(), /no local header/);
  assert.equal(text(entries[0].bytes()), "hello");
});
