// webJpegXrDecode's Web Workers, faked in node, each running the thread's own
// code (@swf2es/player/jpegxr-thread) on a port of the test's: the pixels are
// the player's decoder's; two workers at most, the next image to the one with
// less to do; both end once idle; and where one does not start, fails or
// says nothing, its images are given back and none hangs.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { JXR_444, jxrEncode } from "@swf2es/native/atf";
import { webJpegXrDecode } from "@swf2es/player-hosts/workers";
import { decodeJpegXr } from "../../../packages/player/dist/bitmap/jpegxr.js";
import type { JpegXrAnswer, JpegXrJob } from "../../../packages/player/dist/jpegxr-thread.js";
import { serveJpegXrThread } from "../../../packages/player/dist/jpegxr-thread.js";

const made: FakeWorker[] = [];

/** A Web Worker whose script runs only as the test has it run. */
class FakeWorker {
  onmessage: ((event: { data: JpegXrAnswer }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  terminated = false;
  readonly url: string;
  /** What the page posted, not yet decoded. */
  readonly jobs: JpegXrJob[] = [];
  private pinged = false;
  private receive: ((job: JpegXrJob | "ping") => void) | null = null;

  constructor(url: string | URL) {
    this.url = String(url);
    if (this.url.includes("throws")) {
      throw new Error("refused at once");
    }

    made.push(this);
  }

  postMessage(job: JpegXrJob | "ping", transfer: ArrayBuffer[] = []): void {
    if (job === "ping") {
      this.pinged = true;
      return;
    }

    this.jobs.push(structuredClone(job, { transfer }));
  }

  terminate(): void {
    this.terminated = true;
  }

  /** The script runs. */
  run(): void {
    serveJpegXrThread({
      post: (answer, transfer) =>
        this.onmessage?.({ data: structuredClone(answer, { transfer: [...transfer] }) }),
      listen: (receive) => {
        this.receive = receive;
      },
    });
    assert.ok(this.pinged, "the page asked whether it runs");
    this.receive?.("ping");
  }

  /** It decodes the next image posted. */
  decode(): void {
    this.receive?.(this.jobs.shift() as JpegXrJob);
  }

  fail(message = ""): void {
    this.onerror?.({ message, preventDefault: () => {} });
  }
}

// A page of the scripts' own origin.
Object.assign(globalThis, { Worker: FakeWorker, origin: "https://test.invalid" });
// More cores than one, whatever the machine's: two workers.
Object.defineProperty(globalThis, "navigator", { value: { hardwareConcurrency: 8 } });

/** A picture as a lossy JPEG XR, whose colours pass their alpha here and there. */
function file(width: number, height: number, alpha: boolean): Uint8Array {
  const pixels = new Uint32Array(width * height);
  for (let i = 0; i < pixels.length; i++) {
    const a = alpha ? (i * 7) & 0xff : 0xff;
    pixels[i] = ((a << 24) | ((a >> 1) << 16) | (Math.min(a, i & 0xff) << 8) | (a >> 2)) >>> 0;
  }

  const subsampling = JXR_444;
  return jxrEncode(pixels, width, height, {
    alpha,
    quantization: 40,
    subsampling,
    trimFlexBits: 0,
  });
}

/** The workers and decoder of a page of its own. */
function page(name: string) {
  made.length = 0;
  return webJpegXrDecode({ url: `https://test.invalid/${name}.js` });
}

test("a worker's pixels are the player's decoder's, and the file stays the caller's", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.after(() => mock.timers.reset());
  const decode = page("pixels");
  for (const alpha of [false, true]) {
    const given = file(40, 24, alpha);
    const kept = given.slice();
    const image = decode(given);
    made[0].run();
    made[0].decode();
    assert.deepEqual(await image, decodeJpegXr(kept));
    assert.deepEqual(given, kept);
  }

  // Cut short, it is one Flash cannot read.
  const cut = decode(file(40, 24, true).subarray(0, 200));
  made[0].decode();
  assert.equal(await cut, null);
  assert.equal(made.length, 1, "one worker, as none was busy");
});

test("two workers at most, the next image to the one with less to do, ended once idle", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.after(() => mock.timers.reset());
  const decode = page("two");
  const images = [
    decode(file(64, 64, true)),
    decode(file(16, 16, true)),
    decode(file(16, 16, true)),
    decode(file(16, 16, true)),
  ];
  assert.deepEqual(
    made.map((worker) => worker.jobs.length),
    [1, 3],
  );
  for (const worker of made) {
    worker.run();
    while (worker.jobs.length > 0) {
      worker.decode();
    }
  }

  assert.deepEqual(
    (await Promise.all(images)).map((image) => image?.width),
    [64, 16, 16, 16],
  );
  mock.timers.tick(9_999);
  assert.deepEqual(
    made.map((worker) => worker.terminated),
    [false, false],
  );
  // One more image in time keeps them.
  const more = decode(file(16, 16, true));
  mock.timers.tick(9_999);
  made[0].decode();
  await more;
  mock.timers.tick(9_999);
  assert.ok(!made[0].terminated);
  mock.timers.tick(1);
  assert.deepEqual(
    made.map((worker) => worker.terminated),
    [true, true],
  );

  // And the next starts another.
  const later = decode(file(16, 16, true));
  assert.equal(made.length, 3);
  made[2].run();
  made[2].decode();
  assert.equal((await later)?.width, 16);
});

test("where no worker starts, its images are given back, and none is tried again", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.after(() => mock.timers.reset());
  // A policy that refuses the script is told by the error event, or by a throw.
  const refused = page("refused");
  const first = refused(file(16, 16, true));
  const second = refused(file(16, 16, true));
  assert.equal(made.length, 2);
  made[0].fail();
  made[1].fail();
  await assert.rejects(first, /did not load, or a policy refuses it/);
  await assert.rejects(second, /did not load/);
  await assert.rejects(refused(file(16, 16, true)), /did not load/);
  assert.equal(made.length, 2);

  await assert.rejects(page("throws")(file(16, 16, true)), /refused at once/);

  // One that never says it runs is given up on after a while.
  const silent = page("silent");
  const waiting = silent(file(16, 16, true));
  mock.timers.tick(10_000);
  await assert.rejects(waiting, /did not run within 10 s/);
  assert.ok(made[0].terminated);
  await assert.rejects(silent(file(16, 16, true)), /did not run/);
  assert.equal(made.length, 1);
});

test("a worker lost with images under way gives back its own alone", async (t) => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.after(() => mock.timers.reset());
  const decode = page("lost");
  const images = [decode(file(32, 32, true)), decode(file(32, 32, true))];
  made[0].run();
  made[1].run();
  made[0].fail("out of memory");
  await assert.rejects(images[0], /out of memory/);
  made[1].decode();
  assert.equal((await images[1])?.width, 32);

  // It ran, so another takes its place where one is wanted.
  const more = [decode(file(32, 32, true)), decode(file(32, 32, true))];
  assert.equal(made.length, 3);
  made[1].decode();
  made[2].run();
  made[2].decode();
  assert.equal((await Promise.all(more)).length, 2);

  // The other left alone and idle still ends.
  mock.timers.tick(10_000);
  assert.ok(made[1].terminated && made[2].terminated);
});
