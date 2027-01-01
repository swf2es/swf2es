// How a page starts a worker script of its own origin and of another's (start-worker.ts); that
// the browsers run what it starts is in tests/web/cdn.ts, and that bundlers find the package's own
// scripts in tests/packages/bundlers.ts.
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { compileFunction, constants } from "node:vm";
import { ownScript, startWorker } from "../../../packages/player-hosts/dist/start-worker.js";

interface Made {
  url: string;
  type: string | undefined;
}

let made: Made;
Object.assign(globalThis, {
  Worker: class {
    constructor(url: string | URL, options?: { type: string }) {
      made = { url: String(url), type: options?.type };
    }
  },
});

/** What a page at `href`, of `origin`, starts for the script at `url`. */
function start(url: string | URL, href: string, origin = new URL(href).origin): Made {
  Object.assign(globalThis, { location: { href }, origin });
  startWorker(url);
  return made;
}

async function until(holds: () => boolean): Promise<void> {
  for (let i = 0; !holds(); i++) {
    assert.ok(i < 500, "waited too long");
    await setTimeout(10);
  }
}

test("a script of the page's origin is the worker's own module", () => {
  const page = "https://page.test/games/";
  for (const [url, own] of [
    ["worker.js", "https://page.test/games/worker.js"],
    [new URL("https://page.test/worker.js"), "https://page.test/worker.js"],
    ["blob:https://page.test/1234", "blob:https://page.test/1234"],
  ] as const) {
    assert.deepEqual(start(url, page), { url: own, type: "module" });
  }
});

test("one of another origin, or for a page of none, is imported by a script of the page's", () => {
  for (const [url, page, origin] of [
    ["https://cdn.test/worker.js", "https://page.test/", undefined],
    // An origin that only starts as the page's does.
    ["https://page.test.cdn.test/worker.js", "https://page.test/", undefined],
    ["https://page.test/worker.js", "https://page.test/", "null"],
    ["blob:null/1234", "https://page.test/", "null"],
  ] as const) {
    const first = start(url, page, origin);
    assert.match(first.url, /^blob:/, url);
    assert.notEqual(first.url, url);
    assert.equal(first.type, undefined, url);
    // One for each script, however many workers start on it.
    assert.deepEqual(start(url, page, origin), first);
  }
});

test("the package's own script starts as written, but by its URL where it is of another origin", async () => {
  const path = "./thread/player-hosts/web-worker.js";
  const script = ownScript(path, () => {
    made = { url: "as written", type: "module" };
    return {} as Worker;
  });
  const at = new URL("../../../packages/player-hosts/dist/", import.meta.url);

  // The tests' own modules are of this origin, as a page's served beside it are of the page's.
  Object.assign(globalThis, { location: at, origin: "file://" });
  script.start();
  assert.deepEqual(made, { url: "as written", type: "module" });

  Object.assign(globalThis, {
    location: { href: "https://page.test/" },
    origin: "https://page.test",
  });
  script.start();
  const source = await (resolveObjectURL(made.url) as Blob).text();
  assert.ok(source.includes(`import("${new URL(path, at)}")`), source);
});

test("a module gets what was posted while it loaded, once and in order", async () => {
  const module = `data:text/javascript,${encodeURIComponent(`
    await new Promise((resolve) => { scope.load = resolve; });
    scope.onmessage = (event) => scope.got.push(event.data);
  `)}`;
  const { url } = start(module, "https://page.test/");
  const source = await (resolveObjectURL(url) as Blob).text();

  const scope = Object.assign(new EventTarget(), {
    got: [] as unknown[],
    load: null as (() => void) | null,
    onmessage: null as ((event: Event) => void) | null,
    failed: [] as unknown[],
  });
  // As a worker's own handler, which is one of its listeners.
  const listen = scope.addEventListener.bind(scope);
  Object.assign(globalThis, { scope });
  compileFunction(
    source,
    ["addEventListener", "removeEventListener", "dispatchEvent", "reportError"],
    { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER },
  )(
    listen,
    scope.removeEventListener.bind(scope),
    scope.dispatchEvent.bind(scope),
    (error: unknown) => scope.failed.push(error),
  );
  listen("message", (event) => scope.onmessage?.(event));

  const post = (data: unknown) => scope.dispatchEvent(new MessageEvent("message", { data }));
  post(1);
  post(2);
  await until(() => scope.load !== null);
  post(3);
  assert.deepEqual(scope.got, []);
  scope.load?.();
  await until(() => scope.got.length >= 3);
  post(4);
  assert.deepEqual(scope.got, [1, 2, 3, 4]);
  assert.deepEqual(scope.failed, []);
});
