// A SWF's large JPEG XR images in the web element, in headless Chrome, three
// of them loaded from bytes at once: decoded on two Web Workers at most, the
// SWF playing on meanwhile, and the workers gone once idle; and where the
// page has none, by its configuration or its policy, or they fail before
// their script runs or after, by the page, every image shown all the same.
// The pixels are the same each way.
//
//   node tests/web/jpegxr.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { compiler } from "../player/scripts.ts";
import { importMapSource } from "../player/serve.ts";

const abc = compiler(fileURLToPath(new URL("out/jpegxr/", import.meta.url)))(
  "JpegXrImages",
  readFileSync(new URL("scripts/JpegXrImages.as", import.meta.url), "utf8"),
);
const bytes = [...bare(abc, 1, "JpegXrImages")];

interface Run {
  /** The images' traces, in their numbers' order. */
  images: string[];
  /** The frames played until the last image came. */
  frames: number;
  /** The element's warnings and errors. */
  said: string[];
  /** The scripts of the Web Workers made meanwhile. */
  made: string[];
}

/** Run in the page: the element's play of the SWF, and the Web Workers it makes. */
const setup = `
const workers = { made: [], live: 0 };
const PageWorker = globalThis.Worker;
globalThis.Worker = class extends PageWorker {
  constructor(url, options) {
    super(url, options);
    workers.made.push(String(url));
    workers.live++;
  }
  terminate() {
    workers.live--;
    super.terminate();
  }
};
globalThis.jpegXrWorkers = workers;
globalThis.jpegXrRun = async (script) => {
  const web = await import("@swf2es/web");
  const traces = [];
  const said = [];
  web.configure({
    jpegXrWorkerUrl: script,
    logger: {
      info: (line) => traces.push(line),
      warn: (line) => said.push(line),
      error: (line) => said.push(line),
    },
  });
  const before = workers.made.length;
  const element = document.createElement("swf2es-player");
  document.body.append(element);
  await element.load(Uint8Array.from(${JSON.stringify(bytes)}));
  const start = performance.now();
  while (!traces.some((line) => line.startsWith("frames")) && performance.now() - start < 60000) {
    await new Promise((done) => setTimeout(done, 20));
  }
  element.destroy();
  element.remove();
  return {
    images: traces.filter((line) => line.startsWith("image")).sort(),
    frames: Number(traces.find((line) => line.startsWith("frames"))?.split(" ")[1]),
    said,
    made: workers.made.slice(before),
  };
};
/** A worker script of \`source\`, a module. */
globalThis.jpegXrScript = (source) =>
  URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
true`;

type Evaluate = Parameters<Parameters<typeof withPage>[1]>[0];

async function answer<T>(evaluate: Evaluate, expression: string): Promise<T> {
  const { value, exception } = await evaluate<T>(expression);
  assert.equal(exception, null, exception ?? undefined);
  return value as T;
}

const play = (evaluate: Evaluate, script: string) => answer<Run>(evaluate, `jpegXrRun(${script})`);

const THREAD = "/player-hosts/thread/player-hosts/web-jpegxr-thread.js";
/** What the element says, once a page, where its own thread decodes. */
const OWN = /^swf2es: JPEG XR images decode on the page's thread: /;

const pixels = await withPage("runSwf", async (evaluate) => {
  await answer(evaluate, setup);

  // Without workers, as a page before had it: the frame waits for the images.
  const own = await play(evaluate, "null");
  assert.equal(own.images.length, 3, `${own.said}`);
  assert.deepEqual(own.made, []);
  assert.deepEqual(own.said, []);

  const threads = await play(evaluate, "undefined");
  assert.deepEqual(threads.images, own.images);
  assert.deepEqual(threads.said, []);
  assert.equal(threads.made.length, 2, `${threads.made}`);
  assert.ok(threads.made.every((url) => url.endsWith(THREAD)));

  // Workers half a second late with each: 24 frames a second go on.
  const slow = await play(
    evaluate,
    `jpegXrScript(\`
      import "\${location.origin}${THREAD}";
      const decode = onmessage;
      onmessage = (event) => setTimeout(() => decode(event), 500);
    \`)`,
  );
  assert.deepEqual(slow.images, own.images);
  assert.ok(slow.frames - own.frames >= 6, `${slow.frames} frames, ${own.frames} held`);

  // Ten seconds after their last image.
  const start = Date.now();
  let live = -1;
  while (live !== 0 && Date.now() - start < 40_000) {
    await new Promise((done) => setTimeout(done, 250));
    live = await answer<number>(evaluate, "jpegXrWorkers.live");
  }

  assert.equal(live, 0, "idle Web Workers stayed");

  // One that stops with images under way, and one whose script is not there.
  const lost = await play(
    evaluate,
    `jpegXrScript(\`
      onmessage = ({ data }) => {
        if (data !== "ping") throw new Error("lost");
        postMessage("ready");
      };
    \`)`,
  );
  assert.deepEqual(lost.images, own.images);
  assert.equal(lost.said.length, 1);
  assert.match(lost.said[0], OWN);
  const none = await play(evaluate, '"/not-there.js"');
  assert.deepEqual(none.images, own.images);
  return own.images;
});
console.log(
  "ok JPEG XR images: on two workers at most as the SWF plays on, and by the page where none runs",
);

// A policy that lets a page start no worker, as many a site's.
await withPage(
  "runSwf",
  async (evaluate) => {
    await answer(evaluate, setup);
    const refused = await play(evaluate, "undefined");
    assert.deepEqual(refused.images, pixels);
    assert.equal(refused.said.length, 1, `${refused.said}`);
    assert.match(refused.said[0], OWN);
  },
  false,
  { csp: `script-src 'self' 'unsafe-eval' ${importMapSource}; worker-src 'none'` },
);
console.log("ok JPEG XR images: under a policy that refuses workers");
