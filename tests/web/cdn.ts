// The browser build, swf2es, as a page gets it from a CDN, in headless
// Chrome: packages/swf2es/dist served from another origin with the headers
// unpkg and jsDelivr send, and pages that load it with one <script
// type="module"> tag, under the Content-Security-Policy its README gives.
// From its file's URL, as unpkg redirects to it, an AS3 SWF traces and an
// AVM1 SWF plays. From the package's own URL, as jsDelivr serves the file,
// on a cross-origin isolated page, two Flash Workers share a Mutex: their
// Web Workers start on the CDN's worker.js through a blob: script of the
// page's, as they do for a page in a sandboxed frame, which has no origin. An old page's Flash detection, run as its script loads, finds
// the plug-in that the bundle's classic plugin.js lists, and the <object>
// it writes plays. A page whose one script is polyfill.js has the same, its
// options read from swf2esConfig, and so do its frames of its own origin,
// however they come; a page with no Flash fetches nothing more, and what
// cannot work says so once. On a page that configures nothing, a SWF that asks for
// a Stage3D context gets one from the build's own backend chunk, which a SWF that
// does not ask never fetches; and with imageDecoding: "first-use", the
// decoders a SWF's images are decoded by come from a chunk that no page
// without the option fetches, nor one with it whose SWF has no image. Those
// of video come from a chunk fetched for a SWF that holds some alone. A
// SWF's large JPEG XR images are decoded on the build's own jpegxr-worker.js,
// which a page fetches with the first of them alone.
// Nothing is reported as an error, and nothing asked of the CDN is missing.
// Run after `pnpm build`, which builds the bundle.
//
//   node tests/web/cdn.ts
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { binary } from "../../packages/native/dist/image/binary.js";
import { decodeImage } from "../../packages/native/dist/image/index.js";
import { binary as videoBinary } from "../../packages/native/dist/video/binary.js";
import { flashAssembler, script } from "../avm1-script.ts";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { compileScripts } from "../player/scripts.ts";
import { videoFile, videoTags } from "../player/videos.ts";
import * as w from "../swf-writer.ts";
import { abc, tables, u30 } from "../unit/codegen/abc-builder.ts";
import { detection } from "./detection.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = fileURLToPath(new URL("../../packages/swf2es/dist/", import.meta.url));
const out = `${here}out/cdn/`;
const VERSION = "swf2es@0.1.0";

if (!existsSync(`${dist}swf2es.js`)) {
  throw new Error("packages/swf2es is not built: run pnpm build first");
}

/** What the CDN was asked for, and what it did not have. */
const asked: string[] = [];
const missing: string[] = [];
const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json",
};
/** polyfill.js where swf2es.js is not beside it. */
const ALONE = "/alone/polyfill.js";
/** A page of the CDN's origin in a frame, which tells what became of it. */
const elsewhere = `<!doctype html><object type="application/x-shockwave-flash" data="as3.swf"></object>
<script>
addEventListener("load", () => setTimeout(() => console.log("elsewhere " +
  navigator.plugins.namedItem("Shockwave Flash") + " " + document.querySelectorAll("object").length)));
</script>`;
const cdn = createServer((request, response) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (path === "/elsewhere.html") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(elsewhere);
    return;
  }

  asked.push(path);
  // jsDelivr serves the main file at the package's URL; every file under its path in the package.
  const file =
    path === `/${VERSION}`
      ? `${dist}swf2es.js`
      : path === ALONE
        ? `${dist}polyfill.js`
        : path.startsWith(`/${VERSION}/dist/`)
          ? normalize(join(dist, path.slice(`/${VERSION}/dist/`.length)))
          : null;
  const headers = {
    "access-control-allow-origin": "*",
    "cross-origin-resource-policy": "cross-origin",
  };
  if (file === null || !file.startsWith(dist) || !existsSync(file)) {
    if (path !== new URL("swf2es.js", `http://localhost${ALONE}`).pathname) {
      missing.push(path);
    }

    response.writeHead(404, headers);
    response.end();
    return;
  }

  response.writeHead(200, {
    ...headers,
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
  });
  response.end(readFileSync(file));
});
await new Promise<void>((done) => cdn.listen(0, "127.0.0.1", done));
// Another port, so another origin than the pages'.
const origin = `http://127.0.0.1:${(cdn.address() as { port: number }).port}`;

