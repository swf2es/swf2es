// Security.disableAVM1Loading: a Loader's loads of AVM1 SWFs refused, from a
// URL as their first bytes come, and from bytes in the call, as Flash Player
// 32's debug projector told both; AS3 SWFs, images, the movies that play and
// their own loads go on. The `disable-avm1-loading` case has those from bytes
// against Flash's trace.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { zlibCompress } from "../../../../packages/format/dist/index.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../../../avm1-script.ts";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-disable-avm1/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

const REFUSED =
  "Error #2111: Security.disableAVM1Loading is true so the current load of the ActionScript 1.0/2.0 SWF file has been blocked.";

/** An AVM1 SWF of `source`, of SWF 8 with FileAttributes, or of SWF 6 without. */
function movie(source = "this.a = 1;", version = 8, rest: Uint8Array[] = []): Uint8Array {
  return w.swf({
    version,
    width: 60,
    height: 40,
    frameRate: 24,
    frameCount: 2,
    tags: [
      ...(version < 8 ? [] : [w.fileAttributes(false)]),
      w.doAction([...script(source, version)(flashAssembler()).end().bytes()]),
      ...rest,
      w.showFrame(),
      w.showFrame(),
      w.end(),
    ],
  });
}

/** An AVM1 SWF of 20 KB and more, which comes in three reads. */
const large = movie("this.a = 1;", 8, [
  w.defineSound(1, { rate: 1, samples: 20_000 }, new Uint8Array(20_000).fill(7)),
]);

const as3 = w.swf({
  width: 20,
  height: 20,
  frameCount: 1,
  tags: [w.fileAttributes(true), w.showFrame(), w.end()],
});

/** One response, which the test tells piece by piece. */
interface Response {
  url: string;
  signal: AbortSignal;
  open(total: number): void;
  data(bytes: Uint8Array): void;
  done(bytes: Uint8Array): void;
}

/** What a listener does at an event of a load, by the event's line. */
type Hook = (line: string) => void;

/** A player of a bare AS3 root whose Loaders' events are lines, and the responses asked for. */
async function loading(files: Record<string, Uint8Array> = {}) {
  const lines: string[] = [];
  const warnings: string[] = [];
  const responses: Response[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    warn: (line) => warnings.push(line),
    url: "http://example.test/outer.swf",
    fetch: (request, signal, progress) => {
      const name = request.url.replace("http://example.test/", "").replace(/\?.*/, "");
      const head = { status: 200, headers: [] };
      if (files[name]) {
        return Promise.resolve({ ...head, bytes: files[name] });
      }

      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
        responses.push({
          url: request.url,
          signal,
          open: (total) => progress?.open(head, total),
          data: (bytes) => progress?.data(bytes),
          done: (bytes) => resolve({ ...head, bytes }),
        });
      });
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const root = compiler(out)(
    "DisableAvm1Root",
    "package { import flash.display.Sprite; public class DisableAvm1Root extends Sprite {} }",
  );
  const player = new Player(bare(root, 1, "DisableAvm1Root"), scripting);
  await player.start();

  const rt = scripting.rt;
  const security = rt.classNamed("flash.system::Security");
  const disable = (value: unknown) =>
    rt.setProperty(security, rt.publicName("disableAVM1Loading"), value as avm2.Value);
  const disabled = () => rt.getProperty(security, rt.publicName("disableAVM1Loading"));
  const get = (object: avm2.Value, name: string) => rt.getProperty(object, rt.publicName(name));

  /** A Loader on the stage whose LoaderInfo's events are told as lines of `name`. */
  const loaderOf = (name: string, hook: Hook = () => {}) => {
    const loader = rt.construct(rt.classNamed("flash.display::Loader")) as avm2.AsObject;
    rt.callProperty(player.root.object, rt.publicName("addChild"), loader);
    const info = get(loader, "contentLoaderInfo") as avm2.AsObject;
    const tell = (event: avm2.AsObject) => {
      const type = String(get(event, "type"));
      let line = type;
      if (type === "progress") {
        line += ` ${get(event, "bytesLoaded")}/${get(event, "bytesTotal")}`;
      } else if (type === "httpStatus") {
        line += ` ${get(event, "status")}`;
      } else if (type.endsWith("Error")) {
        line += ` ${get(event, "errorID")} ${get(event, "text")}`;
      }

      lines.push(`${name} ${line}`);
      hook(line);
    };
    info.$listeners = new Map(
      ["open", "progress", "httpStatus", "init", "complete", "ioError", "securityError"].map(
        (type) => [type, [{ fn: { $f: tell }, capture: false, priority: 0 }]],
      ),
    );
    return { loader, info };
  };
  /** Until what was resolved has run, without waiting for the responses that stay open. */
  const turn = () => new Promise((next) => setTimeout(next, 5));
  const told = () => lines.splice(0);

  /** What the LoaderInfo of a load refused knows: its bytes' length, and the rest, which is nothing. */
  const known = ({ loader, info }: { loader: avm2.AsObject; info: avm2.AsObject }) => {
    const bytes = get(info, "bytes");
    let version = "";
    try {
      version = String(get(info, "swfVersion"));
    } catch (error) {
      version = `#${get(error as avm2.Value, "errorID")}`;
    }

    const rest = ["url", "contentType", "applicationDomain", "content"].map((n) => get(info, n));
    return {
      bytes: bytes === null ? null : get(bytes, "length"),
      progress: `${get(info, "bytesLoaded")}/${get(info, "bytesTotal")}`,
      nothing: rest.every((value) => value === null) && get(loader, "numChildren") === 0,
      version,
    };
  };

  return {
    ...{ scripting, player, rt, lines, warnings, responses, disable, disabled, get },
    ...{ loaderOf, turn, told, known },
  };
}

