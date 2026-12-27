import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import {
  acceptOf,
  FileReference,
  type FileServices,
  filtersGreyOutFiles,
  filtersTake,
  type SelectedFile,
} from "../../../packages/player/dist/files.js";
import type { FetchRequest } from "../../../packages/player/dist/hosts.js";

const selected: SelectedFile = {
  name: "héllo.bin",
  size: 3,
  modificationDate: 123,
  read: async () => Uint8Array.of(0, 127, 255),
};

function harness() {
  const lifetime = new AbortController();
  const ready: (() => void)[] = [];
  const pending = new Set<Promise<void>>();
  const events: string[] = [];
  const writes: Uint8Array[] = [];
  const requests: FetchRequest[] = [];
  const services: FileServices = {
    host: {
      browse: async () => [selected],
      save: async (name) => ({
        name,
        write: async (bytes) => {
          writes.push(bytes);
        },
      }),
    },
    signal: lifetime.signal,
    defer: (deliver) => ready.push(deliver),
    track: (task) => {
      pending.add(task);
      void task.finally(() => pending.delete(task));
    },
    fetch: async (request) => {
      requests.push(request);
      return { bytes: new TextEncoder().encode("ok"), status: 200, headers: [] };
    },
    error: (id): never => {
      throw new Error(`Error #${id}`);
    },
  };
  const reference = new FileReference(services, (type) => events.push(type));
  const frame = async () => {
    await Promise.all([...pending]);
    for (const deliver of ready.splice(0)) {
      deliver();
    }
  };
  // A frame that begins at once, with no promise settled since: the player's first, after
  // the document class's constructor.
  const nextFrame = () => {
    for (const deliver of ready.splice(0)) {
      deliver();
    }
  };
  return { reference, services, events, writes, requests, frame, nextFrame, lifetime };
}

test("selection and load cross the frame boundary; cancellation drops stale results", async () => {
  const h = harness();
  assert.throws(() => h.reference.load(), /2037/);
  h.reference.browse([]);
  assert.equal(h.reference.file, null);
  assert.deepEqual(h.events, []);
  assert.throws(() => h.reference.browse([]), /2174/);
  await h.frame();
  assert.equal(h.reference.file, selected);
  h.reference.load();
  assert.equal(h.reference.data, null);
  await h.frame();
  assert.deepEqual(h.reference.data, Uint8Array.of(0, 127, 255));
  assert.deepEqual(h.events, ["select", "open", "progress", "complete"]);
  h.reference.browse([]);
  h.reference.cancel();
  await h.frame();
  assert.equal(h.events.length, 4);
  h.reference.load();
  h.lifetime.abort();
  await h.frame();
  assert.equal(h.events.length, 4);
});

test("a finished operation's signal is no longer the player's to abort", async () => {
  const h = harness();
  const signals: AbortSignal[] = [];
  const host = h.services.host;
  assert.ok(host);
  host.browse = async (_filters, _multiple, signal) => {
    signals.push(signal);
    return [selected];
  };
  h.reference.browse([]);
  await h.frame();
  h.reference.browse([]);
  await h.frame();
  h.lifetime.abort();
  assert.deepEqual(
    signals.map((s) => s.aborted),
    [false, false],
  );
});

test("save snapshots bytes and downloads fetch only after a destination was selected", async () => {
  const h = harness();
  h.reference.save("a.bin", Uint8Array.of(1, 2));
  await h.frame();
  assert.deepEqual(h.events, ["select", "open"]);
  await h.frame();
  assert.deepEqual(h.writes, [Uint8Array.of(1, 2)]);
  assert.deepEqual(h.events, ["select", "open", "progress", "complete"]);
  h.services.host = { browse: async () => [], save: async () => null };
  h.reference.save("b.bin", {
    url: "https://example.test/b",
    method: "GET",
    headers: [],
    body: null,
  });
  await h.frame();
  assert.equal(h.requests.length, 0);
  assert.equal(h.events.at(-1), "cancel");
});