// Strings 1 trace, 2 "", 3 the line. Namespace 1 public. Multiname 1 trace.
// findpropstrict trace, pushstring 3, callpropvoid trace 1, returnvoid.
const as3Line = "as3 from the cdn";
const hello = abc(
  {
    strings: ["trace", "", as3Line],
    namespaces: [[0x16, ...u30(2)]],
    multinames: [[0x07, ...u30(1), ...u30(1)]],
  },
  tables({
    methods: [{}],
    scripts: [{ init: 0 }],
    bodies: [
      {
        method: 0,
        code: [0xd0, 0x30, 0x5d, 1, 0x2c, 3, 0x4f, 1, 1, 0x47],
        maxStack: 2,
        maxScopeDepth: 2,
      },
    ],
  }),
);
// ActionPush of the line, ActionTrace, ActionStop, ActionEnd.
const avm1Line = "avm1 from the cdn";
const pushed = [0, ...Buffer.from(avm1Line), 0];
const avm1Actions = [0x96, pushed.length & 0xff, pushed.length >> 8, ...pushed, 0x26, 0x07, 0x00];
const workerMutexTrace = readFileSync(`${here}../player/references/worker-mutex/trace.txt`, "utf8")
  .replace(/\n$/, "")
  .split(/\r|\n/);

const site = `${out}site/`;
mkdirSync(site, { recursive: true });
writeFileSync(
  `${site}as3.swf`,
  w.swf({
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [w.fileAttributes(true), w.doAbc(hello, "hello"), w.showFrame(), w.end()],
  }),
);
writeFileSync(
  `${site}avm1.swf`,
  w.swf({
    version: 8,
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [w.doAction(avm1Actions), w.showFrame(), w.end()],
  }),
);
const mutex = compileScripts(["WorkerMutex"], out).get("WorkerMutex") as Uint8Array;
// SWF 26, as the player tests' worker-mutex case has it.
const mutexSwf = bare(mutex, 1, "WorkerMutex");
mutexSwf[3] = 26;
writeFileSync(`${site}worker-mutex.swf`, mutexSwf);

/** A page of the given players that loads the bundle from `src` under the README's policy. */
const page = (src: string, players: string[]) => `<!doctype html>
<html>
<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="script-src 'self' ${origin} 'unsafe-eval' 'wasm-unsafe-eval'; worker-src ${origin} blob:">
<script type="module" src="${src}"></script>
</head>
<body>
${players.map((swf) => `<swf2es-player src="${swf}" width="100" height="100"></swf2es-player>`).join("\n")}
</body>
</html>`;
writeFileSync(
  `${site}index.html`,
  page(`${origin}/${VERSION}/dist/swf2es.js`, ["as3.swf", "avm1.swf"]),
);
writeFileSync(`${site}gpu.html`, page("gpu.js", ["as3.swf", "avm1.swf"]));
writeFileSync(
  `${site}gpu.js`,
  `import { configure } from "${origin}/${VERSION}/dist/swf2es.js";\nconfigure({ drawer: "gpu" });\n`,
);
writeFileSync(`${site}workers.html`, page(`${origin}/${VERSION}`, ["worker-mutex.swf"]));
// An old page that looks for Flash as soon as its script loads, as swfobject does, and writes the
// <object> for watchFlash only if it finds it: the bundle's classic plugin.js, loaded before, has
// listed it by then, as no module could. Its own scripts are files, under the README's policy.
writeFileSync(
  `${site}detect.html`,
  `<!doctype html>
<html>
<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="script-src 'self' ${origin} 'unsafe-eval' 'wasm-unsafe-eval'; worker-src ${origin} blob:">
<script src="${origin}/${VERSION}/dist/plugin.js" crossorigin></script>
<script src="detect.js"></script>
<script type="module" src="replace.js"></script>
</head>
<body>
<div id="movie"></div>
<script src="embed.js"></script>
</body>
</html>`,
);
writeFileSync(`${site}detect.js`, `${detection}\nvar version = flashVersion();\n`);
writeFileSync(
  `${site}embed.js`,
  `console.log("flash " + version.join(","));
document.getElementById("movie").innerHTML = version[0] >= 10
  ? '<object type="application/x-shockwave-flash" data="as3.swf" width="100" height="100"></object>'
  : "<p>Flash Player required</p>";
`,
);
writeFileSync(
  `${site}replace.js`,
  `import { watchFlash } from "${origin}/${VERSION}/dist/swf2es.js";\nwatchFlash();\n`,
);

// Pages whose one script of swf2es's is polyfill.js, under the README's policy.
const POLYFILL = `${origin}/${VERSION}/dist/polyfill.js`;
const onePage = (head: string, body: string) => `<!doctype html>
<html>
<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="script-src 'self' ${origin} 'unsafe-eval' 'wasm-unsafe-eval'; worker-src ${origin} blob:">
${head}
</head>
<body>
${body}
</body>
</html>`;
const object =
  '<object type="application/x-shockwave-flash" data="as3.swf" width="100" height="100"></object>';