test("Security.disableAVM1Loading is false until set, and may be set back", { skip }, async () => {
  const { player, disable, disabled } = await loading();
  assert.equal(disabled(), false);
  disable(true);
  assert.equal(disabled(), true);
  disable(false);
  assert.equal(disabled(), false);

  // A player's own: another's stays as it was.
  disable(true);
  const other = await loading();
  assert.equal(other.disabled(), false);
  player.destroy();
  other.player.destroy();
});

test("an AVM1 SWF from a URL is refused as its first bytes come: its status, then SecurityError #2111", {
  skip,
}, async () => {
  const plain = movie();
  const compressed = new Uint8Array([...plain.subarray(0, 8), ...zlibCompress(plain.subarray(8))]);
  compressed[0] = 0x43;
  const old = movie("this.a = 1;", 6);
  const files = { "plain.swf": plain, "compressed.swf": compressed, "old.swf": old };
  const { scripting, player, warnings, disable, loaderOf, told, known } = await loading(files);
  disable(true);
  for (const [name, bytes] of Object.entries(files)) {
    const made = loaderOf(name);
    scripting.loads.requestLoadUrl(made.loader, `${name}?a=1`);
    await scripting.settled();
    player.tick();
    assert.deepEqual(told(), [
      `${name} open`,
      `${name} progress 0/${bytes.length}`,
      `${name} httpStatus 200`,
      `${name} securityError 2111 ${REFUSED}`,
    ]);
    // The bytes are the SWF's decompressed, their count the file's, as Flash's.
    assert.deepEqual(known(made), {
      bytes: name === "compressed.swf" ? plain.length : bytes.length,
      progress: `${bytes.length}/${bytes.length}`,
      nothing: true,
      version: "#2099",
    });
  }

  // The host's log is told, which the SWF may not listen for.
  assert.deepEqual(
    warnings,
    Object.keys(files).map(
      (name) =>
        `swf2es: http://example.test/${name}?a=1 did not load: it is an AVM1 SWF, and Security.disableAVM1Loading is true`,
    ),
  );

  // Nothing more comes of them.
  player.tick();
  player.tick();
  assert.deepEqual(told(), []);

  // The value is read as they come, so one refused loads once it is false again.
  const again = loaderOf("again");
  scripting.loads.requestLoadUrl(again.loader, "plain.swf");
  disable(false);
  await scripting.settled();
  player.tick();
  assert.deepEqual(told(), [
    "again open",
    `again progress 0/${plain.length}`,
    `again progress ${plain.length}/${plain.length}`,
    "again init",
    "again httpStatus 200",
    "again complete",
  ]);
  player.destroy();
});

test("a large AVM1 SWF is refused at its first read and the rest not fetched; one that passed it comes whole", {
  skip,
}, async () => {
  const { scripting, player, responses, disable, loaderOf, turn, told, known } = await loading();
  disable(true);
  const made = loaderOf("large");
  scripting.loads.requestLoadUrl(made.loader, "large.swf");
  const [first] = responses.splice(0);
  first.open(large.length);
  await turn();
  player.tick();
  assert.deepEqual(told(), ["large open", `large progress 0/${large.length}`]);

  // Too few to tell its first tag: PROGRESS as of any.
  first.data(large.subarray(0, 3));
  first.data(large.subarray(3, 20));
  await turn();
  player.tick();
  assert.deepEqual(told(), [
    `large progress 3/${large.length}`,
    `large progress 20/${large.length}`,
  ]);
  assert.equal(first.signal.aborted, false);

  first.data(large.subarray(20, 8000));
  await turn();
  player.tick();
  assert.deepEqual(told(), ["large httpStatus 200", `large securityError 2111 ${REFUSED}`]);
  assert.equal(first.signal.aborted, true, "the rest is not fetched");
  assert.equal(known(made).progress, `8000/${large.length}`);

  // What a host still tells of it, and its end, come to nothing.
  first.data(large.subarray(8000));
  first.done(large);
  await scripting.settled();
  player.tick();
  assert.deepEqual(told(), []);

  // False as its first read comes, and true from then on.
  disable(false);
  const passed = loaderOf("passed");
  scripting.loads.requestLoadUrl(passed.loader, "large.swf");
  const [second] = responses.splice(0);
  second.open(large.length);
  second.data(large.subarray(0, 8000));
  await turn();
  player.tick();
  disable(true);
  second.data(large.subarray(8000));
  second.done(large);
  await scripting.settled();
  player.tick();
  const lines = told();
  assert.equal(lines.at(-1), "passed complete");
  assert.equal(
    lines.some((line) => line.includes("securityError")),
    false,
  );
  player.destroy();
});

