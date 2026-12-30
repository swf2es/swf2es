// What scripts ask of the network that no Loader does: a URLStream's bytes
// and progress, a URLRequest as the host's fetch receives it, and the base
// every relative URL resolves against.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import type { FetchRequest } from "../../../../packages/player/dist/hosts.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { requestBytes, streamError } from "../../../../packages/player/dist/scripting/requests.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare, innerSwf } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-requests/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

test("a stalled URLStream does not hold up a later Loader load", { skip }, async () => {
  const compile = compiler(out);
  const inner = innerSwf(compile("Inner"));
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
    fetch: ({ url }) =>
      url.endsWith("never.bin")
        ? new Promise(() => {})
        : Promise.resolve({ bytes: inner, status: 200, headers: [] }),
  });
  assert.equal(
    streamError(scripting, "missing.bin"),
    "Error #2032: Stream Error. URL: http://example.test/missing.bin",
  );
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const root = compile(
    "StreamLoaderRoot",
    "package { import flash.display.Sprite; public class StreamLoaderRoot extends Sprite {} }",
  );
  const player = new Player(bare(root, 1, "StreamLoaderRoot"), scripting);
  await player.start();

  requestBytes(scripting, "never.bin", new AbortController().signal, () => {});
  const loader = scripting.rt.construct(
    scripting.rt.classNamed("flash.display::Loader"),
  ) as avm2.AsObject;
  scripting.loads.requestLoadUrl(loader, "inner.swf");
  // settled() waits for both requests, but Loader's preparation must finish
  // independently of the stream that never resolves.
  const preparing = (scripting.loads as unknown as { preparing: Promise<void> }).preparing;
  const finished = await Promise.race([
    preparing.then(() => true),
    new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), 3000).unref();
    }),
  ]);
  assert.equal(finished, true);

  player.tick();
  assert.ok(loader.$content);
});