// The old page again, its options set before, the script there twice, and a player in the markup
// beside its Flash: each starts with the options, the one in the markup from its first moment.
writeFileSync(
  `${site}one.html`,
  onePage(
    `<script src="one-config.js"></script>
<script src="${POLYFILL}"></script>
<script src="${POLYFILL}"></script>
<script src="watchers.js"></script>
<script src="detect.js"></script>`,
    `<swf2es-player src="avm1.swf" width="100" height="100"></swf2es-player>
<div id="movie"></div>
<script src="embed.js"></script>`,
  ),
);
writeFileSync(
  `${site}one-config.js`,
  `window.swf2esConfig = {
  logger: {
    info(line) {
      console.log("page: " + line);
      dispatchEvent(new Event("played"));
    },
  },
  loadingScreen: () => { console.log("loading"); },
};
/** What watches the page for tags, by the time its own scripts run. */
let watchers = 0;
window.MutationObserver = class extends MutationObserver {
  constructor(listener) {
    super(listener);
    watchers++;
  }
};
`,
);
writeFileSync(`${site}watchers.js`, 'console.log("watchers " + watchers);\n');
writeFileSync(
  `${site}one-none.html`,
  onePage(
    `<script src="${POLYFILL}"></script>
<script src="detect.js"></script>`,
    '<iframe src="none.html"></iframe><object data="picture.svg"></object>',
  ),
);
writeFileSync(`${site}none.html`, "<!doctype html><p>No Flash</p>");
writeFileSync(`${site}picture.svg`, '<svg xmlns="http://www.w3.org/2000/svg"/>');
writeFileSync(
  `${site}one-errors.html`,
  onePage(
    `<script type="module" src="${POLYFILL}"></script>
<script src="${origin}${ALONE}"></script>`,
    object,
  ),
);

// Frames of the page's origin, each of whose first script looks for Flash and writes it, so that
// the plug-in is there before it or never: one in the markup, which then goes to another page;
// one in a frame; one a script adds; one a script writes, never closed, as old pages left them.
// One with swf2es's two scripts of its own keeps to those, and one of another origin is let be.
const framePage = (name: string) => `<!doctype html>
<script>
${detection}
console.log("${name} " + flashVersion()[0]);
document.write(flashVersion()[0] >= 10 ? '${object}' : "Flash Player required");
</script>`;
for (const name of ["first", "second", "inner", "added"]) {
  writeFileSync(`${site}frame-${name}.html`, framePage(name));
}
writeFileSync(
  `${site}frame-outer.html`,
  '<!doctype html><iframe id="inner" src="frame-inner.html"></iframe>',
);
writeFileSync(
  `${site}frame-own.html`,
  `<!doctype html>
<script src="${origin}/${VERSION}/dist/plugin.js" crossorigin></script>
<script type="module">
  import { configure, watchFlash } from "${origin}/${VERSION}/dist/swf2es.js";
  configure({ logger: { info: (line) => console.log("own: " + line) } });
  watchFlash();
</script>
<script>
  // The page read, its module still to run.
  document.addEventListener("readystatechange", () => {
    if (document.readyState === "interactive") {
      document.body.insertAdjacentHTML("beforeend", '${object}');
    }
  });
</script>
<p></p>`,
);
writeFileSync(
  `${site}one-frames.html`,
  onePage(
    `<script src="one-config.js"></script>
<script src="${POLYFILL}"></script>`,
    `<iframe id="moving" src="frame-first.html"></iframe>
<iframe id="outer" src="frame-outer.html"></iframe>
<iframe id="own" src="frame-own.html"></iframe>
<iframe id="written"></iframe>
<iframe src="${origin}/elsewhere.html"></iframe>
<script src="frames.js"></script>`,
  ),
);
writeFileSync(
  `${site}frames.js`,
  `const frame = (id) => document.getElementById(id);
let played = 0;
addEventListener("played", () => {
  // The first and the inner one.
  if (++played !== 2) {
    return;
  }

  frame("moving").src = "frame-second.html";
  const added = document.createElement("iframe");
  added.id = "added";
  added.src = "frame-added.html";
  document.body.append(added);
  frame("written").contentDocument.write(${JSON.stringify(object)});
});
/** The tags in each frame: players made, Flash's left, and this script's copies. */
const tagsInFrames = () => ["moving", "inner", "own", "written", "added"].map((id) => {
  const { contentDocument } = id === "inner" ? frame("outer").contentDocument.getElementById(id) : frame(id);
  return [id, ...["swf2es-player", "object", "script[src$='polyfill.js']"].map((tag) => contentDocument.querySelectorAll(tag).length)].join(" ");
});
`,
);
const captureAbc = compileScripts(
  [
    {
      name: "CaptureCdn",
      source: `package {
  import flash.display.Sprite;
  import flash.media.Microphone;
  import flash.events.SampleDataEvent;
  public class CaptureCdn extends Sprite {
    private var mic:Microphone;
    public function CaptureCdn() {
      mic = Microphone.getMicrophone();
      if (!mic) { trace("capture unavailable"); return; }
      mic.rate = 44;
      mic.setSilenceLevel(0);
      mic.addEventListener(SampleDataEvent.SAMPLE_DATA, samples);
    }
    private function samples(event:SampleDataEvent):void {
      var audible:Boolean = false;
      while (event.data.bytesAvailable) { if (Math.abs(event.data.readFloat()) > 0.001) audible = true; }
      if (audible) { mic.removeEventListener(SampleDataEvent.SAMPLE_DATA, samples); trace("capture from cdn"); }
    }
  }
}`,
    },
  ],
  out,
).get("CaptureCdn");
if (!captureAbc) {
  throw new Error("missing capture ABC");
}
writeFileSync(`${site}capture.swf`, bare(captureAbc, 1, "CaptureCdn"));
writeFileSync(`${site}capture.html`, page(`${origin}/${VERSION}`, ["capture.swf"]));