test("listeners of OPEN and the first PROGRESS still set it, and SecurityError comes whatever the status' does", {
  skip,
}, async () => {
  const files = { "movie.swf": movie(), "as3.swf": as3 };
  const { scripting, player, disable, disabled, loaderOf, told } = await loading(files);
  const set = loaderOf("set", (line) => line === "open" && disable(true));
  scripting.loads.requestLoadUrl(set.loader, "movie.swf");
  await scripting.settled();
  player.tick();
  assert.equal(told().at(-1), `set securityError 2111 ${REFUSED}`);
  assert.equal(disabled(), true);

  const cleared = loaderOf("cleared", (line) => line.startsWith("progress 0/") && disable(false));
  scripting.loads.requestLoadUrl(cleared.loader, "movie.swf");
  await scripting.settled();
  player.tick();
  assert.equal(told().at(-1), "cleared complete");

  // Too late in the status event, whose listener may load anew: the error comes, then the new load.
  disable(true);
  let replaced = false;
  const late = loaderOf("late", (line) => {
    if (line.startsWith("httpStatus") && !replaced) {
      replaced = true;
      disable(false);
      scripting.loads.requestLoadUrl(late.loader, "as3.swf");
    }
  });
  scripting.loads.requestLoadUrl(late.loader, "movie.swf");
  await scripting.settled();
  player.tick();
  assert.deepEqual(told().slice(2), ["late httpStatus 200", `late securityError 2111 ${REFUSED}`]);
  await scripting.settled();
  player.tick();
  assert.equal(told().at(-1), "late complete");
  player.destroy();
});

test("an AVM1 SWF from bytes is refused in the call, after the PROGRESS of none", {
  skip,
}, async () => {
  const { scripting, player, rt, disable, loaderOf, told, known, get } = await loading();
  const plain = movie();
  const compressed = new Uint8Array([...plain.subarray(0, 8), ...zlibCompress(plain.subarray(8))]);
  compressed[0] = 0x43;
  disable(true);
  const made = loaderOf("bytes");
  for (const bytes of [plain, compressed]) {
    let thrown: avm2.Value = null;
    try {
      scripting.loads.requestLoad(made.loader, bytes);
    } catch (error) {
      thrown = error as avm2.Value;
    }

    assert.equal(rt.isInstance(thrown, rt.classNamed("SecurityError")), true);
    assert.equal(get(thrown, "errorID"), 2111);
    assert.deepEqual(told(), [`bytes progress 0/${bytes.length}`]);
    assert.deepEqual(known(made), {
      bytes: plain.length,
      progress: `${bytes.length}/${bytes.length}`,
      nothing: true,
      version: "#2099",
    });
  }

  await scripting.settled();
  player.tick();
  player.tick();
  assert.deepEqual(told(), []);
  player.destroy();
});

test("AS3 SWFs, images, the movies that play and their own loads are not refused", {
  skip,
}, async () => {
  const png = new Uint8Array(
    await readFile(fileURLToPath(new URL("../../../player/images/p.png", import.meta.url))),
  );
  const files = {
    "as3.swf": as3,
    "image.png": png,
    "inner.swf": movie(`trace("inner plays");`),
    "outer.swf": movie(
      `trace("outer plays");
if (this.asked == undefined) { this.asked = true; this.createEmptyMovieClip("holder", 5).loadMovie("inner.swf"); }`,
    ),
  };
  const { scripting, player, disable, loaderOf, told } = await loading(files);
  const outer = loaderOf("outer");
  scripting.loads.requestLoadUrl(outer.loader, "outer.swf");
  await scripting.settled();
  player.tick();
  assert.equal(told().includes("outer complete"), true);

  disable(true);
  for (let i = 0; i < 6; i++) {
    await scripting.settled();
    player.tick();
  }

  const lines = told();
  assert.equal(lines.includes("outer plays"), true);
  assert.equal(lines.includes("inner plays"), true, lines.join("\n"));

  for (const name of ["as3.swf", "image.png"] as const) {
    const made = loaderOf(name);
    scripting.loads.requestLoadUrl(made.loader, name);
    await scripting.settled();
    player.tick();
    const url = told().filter((line) => line.startsWith(name));
    assert.equal(url.at(-1), `${name} complete`);

    const bytes = loaderOf("bytes");
    scripting.loads.requestLoad(bytes.loader, files[name]);
    await scripting.settled();
    player.tick();
    player.tick();
    assert.equal(told().includes("bytes complete"), true);
  }

  player.destroy();
});
