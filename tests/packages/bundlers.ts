// @swf2es/web in the bundlers a page is built with, each on the configuration
// it has by default: a page that imports the element from the packages npm
// installed (run.ts), bundled by Rspack and by Vite, and served by Vite's dev
// server. In the pinned Chrome each plays an AS3 and an AVM1 SWF, Flash
// Workers that share memory, large JPEG XR images decoded on Web Workers,
// draws into bitmaps on the CPU drawer's threads, and a microphone; no
// bundler warns of a module of ours, and no file a page asks for is missing.
//
// No bundler is a dependency of the tests': Rspack is the browser build's, and
// Vite comes with the site's Astro. webpack is in no package here, and is run
// too where SWF2ES_WEBPACK names its directory:
//
//   SWF2ES_WEBPACK=/path/to/node_modules/webpack node tests/packages/run.ts
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { compileScripts } from "../player/scripts.ts";
import { serve } from "../player/serve.ts";
import * as w from "../swf-writer.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = fileURLToPath(new URL("out/", import.meta.url));

/** The page's module, at the path webpack and Rspack look for one. */
const ENTRY = `import { configure } from "@swf2es/web";

const said = [];
const say = (line) => said.push(line);
configure({ logger: { info: say, warn: say, error: say } });

/** Plays a SWF until it says a line that starts with \`last\`, once \`call\`ed if it is to be: what it said. */
globalThis.play = async (swf, last, call) => {
  said.length = 0;
  const element = document.createElement("swf2es-player");
  element.setAttribute("allowscriptaccess", "always");
  document.body.append(element);
  await element.load(swf);
  if (call) {
    element[call]();
  }

  const start = performance.now();
  while (!said.some((line) => line.startsWith(last)) && performance.now() - start < 30000) {
    await new Promise((done) => setTimeout(done, 20));
  }

  const bands = element.player.scripting?.drawer?.companion?.threadBands ?? 0;
  element.destroy();
  element.remove();
  return { said: [...said], bands };
};

/** Gives the players the CPU drawer's threads, which none has unasked. */
globalThis.useThreads = async () => {
  const { RenderView } = await import("@swf2es/player/scene");
  const { webRasterThreads } = await import("@swf2es/player-hosts/workers");
  RenderView.rasterThreads = webRasterThreads({ threads: 2 });
};
`;

const html = (script: string) => `<!doctype html>
<html>
<head><meta charset="utf-8">${script}</head>
<body></body>
</html>
`;

/** A page a bundler made, served: its URL, what the bundler warned of, and the server's end. */
interface Bundled {
  url: string;
  warnings: string[];
  close(): unknown;
}

/** The folder a build wrote, on a server. */
async function served(dist: string, warnings: string[]): Promise<Bundled> {
  const { server, url } = await serve([["/", `${dist}/`]]);
  return { url, warnings, close: () => server.close() };
}

/** What is used here of webpack's interface, which is Rspack's too. */
type Pack = (
  options: { context: string; mode: string; output: { path: string } },
  done: (error: Error | null, stats?: PackStats) => void,
) => { close(done: () => void): void };

interface PackStats {
  toJson(options: object): Record<"errors" | "warnings", { message: string }[]>;
}

async function packed(pack: Pack, project: string, mode: string): Promise<Bundled> {
  // The dist their commands write, run in the project.
  const dist = join(project, "dist");
  const stats = await new Promise<PackStats>((done, fail) => {
    const compiler = pack({ context: project, mode, output: { path: dist } }, (error, result) =>
      compiler.close(() => (error || !result ? fail(error) : done(result))),
    );
  });
  const { errors, warnings } = stats.toJson({ all: false, errors: true, warnings: true });
  assert.deepEqual(errors, []);
  writeFileSync(join(dist, "index.html"), html('<script defer src="main.js"></script>'));
  cpSync(join(project, "public"), dist, { recursive: true });
  return served(
    dist,
    // But its advice on the size of a production build, which any library of this size gets.
    warnings.map(({ message }) => message).filter((m) => !/size limit|performance/.test(m)),
  );
}

/** What is used here of Vite's. */
interface Vite {
  build(options: object): Promise<unknown>;
  createServer(options: object): Promise<{
    listen(): Promise<unknown>;
    close(): Promise<unknown>;
    resolvedUrls: { local: string[] };
  }>;
}

/** Vite's options for the page: none but where it is, and a logger that keeps its warnings. */
function viteOptions(project: string, warnings: string[]): object {
  // But its advice on a chunk's size, as above, and on what took a slow machine's build its time.
  const say = (message: string) =>
    !/chunks are larger|PLUGIN_TIMINGS/.test(message) && warnings.push(message);
  return {
    root: project,
    logLevel: "warn",
    customLogger: {
      hasWarned: false,
      info() {},
      warn: say,
      warnOnce: say,
      error: say,
      clearScreen() {},
      hasErrorLogged: () => false,
    },
  };
}

async function viteBuilt(vite: Vite, project: string): Promise<Bundled> {
  const warnings: string[] = [];
  await vite.build(viteOptions(project, warnings));
  return served(join(project, "dist"), warnings);
}

async function viteServed(vite: Vite, project: string): Promise<Bundled> {
  const warnings: string[] = [];
  const server = await vite.createServer({
    ...viteOptions(project, warnings),
    // The page's own need, for memory shared with a worker: serve() sends the others' as well.
    server: {
      headers: {
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "credentialless",
      },
    },
  });
  await server.listen();
  return { url: server.resolvedUrls.local[0], warnings, close: () => server.close() };
}