// A SWF that asks for a context and clears it, and the pages that configure nothing: one plays
// only it, the other only a SWF that never asks.
const stage3DLine = "stage3d from the cdn";
const stage3DAbc = compileScripts(
  [
    {
      name: "Stage3DCdn",
      source: `package {
  import flash.display.Sprite;
  import flash.display.Stage3D;
  import flash.events.ErrorEvent;
  import flash.events.Event;
  public class Stage3DCdn extends Sprite {
    public function Stage3DCdn() {
      var slot:Stage3D = stage.stage3Ds[0];
      slot.addEventListener(ErrorEvent.ERROR, function(e:ErrorEvent):void { trace("stage3d error " + e.errorID); });
      slot.addEventListener(Event.CONTEXT3D_CREATE, function(e:Event):void {
        slot.context3D.configureBackBuffer(32, 32, 0, false);
        slot.context3D.clear(0, 1, 0, 1);
        slot.context3D.present();
        trace("${stage3DLine}");
      });
      slot.requestContext3D();
    }
  }
}`,
    },
  ],
  out,
).get("Stage3DCdn");
if (!stage3DAbc) {
  throw new Error("missing Stage3D ABC");
}
writeFileSync(`${site}stage3d.swf`, bare(stage3DAbc, 1, "Stage3DCdn"));
writeFileSync(`${site}stage3d.js`, `import "${origin}/${VERSION}/dist/swf2es.js";\n`);
writeFileSync(`${site}stage3d.html`, page("stage3d.js", ["stage3d.swf"]));
writeFileSync(`${site}stage3d-unasked.html`, page("stage3d.js", ["as3.swf"]));

// A SWF of large JPEG XR images, which jpegxr.ts plays without the bundle.
const jpegXrAbc = compileScripts(
  [
    {
      name: "JpegXrImages",
      source: readFileSync(`${here}scripts/JpegXrImages.as`, "utf8"),
    },
  ],
  out,
).get("JpegXrImages");
if (!jpegXrAbc) {
  throw new Error("missing JPEG XR ABC");
}
writeFileSync(`${site}jpegxr.swf`, bare(jpegXrAbc, 1, "JpegXrImages"));
writeFileSync(`${site}jpegxr.html`, page(`${origin}/${VERSION}`, ["jpegxr.swf"]));

// That and a SWF whose Flash Worker answers it, in a sandboxed frame. Such a frame has no origin,
// so the SWFs are in its page, and its console, another process's, is told through the page above.
const workerLine = "a worker's answer";
const workerAbc = compileScripts(
  [
    {
      name: "WorkerCdn",
      source: `package {
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.system.MessageChannel;
  import flash.system.Worker;
  import flash.system.WorkerDomain;
  public class WorkerCdn extends Sprite {
    private var channel:MessageChannel;
    public function WorkerCdn() {
      if (!Worker.current.isPrimordial) {
        channel = Worker.current.getSharedProperty("answer");
        channel.send("${workerLine}");
        return;
      }

      var worker:Worker = WorkerDomain.current.createWorker(loaderInfo.bytes);
      channel = worker.createMessageChannel(Worker.current);
      worker.setSharedProperty("answer", channel);
      channel.addEventListener(Event.CHANNEL_MESSAGE, function(e:Event):void {
        trace(channel.receive());
        worker.terminate();
      });
      worker.start();
    }
  }
}`,
    },
  ],
  out,
).get("WorkerCdn");
if (!workerAbc) {
  throw new Error("missing Worker ABC");
}
const inline = (abc: Uint8Array, name: string) =>
  `data:application/x-shockwave-flash;base64,${Buffer.from(bare(abc, 1, name)).toString("base64")}`;
