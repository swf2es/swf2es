import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "../network.ts";

test("AS2 file references broadcast selection and upload completion with metadata", async () => {
  const played = await play(
    `
var ref = new flash.net.FileReference();
var listener = {};
listener.onSelect = function(file) { trace("selected " + file.name + " " + file.size + " " + file.type + " " + file.creator); file.upload("https://example.test/upload"); };
listener.onComplete = function(file) { trace("complete " + (file == ref)); };
listener.onUploadCompleteData = function(file, data) { trace(data); };
ref.addListener(listener);
trace(ref.name);
trace(ref.browse());`,
    {
      fileHost: {
        browse: async () => [
          { name: "a.txt", size: 2, modificationDate: 1, read: async () => Uint8Array.of(65, 66) },
        ],
        save: async () => null,
      },
      fetch: async () => ({
        bytes: new TextEncoder().encode("uploaded"),
        status: 200,
        headers: [],
      }),
    },
  );
  assert.deepEqual(take(played), ["undefined", "true"]);
  await played.deliver();
  assert.deepEqual(take(played), ["selected a.txt 2 .txt undefined"]);
  await played.deliver();
  assert.deepEqual(take(played), ["complete true", "uploaded"]);
});

test("AS2 list builds independently uploadable references and cancel emits no callback", async () => {
  const played = await play(
    `
var list = new flash.net.FileReferenceList();
var listener = {};
listener.onSelect = function(value) { trace(value.fileList.length + " " + value.fileList[1].name); };
list.addListener(listener);
list.browse();`,
    {
      fileHost: {
        browse: async () =>
          ["a.txt", "b.txt"].map((name) => ({
            name,
            size: 0,
            modificationDate: 0,
            read: async () => new Uint8Array(),
          })),
        save: async () => null,
      },
    },
  );
  await played.deliver();
  assert.deepEqual(take(played), ["2 b.txt"]);
  played.player.destroy();
});

test("a reference keeps the postData a script last gave it as text, and sends it", async () => {
  const requests: [string, string | null, string][] = [];
  const played = await play(
    `
var ref = new flash.net.FileReference(), listener = {};
function show() { trace(typeof ref.postData + " " + ref.postData); }
show(); ref.postData = ""; show(); ref.postData = "a=1"; show(); ref.postData = null; show();
ref.postData = { toString: function () { return ""; } }; show(); ref.postData = 5; show(); ref.postData = "b=2"; show();
var names = ["onSelect", "onOpen", "onProgress", "onComplete", "onHTTPError", "onIOError"];
function hear(name) { listener[name] = function (file, a, b) { trace(name + " " + a + " " + b); }; }
for (var i = 0; i < names.length; i++) { hear(names[i]); }
ref.addListener(listener);
trace(ref.download("file:///x.txt"));
trace(ref.download("https://example.test/x.txt"));`,
    {
      fileHost: {
        browse: async () => [],
        save: async (name) => ({ name, write: async () => {} }),
      },
      fetch: async (request) => {
        requests.push([
          request.method,
          request.body && new TextDecoder().decode(request.body),
          request.url,
        ]);
        return { bytes: new Uint8Array(requests.length === 1 ? 3 : 0), status: 200, headers: [] };
      },
    },
  );
  assert.deepEqual(take(played), [
    "undefined undefined",
    "undefined undefined",
    "string a=1",
    "string a=1",
    "string a=1",
    "string 5",
    "string b=2",
    "false",
    "true",
  ]);
  await played.deliver();
  assert.deepEqual(take(played), ["onSelect undefined undefined"]);
  await played.deliver();
  assert.deepEqual(take(played), [
    "onOpen undefined undefined",
    "onProgress 3 3",
    "onComplete undefined undefined",
  ]);
  assert.deepEqual(requests, [["POST", "b=2", "https://example.test/x.txt"]]);
});

test("an upload a server refuses tells its status alone, and one that reaches none fails", async () => {
  let status = 404;
  const played = await play(
    `
var ref = new flash.net.FileReference(), listener = {}, uploads = 0;
var names = ["onOpen", "onProgress", "onComplete", "onHTTPError"];
function hear(name) { listener[name] = function (file, a, b) { trace(name + " " + a + " " + b); }; }
for (var i = 0; i < names.length; i++) { hear(names[i]); }
listener.onSelect = function () { ref.upload("https://example.test/a"); };
listener.onHTTPError = function (file, status) { trace("status " + status); ref.upload("https://example.test/b"); };
listener.onIOError = function () { trace("failed"); };
ref.addListener(listener);
ref.browse();`,
    {
      fileHost: {
        browse: async () => [
          { name: "a.txt", size: 2, modificationDate: 1, read: async () => new Uint8Array(2) },
        ],
        save: async () => null,
      },
      fetch: async () => {
        const answer = { bytes: null, status, headers: [] };
        status = 0;
        return answer;
      },
    },
  );
  for (let i = 0; i < 4; i++) {
    await played.deliver();
  }

  assert.deepEqual(take(played), [
    "onOpen undefined undefined",
    "onProgress 2 2",
    "status 404",
    "onOpen undefined undefined",
    "failed",
  ]);
});

test("each reference has listeners of its own, a plain property over its prototype's", async () => {
  const played = await play(`
function test(Class) {
  var a = new Class(), b = new Class(), l = {};
  trace(Class.prototype.addListener === AsBroadcaster.addListener);
  a.addListener(l);
  trace(a._listeners.length + " " + b._listeners.length + " " + a.isPropertyEnumerable("_listeners"));
  delete a._listeners; a.addListener(l);
  trace(a.hasOwnProperty("_listeners") + " " + Class.prototype._listeners.length + " " + b._listeners.length);
}
test(flash.net.FileReference); test(flash.net.FileReferenceList);`);
  const each = ["true", "1 0 true", "false 1 0"];
  assert.deepEqual(take(played), [...each, ...each]);
});