/** The SWFs ASC compiles, which other tests play unbundled: where each is, and its SWF version. */
const SCRIPTS: [name: string, dir: string, version: number][] = [
  ["WorkerMutex", "player/scripts", 26],
  ["JpegXrImages", "web/scripts", 32],
  ["CaptureAudio", "web/scripts", 32],
  ["RasterThreads", "desktop", 32],
];

const mutexTrace = readFileSync(
  new URL("../player/references/worker-mutex/trace.txt", import.meta.url),
  "utf8",
)
  .trimEnd()
  .split(/\r|\n/);

interface Played {
  said: string[];
  /** The bands drawn on the CPU drawer's threads. */
  bands: number;
  /** How many Web Workers the page made meanwhile. */
  workers: number;
}

async function check({ url, warnings, close }: Bundled): Promise<void> {
  try {
    assert.deepEqual(warnings, []);
    await withPage(
      "fetch",
      async (evaluate, send, _fresh, listen) => {
        const missing: string[] = [];
        await send("Network.enable");
        listen("Network.responseReceived", (params) => {
          const { response } = params as { response: { url: string; status: number } };
          if (response.status >= 400 && !response.url.endsWith("/favicon.ico")) {
            missing.push(`${response.status} ${response.url}`);
          }
        });
        const answer = async <T>(expression: string): Promise<T> => {
          const { value, exception } = await evaluate<T>(expression);
          assert.equal(exception, null, exception ?? undefined);
          return value as T;
        };
        await send("Page.navigate", { url });
        const start = Date.now();
        while ((await answer("typeof play")) !== "function" && Date.now() - start < 60_000) {
          await new Promise((done) => setTimeout(done, 100));
        }

        await answer(`globalThis.workers = 0;
          globalThis.Worker = class extends Worker {
            constructor(...args) { super(...args); workers++; }
          }; 0`);
        const play = (swf: string, last: string, call = "") =>
          answer<Played>(`(async () => {
            workers = 0;
            return { ...await play("/${swf}.swf", ${JSON.stringify(last)}, "${call}"), workers };
          })()`);

        assert.deepEqual((await play("as3", "hello")).said, ["hello"]);
        assert.deepEqual((await play("avm1", "hello")).said, ["hello"]);

        const mutex = await play("WorkerMutex", mutexTrace.at(-1) as string);
        assert.deepEqual(mutex.said, mutexTrace);

        const images = await play("JpegXrImages", "frames");
        assert.equal(images.said.length, 4, images.said.join("\n"));
        assert.ok(
          images.said.every((line) => /^(?:image|frames) /.test(line)),
          `${images.said}`,
        );
        assert.ok(images.workers > 0);

        const microphone = await play("CaptureAudio", "audio: order", "audioOrder");
        assert.equal(microphone.said.at(-1), "audio: order Microphone.Unmuted,samples");

        await answer("useThreads()");
        const draws = await play("RasterThreads", "raster: drawn");
        assert.equal(draws.said.length, 2, draws.said.join("\n"));
        assert.equal(draws.workers, 2);
        assert.ok(draws.bands > 0);

        assert.deepEqual(missing, []);
      },
      false,
      {
        // Of no use but its server, which answers the browser's first page.
        mounts: [["/", out]],
        args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        timeout: 60_000,
      },
    );
  } finally {
    await close();
  }
}

/**
 * The tests, on a project that has the packages installed; `as3` is a SWF
 * that traces "hello". They are all made before this returns, as run.ts's
 * `after`, which removes the project, waits for none made later.
 */
export function bundlerTests(project: string, as3: Uint8Array): void {
  const write = (file: string, data: string | Uint8Array) =>
    writeFileSync(join(project, file), data);
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(join(project, "public"), { recursive: true });
  write("src/index.js", ENTRY);
  write("index.html", html('<script type="module" src="/src/index.js"></script>'));

  const abcs = compileScripts(
    SCRIPTS.map(([name, dir]) => ({
      name,
      source: readFileSync(new URL(`../${dir}/${name}.as`, import.meta.url), "utf8"),
    })),
    out,
  );
  for (const [name, , version] of SCRIPTS) {
    const swf = bare(abcs.get(name) as Uint8Array, 1, name);
    swf[3] = version;
    write(`public/${name}.swf`, swf);
  }

  write("public/as3.swf", as3);
  // ActionPush of a string, ActionTrace, ActionEnd.
  const hello = [0x96, 7, 0, 0, ...Buffer.from("hello"), 0, 0x26, 0];
  write(
    "public/avm1.swf",
    w.swf({
      version: 8,
      width: 100,
      height: 100,
      frameCount: 1,
      tags: [w.doAction(hello), w.showFrame(), w.end()],
    }),
  );

  /** Each in turn in the folder they all write by default. */
  const bundler = (name: string, bundle: () => Promise<Bundled>) =>
    test(`@swf2es/web plays in ${name} without configuration`, async () => {
      rmSync(join(project, "dist"), { recursive: true, force: true });
      await check(await bundle());
    });

  const { rspack } = createRequire(join(root, "packages/swf2es/package.json"))("@rspack/core");
  const packs: [string, Pack][] = [["Rspack", rspack]];
  if (process.env.SWF2ES_WEBPACK) {
    packs.push(["webpack", createRequire(import.meta.url)(process.env.SWF2ES_WEBPACK)]);
  }

  for (const [name, pack] of packs) {
    for (const mode of ["development", "production"]) {
      bundler(`${name}'s ${mode} build`, () => packed(pack, project, mode));
    }
  }

  const vite = (): Promise<Vite> => {
    const astro = createRequire(join(root, "apps/site/package.json")).resolve("astro/package.json");
    return import(pathToFileURL(createRequire(astro).resolve("vite")).href);
  };
  bundler("Vite's build", async () => viteBuilt(await vite(), project));
  bundler("Vite's dev server", async () => viteServed(await vite(), project));
}