writeFileSync(
  `${site}sandboxed-frame.html`,
  page(`${origin}/${VERSION}`, [
    inline(workerAbc, "WorkerCdn"),
    inline(jpegXrAbc, "JpegXrImages"),
  ]).replace("<script", '<script src="tell.js"></script>\n<script'),
);
writeFileSync(
  `${site}tell.js`,
  `for (const kind of ["log", "warn", "error"]) {
  console[kind] = (...args) => parent.postMessage([kind, args.join(" ")], "*");
}\n`,
);
writeFileSync(
  `${site}sandboxed.html`,
  `<!doctype html>
<script>onmessage = ({ data: [kind, text] }) => console[kind](text);</script>
<iframe sandbox="allow-scripts" src="sandboxed-frame.html" width="400" height="300"></iframe>`,
);
const jpegXrWorker = `/${VERSION}/dist/jpegxr-worker.js`;

/** The URL of the build's one chunk that holds `marker`. */
function chunkOf(marker: string): string {
  const chunks = readdirSync(`${dist}chunks/`).filter((file) => file.endsWith(".js"));
  const found = chunks.filter((file) =>
    readFileSync(`${dist}chunks/${file}`, "utf8").includes(marker),
  );
  assert.equal(found.length, 1, `one chunk among ${chunks.join(" ")}`);
  return `/${VERSION}/dist/chunks/${found[0]}`;
}

/** Stage3D's WebGL backend's, by the message only its factory throws. */
const backendChunk = chunkOf("WebGL2 is unavailable");

