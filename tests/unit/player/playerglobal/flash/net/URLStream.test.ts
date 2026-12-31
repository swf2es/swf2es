import assert from "node:assert/strict";
import { test } from "node:test";
import { avm2 } from "@swf2es/runtime";
import type { FetchRequest, FetchResult } from "../../../../../../packages/player/dist/hosts.js";
import { urlStreamNatives } from "../../../../../../packages/player/dist/playerglobal/flash/net/URLStream.js";
import type { Scripting } from "../../../../../../packages/player/dist/scripting.js";

test("URLStream delivers fetched bytes on a frame and discards a closed request", async () => {
  const events: string[] = [];
  const errors: string[] = [];
  const requests: {
    url: string;
    signal: AbortSignal;
    answer: (result: FetchResult) => void;
  }[] = [];
  const frame: (() => void)[] = [];
  /** The host's answer to its request `n`, and the frame after it. */
  const deliver = async (n: number, result: FetchResult) => {
    requests[n].answer(result);
    await new Promise((done) => setImmediate(done));
    for (const event of frame.splice(0)) {
      event();
    }
  };
  const rt = {
    defaultObjectEncoding: 3,
    classNamed: (name: string) => name,
    construct: (name: string) => ({ $type: name, $stopped: 0 }),
    publicName: (name: string) => name,
    getProperty: (object: Record<string, unknown>, name: string) => object[name],
    toString: String,
    error: (_name: string, id: number) => new Error(`Error #${id}`),
    call: (fn: (event: { $type: string }) => void, _receiver: unknown, event: { $type: string }) =>
      fn(event),
  };
  const scripting = {
    rt,
    event: (type: string) => ({ $type: type, $stopped: 0 }),
    progressEvent: () => ({ $type: "progress", $stopped: 0 }),
    ioErrorEvent: (text: string) => ({ $type: "ioError", $text: text, $stopped: 0 }),
    httpStatus: (status: number) => ({ $type: "httpStatus", $status: status, $stopped: 0 }),
    // Flash Player content: AIR's response status is HTTPStatusEvent.test.ts's.
    httpResponseStatus: () => null,
    checkNetworking: () => {},
    url: "http://example.test/",
    fetch: ({ url }: FetchRequest, signal: AbortSignal) =>
      new Promise<FetchResult>((answer) => requests.push({ url, signal, answer })),
    hostEvents: { defer: (event: () => void) => frame.push(event), track: () => {} },
    uncaughtErrors: { asCaller: (told: () => void) => told },
  } as unknown as Scripting;
  const natives = urlStreamNatives(scripting);
  const key = (name: string) => natives[`flash.net::URLStream#${name}`](scripting.rt);
  const stream: Record<string, unknown> = {
    $listeners: new Map(
      ["open", "progress", "httpStatus", "complete", "ioError"].map((type) => [
        type,
        [
          {
            fn: (event: { $text?: string; $status?: number }) => {
              events.push(type);
              if (type === "ioError" && event.$text) {
                errors.push(event.$text);
              }
              if (type === "httpStatus") {
                errors.push(`status=${event.$status}`);
              }
            },
            capture: false,
            priority: 0,
          },
        ],
      ]),
    ),
  };

  // A stream not open refuses to be closed and read (FP32 and adl, as all below).
  for (const name of ["close", "get:bytesAvailable", "readByte", "readBytes", "readObject"]) {
    assert.throws(() => key(name).call(stream), /2029/, name);
  }
  assert.throws(() => key("readMultiByte").call(stream, 0, null), /2007/);
  assert.equal(key("get:connected").call(stream), false);
  // The private stop native may be called for cleanup without an open request.
  assert.doesNotThrow(() => key("stop").call(stream));
  key("load").call(stream, { $url: "data.bin", url: "data.bin" });
  assert.equal(requests[0].url, "http://example.test/data.bin");
  assert.equal(key("get:connected").call(stream), true);
  assert.equal(key("get:bytesAvailable").call(stream), 0);
  await deliver(0, { bytes: new Uint8Array([1, 2, 3]), status: 200, headers: [] });
  assert.deepEqual(events, ["open", "progress", "httpStatus", "complete"]);
  assert.equal(key("get:bytesAvailable").call(stream), 3);
  assert.deepEqual(
    [...avm2.bytesOf(scripting.rt, stream.$buffer as avm2.AsObject).buffer.subarray(0, 3)],
    [1, 2, 3],
  );

  key("load").call(stream, { $url: "cancel.bin", url: "cancel.bin" });
  key("close").call(stream);
  assert.throws(() => key("close").call(stream), /2029/);
  assert.equal(requests[1].signal.aborted, true);
  await deliver(1, { bytes: new Uint8Array([4]), status: 200, headers: [] });
  assert.deepEqual(events, ["open", "progress", "httpStatus", "complete"]);
  assert.equal(key("get:connected").call(stream), false);
  assert.throws(() => key("get:bytesAvailable").call(stream), /2029/);

  key("load").call(stream, { $url: "missing.bin?new=2", url: "missing.bin?new=2" });
  await deliver(2, { bytes: null, status: 404, headers: [] });
  assert.deepEqual(events, ["open", "progress", "httpStatus", "complete", "httpStatus", "ioError"]);
  assert.deepEqual(errors, [
    "status=200",
    "status=404",
    "Error #2032: Stream Error. URL: http://example.test/missing.bin?new=2",
  ]);
  // Open after a failure too, with nothing to read.
  assert.equal(key("get:connected").call(stream), true);
  assert.equal(key("get:bytesAvailable").call(stream), 0);

  key("load").call(stream, { $url: "local.bin", url: "local.bin" });
  await deliver(3, { bytes: null, status: 0, headers: [], local: true });
  assert.deepEqual(events.slice(-2), ["httpStatus", "ioError"]);
  assert.deepEqual(errors.slice(-2), ["status=0", "Error #2032: Stream Error"]);

  // A load refused closes the stream it was to replace.
  assert.throws(() => key("load").call(stream, null), /2007/);
  assert.equal(key("get:connected").call(stream), false);
  assert.throws(() => key("get:bytesAvailable").call(stream), /2029/);
});