test("a host's promise from another realm is still waited for", async () => {
  const h = harness();
  // As a host built in another window answers: a promise, but not this realm's.
  const Foreign = runInNewContext("Promise") as PromiseConstructor;
  const later = <T>(value: T) =>
    new Foreign<T>((resolve) => setTimeout(() => resolve(value))) as never;
  assert.equal((later(null) as object) instanceof Promise, false);
  h.services.host = { browse: () => later([selected]), save: () => later(null) };
  h.reference.browse([]);
  h.nextFrame();
  assert.deepEqual(h.events, []);
  await new Promise((resolve) => setTimeout(resolve));
  await h.frame();
  assert.equal(h.reference.file, selected);
  assert.deepEqual(h.events, ["select"]);
  h.reference.save("a.bin", Uint8Array.of(1));
  h.nextFrame();
  assert.deepEqual(h.events, ["select"]);
  await new Promise((resolve) => setTimeout(resolve));
  await h.frame();
  assert.deepEqual(h.events, ["select", "cancel"]);
});

test("a dialog a host refuses at once cancels in the very next frame", () => {
  const h = harness();
  h.services.host = { browse: () => [], save: () => null };
  h.reference.browse([]);
  assert.deepEqual(h.events, []);
  h.nextFrame();
  assert.deepEqual(h.events, ["cancel"]);
  h.reference.save("a.bin", Uint8Array.of(1));
  h.nextFrame();
  assert.deepEqual(h.events, ["cancel", "cancel"]);
  h.services.host = null;
  h.reference.browse([]);
  h.nextFrame();
  assert.deepEqual(h.events, ["cancel", "cancel", "cancel"]);
});

test("multipart preserves binary bytes and URLVariables; raw upload sends the file alone", async () => {
  const h = harness();
  h.reference.file = selected;
  const request: FetchRequest = {
    url: "https://example.test/upload",
    method: "POST",
    headers: [],
    body: new TextEncoder().encode("x=a%26b"),
  };
  h.reference.upload(request, "custom");
  await h.frame();
  const sent = h.requests[0];
  const form = await new Response(sent.body?.slice().buffer, {
    headers: sent.headers as [string, string][],
  }).formData();
  assert.equal(form.get("x"), "a&b");
  assert.equal(form.get("Filename"), selected.name);
  const file = form.get("custom") as File;
  assert.equal(file.name, selected.name);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), Uint8Array.of(0, 127, 255));
  assert.deepEqual(h.events, ["open", "progress", "complete", "uploadCompleteData"]);
  h.reference.upload(request, null);
  await h.frame();
  assert.deepEqual(h.requests[1].body, Uint8Array.of(0, 127, 255));
});

test("cancel in select suppresses the download and write", async () => {
  const h = harness();
  const reference = new FileReference(h.services, (type) => {
    if (type === "select") {
      reference.cancel();
    }
  });
  reference.save("b.bin", {
    url: "https://example.test/b",
    method: "GET",
    headers: [],
    body: null,
  });
  await h.frame();
  await h.frame();
  assert.equal(h.requests.length, 0);
  assert.equal(h.writes.length, 0);
});

test("HTTP upload failure reports its status and never completes", async () => {
  const h = harness();
  h.services.fetch = async () => ({ bytes: null, status: 403, headers: [] });
  h.reference.file = selected;
  h.reference.upload(
    { url: "https://example.test/upload", method: "POST", headers: [], body: null },
    null,
  );
  await h.frame();
  assert.deepEqual(h.events, ["open", "progress", "httpStatus", "ioError"]);
});