// An AVM1 SWF that reads a pixel of a JPEG as its first frame runs, on a page that decodes images
// at their first use and on one that does not.
const jpeg = readFileSync(`${here}../unit/native-image/baseline-444.jpg`);
const reading = script(
  `var b = flash.display.BitmapData.loadBitmap("jpeg");
   trace("jpeg " + b.width + " by " + b.height + " " + b.getPixel32(7, 5));`,
  8,
);
writeFileSync(
  `${site}image.swf`,
  w.swf({
    version: 8,
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [
      w.tag(21, Uint8Array.from([1, 0, ...jpeg]), true),
      w.exportAssets([[1, "jpeg"]]),
      w.doAction([...reading(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  }),
);
const wuffs = decodeImage(new Uint8Array(jpeg), "jpeg");
assert.ok(wuffs);
const [r, g, b] = wuffs.rgba.subarray((5 * wuffs.width + 7) * 4);
const imageLine = `jpeg 37 by 23 ${(0xff000000 | (r << 16) | (g << 8) | b) >> 0}`;
writeFileSync(
  `${site}first-use.js`,
  `import { configure } from "${origin}/${VERSION}/dist/swf2es.js";\nconfigure({ imageDecoding: "first-use" });\n`,
);
writeFileSync(`${site}first-use.html`, page("first-use.js", ["image.swf"]));
writeFileSync(`${site}first-use-none.html`, page("first-use.js", ["as3.swf"]));
writeFileSync(`${site}image.html`, page(`${origin}/${VERSION}`, ["image.swf"]));
/** The decoders' chunk, by a run from the middle of their binary. */
const decodersChunk = chunkOf(binary.slice(50_000, 50_064));

// An AVM1 SWF that draws its own video into a bitmap: the first frame has a white corner.
const drawing = script(
  `var b = new flash.display.BitmapData(80, 48, false, 0x336699);
   b.draw(this);
   trace("video " + ((b.getPixel(8, 8) & 255) > 200) + " " + ((b.getPixel(40, 8) & 255) > 200));
   stop();`,
  8,
);
writeFileSync(
  `${site}video.swf`,
  w.swf({
    version: 8,
    width: 100,
    height: 100,
    frameCount: 1,
    tags: [
      ...videoTags(1, videoFile("lit"), 80, 48),
      w.place({ depth: 1, character: 1, ratio: 0 }),
      w.doAction([...drawing(flashAssembler()).end().bytes()]),
      w.showFrame(),
      w.end(),
    ],
  }),
);
writeFileSync(`${site}video.html`, page(`${origin}/${VERSION}`, ["video.swf"]));
const videoChunk = chunkOf(videoBinary.slice(50_000, 50_064));

/**
 * Load the page again, with the console and exceptions listened to from
 * its start, until `done` holds of its traces; its traces and errors.
 */
async function play(
  fresh: () => Promise<void>,
  listen: (method: string, listener: (params: Record<string, unknown>) => void) => void,
  send: <R>(method: string, params?: object) => Promise<R>,
  done: (traces: string[]) => boolean,
): Promise<{ traces: string[]; errors: string[] }> {
  const traces: string[] = [];
  const errors: string[] = [];
  // Only the fresh document's traces: the one before it, which withPage loaded and may still be
  // starting its SWFs on a busy machine, traced into these too until the navigation took it away,
  // its lines twice over with the fresh one's. Errors are kept, so that one the navigation itself
  // raised before the fresh document began is still reported.
  listen("Runtime.executionContextsCleared", () => {
    traces.length = 0;
  });
  listen("Runtime.consoleAPICalled", (params) => {
    const args = params.args as { value?: unknown; description?: string }[];
    const text = args.map((arg) => String(arg.value ?? arg.description ?? "")).join(" ");
    if (params.type === "log") {
      traces.push(text);
    } else if (params.type === "error" || params.type === "warning") {
      errors.push(text);
    }
  });
  listen("Runtime.exceptionThrown", (params) => {
    const details = params.exceptionDetails as {
      exception?: { description?: string };
      text: string;
    };
    errors.push(details.exception?.description ?? details.text);
  });
  // What the browser itself reports: a refusal by the policy, a failed load.
  await send("Log.enable");
  listen("Log.entryAdded", (params) => {
    const entry = params.entry as { level: string; text: string; url?: string };
    if (entry.level === "error" && !entry.url?.endsWith("/favicon.ico")) {
      errors.push(`${entry.text} ${entry.url ?? ""}`);
    }
  });
  await fresh();

  const start = Date.now();
  while (!done(traces) && errors.length === 0 && Date.now() - start < 60_000) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  return { traces, errors };
}

const mounts: [string, string][] = [["/cdn-test/", site]];
// Defined once the bundle has loaded.
const ready = "customElements.get('swf2es-player')";
let failures = 0;

async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`ok ${name}`);
  } catch (error) {
    failures++;
    console.log(`not ok ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
  }
}

await check("an AS3 and an AVM1 SWF play from the bundle's file on another origin", () =>
  withPage(
    ready,
    async (evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) =>
        [as3Line, avm1Line].every((line) => t.includes(line)),
      );
      assert.deepEqual(errors, []);
      assert.deepEqual([...traces].sort(), [as3Line, avm1Line].sort());
      const controls = await evaluate<number[]>(`(async () => {
        // The helper may come from a second module instance on a page
        // whose first import already registered the element.
        const { scripting } = await import("${origin}/${VERSION}/dist/swf2es.js?second");
        const [element, legacy] = document.querySelectorAll("swf2es-player");
        await Promise.all([element.ready, legacy.ready]);
        const movie = scripting(element);
        const point = movie.create("flash.geom.Point", 8, 9);
        movie.root.x = point.x + point.y;
        const avm1 = scripting(legacy, "avm1");
        avm1.root._x = 23;
        return [movie.root.x, avm1.root._x];
      })()`);
      assert.deepEqual(controls.value, [17, 23], controls.exception ?? "scripting from the CDN");
      // codegen.wasm and the renderer's chunk beside it, by relative URL.
      assert.ok(asked.includes(`/${VERSION}/dist/codegen.wasm`), asked.join(" "));
      assert.ok(
        asked.some((path) => path.startsWith(`/${VERSION}/dist/chunks/`)),
        asked.join(" "),
      );
    },
    false,
    { page: "cdn-test/gpu.html", mounts, isolated: false },
  ),
);

const gpuRequests = new Set(asked);
asked.length = 0;
await check("the default drawer loads the CPU chunk from the CDN", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) =>
        [as3Line, avm1Line].every((line) => t.includes(line)),
      );
      assert.deepEqual(errors, []);
      assert.deepEqual([...traces].sort(), [as3Line, avm1Line].sort());
      assert.ok(
        asked.some((path) => path.startsWith(`/${VERSION}/dist/chunks/`) && !gpuRequests.has(path)),
        asked.join(" "),
      );
    },
    false,
    { page: "cdn-test/index.html", mounts, isolated: false },
  ),
);

asked.length = 0;
await check("an old page's detection finds Flash from plugin.js and its <object> plays", () =>
  withPage(
    ready,
    async (evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) => t.includes(as3Line));
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, ["flash 32,0,0", as3Line]);
      assert.equal(
        (await evaluate<string>("document.getElementById('movie').firstElementChild.localName"))
          .value,
        "swf2es-player",
      );
      assert.ok(asked.includes(`/${VERSION}/dist/plugin.js`), asked.join(" "));
    },
    false,
    { page: "cdn-test/detect.html", mounts, isolated: false },
  ),
);

asked.length = 0;
await check(
  "polyfill.js alone lists Flash, plays the page's tags once each and takes its options",
  () =>
    withPage(
      ready,
      async (evaluate, send, fresh, listen) => {
        const { traces, errors } = await play(fresh, listen, send, (t) =>
          [as3Line, avm1Line].every((line) => t.includes(`page: ${line}`)),
        );
        assert.deepEqual(errors, []);
        assert.deepEqual(
          [...traces].sort(),
          [
            "flash 32,0,0",
            "loading",
            "loading",
            `page: ${as3Line}`,
            `page: ${avm1Line}`,
            "watchers 1",
          ].sort(),
        );
        assert.equal(
          (await evaluate<string>("document.getElementById('movie').firstElementChild.localName"))
            .value,
          "swf2es-player",
        );
      },
      false,
      { page: "cdn-test/one.html", mounts, isolated: false },
    ),
);

asked.length = 0;
await check("a page without Flash asks the CDN for polyfill.js alone", () =>
  withPage(
    "flashVersion",
    async (evaluate) => {
      const loaded = await evaluate<number[]>(`(async () => {
        if (document.readyState !== "complete") {
          await new Promise((done) => addEventListener("load", done));
        }

        await new Promise((done) => setTimeout(done, 100));
        return flashVersion();
      })()`);
      assert.deepEqual(loaded.value, [32, 0, 0], loaded.exception ?? "");
      assert.deepEqual([...new Set(asked)], [`/${VERSION}/dist/polyfill.js`]);
    },
    false,
    { page: "cdn-test/one-none.html", mounts, isolated: false },
  ),
);

await check("polyfill.js plays the Flash in the page's own frames, and lets others be", () =>
  withPage(
    // Not the element: the page itself has no Flash, so nothing of the player's.
    "tagsInFrames",
    async (evaluate, send, fresh, listen) => {
      // What a frame's own script found, and the line of each one's SWF.
      const told = [
        ...["added", "first", "inner", "second"].map((name) => `${name} 32`),
        "elsewhere null 1",
        `own: ${as3Line}`,
        ...Array(5).fill(`page: ${as3Line}`),
      ].sort();
      const { traces, errors } = await play(
        fresh,
        listen,
        send,
        (t) => t.filter((line) => line !== "loading").length >= told.length,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(traces.filter((line) => line !== "loading").sort(), told);
      assert.deepEqual((await evaluate<string[]>("tagsInFrames()")).value, [
        "moving 1 0 1",
        "inner 1 0 1",
        "own 1 0 0",
        "written 1 0 1",
        "added 1 0 1",
      ]);
    },
    false,
    { page: "cdn-test/one-frames.html", mounts, isolated: false },
  ),
);

await check(
  "polyfill.js says once each that a module cannot be it and that swf2es.js is missing",
  () =>
    withPage(
      "Array",
      async (evaluate, _send, fresh, listen) => {
        const errors: string[] = [];
        // Only the fresh document's, as `play` has its traces: the one before may still be telling.
        listen("Runtime.executionContextsCleared", () => {
          errors.length = 0;
        });
        listen("Runtime.consoleAPICalled", (params) => {
          errors.push(String((params.args as { value?: unknown }[])[0]?.value));
        });
        listen("Runtime.exceptionThrown", (params) => {
          errors.push(JSON.stringify(params));
        });
        await fresh();
        const start = Date.now();
        while (errors.length < 2 && Date.now() - start < 60_000) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }

        assert.deepEqual(errors.sort(), [
          `swf2es: ${origin}/alone/swf2es.js did not load, so this page's Flash does not play:`,
          'swf2es: polyfill.js does nothing here: load it with <script src="…/polyfill.js"></script>, without type="module"',
        ]);
        assert.equal(
          (await evaluate<number>("document.querySelectorAll('object').length")).value,
          1,
        );
      },
      false,
      { page: "cdn-test/one-errors.html", mounts, isolated: false },
    ),
);