test("URLRequest data reaches the host as a query or a copied body", { skip }, async () => {
  const requests: FetchRequest[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
    fetch: async (request) => {
      requests.push(request);
      return { bytes: new Uint8Array(0), status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const rt = scripting.rt;
  const name = (property: string) => rt.publicName(property);
  const load = (request: avm2.AsObject) =>
    requestBytes(scripting, request, new AbortController().signal, () => {});
  const cls = rt.classNamed("flash.net::URLRequest");

  const get = rt.construct(cls, "/api?old=1#part") as avm2.AsObject;
  rt.setProperty(get, name("data"), "new=2");
  load(get);
  assert.deepEqual(requests[0], {
    url: "http://example.test/api?old=1&new=2#part",
    method: "GET",
    headers: [],
    body: null,
    purpose: "data",
  });

  const variables = rt.construct(rt.classNamed("flash.net::URLVariables"), "sku=Test");
  rt.setProperty(get, name("data"), variables);
  load(get);
  assert.equal(requests[1].url, "http://example.test/api?old=1&sku=Test#part");

  const post = rt.construct(cls, "/api") as avm2.AsObject;
  rt.setProperty(post, name("method"), "POST");
  rt.setProperty(post, name("contentType"), "text/plain");
  rt.setProperty(post, name("data"), "hello");
  const header = rt.construct(rt.classNamed("flash.net::URLRequestHeader"), "X-Test", "one");
  rt.setProperty(post, name("requestHeaders"), rt.array([header]));
  load(post);
  assert.deepEqual(requests[2], {
    url: "http://example.test/api",
    method: "POST",
    headers: [
      ["X-Test", "one"],
      ["Content-Type", "text/plain"],
    ],
    body: new TextEncoder().encode("hello"),
    purpose: "data",
  });

  const binary = rt.construct(rt.classNamed("flash.utils::ByteArray")) as avm2.AsObject;
  const bytes = avm2.bytesOf(rt, binary);
  bytes.write(new Uint8Array([0, 255, 4]));
  rt.setProperty(post, name("data"), binary);
  load(post);
  bytes.buffer[0] = 9;
  assert.deepEqual(requests[3].body, new Uint8Array([0, 255, 4]));

  const loader = rt.construct(rt.classNamed("flash.display::Loader"));
  rt.callProperty(loader, name("load"), post);
  assert.equal(requests[4].method, "POST");
  assert.deepEqual(requests[4].body, new Uint8Array([9, 255, 4]));

  rt.setProperty(get, name("requestHeaders"), rt.array([header]));
  load(get);
  assert.deepEqual(requests[5].headers, []);

  await scripting.settled();
});

test("a POST with nothing to send is a GET in Flash Player, and a POST in AIR", {
  skip,
}, async () => {
  const codegen = await createCodegen(wasm);
  const libraries = libraryAbcs(`${out}libraries/`);
  const asked = async (air: boolean) => {
    const requests: string[] = [];
    const scripting = new Scripting(codegen, {
      print: () => {},
      url: "http://example.test/outer.swf",
      air,
      fetch: async ({ method, headers, body }) => {
        const names = headers.map(([name]) => name).join();
        requests.push(`${method} ${names || "-"} ${body === null ? "none" : body.length}`);
        return { bytes: new Uint8Array(0), status: 200, headers: [] };
      },
    });
    await scripting.loadLibraries(libraries);
    const rt = scripting.rt;
    const make = (name: string, ...args: string[]) => rt.construct(rt.classNamed(name), ...args);
    const post = make("flash.net::URLRequest", "/api") as avm2.AsObject;
    const set = (name: string, value: unknown) =>
      rt.setProperty(post, rt.publicName(name), value as avm2.Value);
    set("method", "POST");
    set("requestHeaders", rt.array([make("flash.net::URLRequestHeader", "X-Test", "one")]));
    const none = [null, "", make("flash.utils::ByteArray"), make("flash.net::URLVariables")];
    for (const data of [...none, "a=1"]) {
      set("data", data);
      requestBytes(scripting, post, new AbortController().signal, () => {});
    }

    await scripting.settled();
    return requests;
  };

  assert.deepEqual(await asked(false), [
    "GET - none",
    "GET X-Test,Content-Type none",
    "GET X-Test,Content-Type none",
    "GET X-Test,Content-Type none",
    "POST X-Test,Content-Type 3",
  ]);
  assert.deepEqual(await asked(true), [
    "POST X-Test none",
    "POST X-Test,Content-Type 0",
    "POST X-Test,Content-Type 0",
    "POST X-Test,Content-Type 0",
    "POST X-Test,Content-Type 3",
  ]);
});

test("a base resolves every relative URL a SWF asks for, as a page's base parameter does", {
  skip,
}, async () => {
  const requests: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/swf/outer.swf",
    base: "http://cdn.example.test/assets/",
    fetch: async (request) => {
      requests.push(request.url);
      return { bytes: new Uint8Array(0), status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const rt = scripting.rt;
  const load = (request: avm2.AsObject | string) =>
    requestBytes(scripting, request, new AbortController().signal, () => {});

  load("data/level.bin");
  load(rt.construct(rt.classNamed("flash.net::URLRequest"), "../root.xml") as avm2.AsObject);
  load("https://other.test/absolute.bin");
  assert.deepEqual(requests, [
    "http://cdn.example.test/assets/data/level.bin",
    // Dot segments fold, as a browser folds them.
    "http://cdn.example.test/root.xml",
    "https://other.test/absolute.bin",
  ]);
  // The SWF's own URL is still its LoaderInfo's.
  assert.equal(scripting.url, "http://example.test/swf/outer.swf");

  await scripting.settled();
});

test("a URLStream hears each piece of a response that stays open as it comes, readable then", {
  skip,
}, async (t) => {
  const lines: string[] = [];
  const source = `package {
import flash.display.*; import flash.events.*; import flash.net.*;
public class OpenStream extends Sprite {
  private var stream:URLStream = new URLStream();
  public function OpenStream() {
    stream.addEventListener(ProgressEvent.PROGRESS, function(e:ProgressEvent):void {
      trace("progress " + e.bytesLoaded + " " + stream.bytesAvailable + " " + stream.readUTFBytes(stream.bytesAvailable));
    });
    stream.load(new URLRequest("http://example.test/push"));
  }
}
}`;
  // A server that pushes a message, then another, and keeps the response open.
  const steps: (() => void)[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
    fetch: (_request, _signal, progress) =>
      new Promise(() => {
        steps.push(() => progress?.open({ status: 200, headers: [] }, 0));
        steps.push(() => progress?.data(new TextEncoder().encode("one")));
        steps.push(() => progress?.data(new TextEncoder().encode("two")));
      }),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compiler(out)("OpenStream", source), 1, "OpenStream"), scripting);
  t.after(() => player.destroy());
  await player.start();
  const frames: string[][] = [];
  for (let i = 0; i < 4; i++) {
    steps.shift()?.();
    await new Promise((next) => setTimeout(next, 0));
    player.tick();
    frames.push(lines.splice(0));
  }

  assert.deepEqual(frames, [[], ["progress 3 3 one"], ["progress 6 3 two"], []]);
});