test("an AIR upload tells its response before it completes or fails, with the request's URL", async () => {
  const h = harness();
  const told: unknown[] = [];
  h.services.responseStatus = true;
  const reference = new FileReference(h.services, (type, loaded, _total, text, response) => {
    told.push(type === "httpResponseStatus" ? [type, loaded, text, response?.headers] : type);
  });
  const request: FetchRequest = {
    url: "https://example.test/upload",
    method: "POST",
    headers: [],
    body: null,
  };
  reference.file = selected;
  reference.upload(request, null);
  await h.frame();
  assert.deepEqual(told.splice(0), [
    "open",
    "progress",
    ["httpResponseStatus", 200, "https://example.test/upload", []],
    "complete",
    "uploadCompleteData",
  ]);

  h.services.fetch = async () => ({ bytes: null, status: 403, headers: [["X-Why", "no"]] });
  reference.upload(request, null);
  await h.frame();
  assert.deepEqual(told.splice(0), [
    "open",
    "progress",
    ["httpResponseStatus", 403, "https://example.test/upload", [["X-Why", "no"]]],
    "httpStatus",
    "ioError",
  ]);

  // No server took it: nothing was sent, nor a response to tell.
  h.services.fetch = async () => ({ bytes: null, status: 0, headers: [] });
  reference.upload(request, null);
  await h.frame();
  assert.deepEqual(told, ["open", "ioError"]);
});

test("testUpload probes with an empty body only for files over 10 KB", async () => {
  const h = harness();
  h.reference.file = { ...selected, size: 10241, read: async () => new Uint8Array(10241) };
  const request: FetchRequest = {
    url: "https://example.test/upload",
    method: "POST",
    headers: [],
    body: null,
  };
  h.reference.upload(request, null, true);
  await h.frame();
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[0].body?.length, 0);
  assert.equal(h.requests[1].body?.length, 10241);
  h.reference.file = selected;
  h.reference.upload(request, null, true);
  await h.frame();
  assert.equal(h.requests.length, 3);
});

test("a complete listener can start another operation without receiving stale upload data", async () => {
  const h = harness();
  const events: string[] = [];
  const reference = new FileReference(h.services, (type) => {
    events.push(type);
    if (type === "complete") {
      reference.browse([]);
    }
  });
  reference.file = selected;
  reference.upload(
    { url: "https://example.test/upload", method: "POST", headers: [], body: null },
    null,
  );
  await h.frame();
  assert.deepEqual(events, ["open", "progress", "complete"]);
  await h.frame();
  assert.equal(events.at(-1), "select");
});

test("FileReference's filters become an input's accept, but none where iOS would grey files out", () => {
  const as = (userAgent: string, platform: string, maxTouchPoints = 0) => ({
    userAgent,
    platform,
    maxTouchPoints,
  });
  const mac = as("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", "MacIntel");
  const iPhone = as(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
    "iPhone",
    5,
  );
  const iPad = as("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/604.1", "iPad", 5);
  // iPadOS asks for desktop sites as a Mac; only its touch points tell it apart.
  const iPadAsMac = as(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15",
    "MacIntel",
    5,
  );
  const android = as(
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/141.0 Mobile",
    "Linux armv8l",
    5,
  );
  const filters = [
    { description: "Data", extension: "*.dat;*.xml" },
    { description: "Bad", extension: "*.*;not an extension" },
  ];

  assert.deepEqual([mac, iPhone, iPad, iPadAsMac, android, undefined].map(filtersGreyOutFiles), [
    false,
    true,
    true,
    true,
    false,
    false,
  ]);
  assert.equal(acceptOf(filters, mac), ".dat,.xml");
  assert.equal(acceptOf(filters, android), ".dat,.xml");
  assert.equal(acceptOf(filters, iPhone), "");
  assert.equal(acceptOf(filters, iPadAsMac), "");

  // Where there is no filter, picked files are held to the filters instead.
  assert.ok(filtersTake(filters, "level.XML"));
  assert.ok(!filtersTake(filters, "clip.mov"));
  assert.ok(filtersTake([{ description: "All", extension: "*.*" }], "clip.mov"));
  assert.ok(filtersTake([], "clip.mov"));
});