asked.length = 0;
await check("Flash Workers share memory, on an isolated page, from the package's URL", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) => t.includes("free true"));
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, workerMutexTrace);
      // Under the package's URL's dist/, not beside it at the CDN's root.
      for (const file of ["codegen.wasm", "worker.js"]) {
        assert.ok(asked.includes(`/${VERSION}/dist/${file}`), `${file}: ${asked.join(" ")}`);
      }

      assert.ok(
        asked.some((path) => path.startsWith(`/${VERSION}/dist/chunks/`)),
        asked.join(" "),
      );
    },
    false,
    { page: "cdn-test/workers.html", mounts },
  ),
);

asked.length = 0;
await check(
  "Flash Workers and JPEG XR's thread start in a sandboxed frame, which has no origin",
  () =>
    withPage(
      "onmessage",
      async (_evaluate, send, fresh, listen) => {
        const { traces, errors } = await play(
          fresh,
          listen,
          send,
          (t) => t.includes(workerLine) && t.some((line) => line.startsWith("frames")),
        );
        assert.deepEqual(errors, []);
        assert.ok(asked.includes(`/${VERSION}/dist/worker.js`), asked.join(" "));
        assert.ok(asked.includes(jpegXrWorker), asked.join(" "));
        assert.equal(traces.filter((line) => line.startsWith("image")).length, 3, `${traces}`);
      },
      false,
      { page: "cdn-test/sandboxed.html", mounts, isolated: false },
    ),
);

await check("microphone worklet loads from the CDN under the documented CSP", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) =>
        t.includes("capture from cdn"),
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, ["capture from cdn"]);
      assert.ok(asked.includes(`/${VERSION}/dist/capture-worklet.js`), asked.join(" "));
    },
    false,
    {
      page: "cdn-test/capture.html",
      mounts,
      isolated: false,
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
      ],
    },
  ),
);

asked.length = 0;
await check("stage3D: true leaves the backend's chunk unfetched for a SWF that never asks", () =>
  withPage(
    ready,
    async (evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) => t.includes(as3Line));
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, [as3Line]);
      assert.ok(!asked.includes(backendChunk), asked.join(" "));
      assert.ok(!asked.includes(jpegXrWorker), asked.join(" "));
      // Nothing of Stage3D in the box: the stage's canvas alone, opaque.
      const look = await evaluate<[number, boolean]>(`(() => {
        const root = document.querySelector("swf2es-player").shadowRoot;
        const canvas = root.querySelector(".box > canvas");
        return [root.querySelectorAll("canvas").length, canvas.getContext("webgl2").getContextAttributes().alpha];
      })()`);
      assert.deepEqual(look.value, [1, false]);
    },
    false,
    { page: "cdn-test/stage3d-unasked.html", mounts, isolated: false },
  ),
);

asked.length = 0;
await check("stage3D: true gives a SWF that asks a context, from the build's own chunk", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) => t.includes(stage3DLine));
      assert.deepEqual(errors, []);
      assert.deepEqual(traces, [stage3DLine]);
      assert.ok(asked.includes(backendChunk), asked.join(" "));
    },
    false,
    { page: "cdn-test/stage3d.html", mounts, isolated: false },
  ),
);

asked.length = 0;
await check("a SWF's large JPEG XR images are decoded on the CDN's worker script", () =>
  withPage(
    ready,
    async (_evaluate, send, fresh, listen) => {
      const { traces, errors } = await play(fresh, listen, send, (t) =>
        t.some((line) => line.startsWith("frames")),
      );
      assert.deepEqual(errors, []);
      assert.equal(traces.filter((line) => line.startsWith("image")).length, 3, `${traces}`);
      assert.ok(asked.includes(jpegXrWorker), asked.join(" "));
      assert.ok(!asked.includes(`/${VERSION}/dist/worker.js`), asked.join(" "));
    },
    false,
    { page: "cdn-test/jpegxr.html", mounts, isolated: false },
  ),
);

for (const [name, file, line, fetched] of [
  [
    "imageDecoding: first-use decodes images with the decoders' own chunk",
    "first-use",
    imageLine,
    [decodersChunk],
  ],
  [
    "a page without the option decodes the same and leaves the chunk unfetched",
    "image",
    imageLine,
    [],
  ],
  ["nor does a page with it fetch it for a SWF of no image", "first-use-none", as3Line, []],
  ["a SWF's own video is decoded by a chunk of its own", "video", "video true false", [videoChunk]],
] as const) {
  asked.length = 0;
  await check(name, () =>
    withPage(
      ready,
      async (_evaluate, send, fresh, listen) => {
        const { traces, errors } = await play(fresh, listen, send, (t) => t.includes(line));
        assert.deepEqual(errors, []);
        assert.deepEqual(traces, [line]);
        const decoders = [decodersChunk, videoChunk].filter((chunk) => asked.includes(chunk));
        assert.deepEqual(decoders, fetched, asked.join(" "));
      },
      false,
      { page: `cdn-test/${file}.html`, mounts, isolated: false },
    ),
  );
}

cdn.close();
await check("the CDN had every file asked of it", async () => {
  assert.deepEqual(missing, []);
});

if (failures > 0) {
  console.log(`${failures} checks failed`);
  process.exitCode = 1;
}
