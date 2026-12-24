// Opens the tests' page in headless Firefox, the build the root's
// playwright-core pins, for what chrome.ts does in Chrome: withPage opens
// it here where its options say so. It is driven by Playwright's API, as
// Firefox has no DevTools protocol: what a test asks of that (heap counts,
// profiles, a script stopped) fails with an error that says so.
//
// Mesa's llvmpipe draws its WebGL, on the CPU, as SwiftShader does Chrome's,
// so that no GPU's driver is in what it draws and none is put to work:
// another renderer stops the run before the player's page opens.
import { existsSync } from "node:fs";
import { CRASHED, type Evaluated, type PageRun, pageUrl, type RunOptions } from "./chrome.ts";
import { serve } from "./serve.ts";

/** Mesa's EGL, by the file glvnd finds it by. */
const MESA_EGL = "/usr/share/glvnd/egl_vendor.d/50_mesa.json";

/**
 * What has Mesa draw, on the CPU. LIBGL_ALWAYS_SOFTWARE is Mesa's alone:
 * without its EGL named, glvnd gave Firefox NVIDIA's, which drew on the GPU.
 * And on the thread that asks: with its threads (Mesa 26.1), a
 * blitFramebuffer copied its source as it was before draws already made
 * into it, and nested blends came out wrong, not the same twice.
 */
const SOFTWARE_GL = {
  LIBGL_ALWAYS_SOFTWARE: "1",
  GALLIUM_DRIVER: "llvmpipe",
  LP_NUM_THREADS: "0",
  __GLX_VENDOR_LIBRARY_NAME: "mesa",
  ...(existsSync(MESA_EGL) ? { __EGL_VENDOR_LIBRARY_FILENAMES: MESA_EGL } : {}),
};

/**
 * The most texels a side one texture may have, SwiftShader's limit, which
 * the cases draw within in Chrome. llvmpipe's is 16384, a gigabyte in one
 * texture, and a case that made several of them had Firefox killed at 8 GB:
 * one larger throws, and fails its case.
 */
const TEXTURE_MOST = 8192;

/** In the page before its own scripts: a texture past TEXTURE_MOST throws. */
const GUARD_TEXTURES = `{
  const texImage2D = WebGL2RenderingContext.prototype.texImage2D;
  WebGL2RenderingContext.prototype.texImage2D = function (...args) {
    // Nine arguments or more give the size; fewer, an image's own.
    const [, , , width, height] = args;
    if (args.length >= 9 && Math.max(width, height) > ${TEXTURE_MOST}) {
      throw new Error("a texture of " + width + "×" + height + ", past ${TEXTURE_MOST} a side");
    }

    texImage2D.apply(this, args);
  };
}`;

/** The WebGL renderer the page draws with, by its unmasked name; "none" without WebGL 2, and why. */
const RENDERER = `(() => {
  const canvas = document.createElement("canvas");
  let why = "";
  canvas.addEventListener("webglcontextcreationerror", (e) => {
    why = e.statusMessage;
  });
  const gl = canvas.getContext("webgl2");
  if (!gl) {
    return "none (" + why + ")";
  }

  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
})()`;

/** Whether this process has printed which browser and renderer its runs have. */
let announced = false;

/** withPage's page (chrome.ts) in Firefox, its `run`'s `send` and `listen` refused. */
export async function withFirefox<T>(
  ready: string,
  run: PageRun<T>,
  gpu: boolean,
  options: RunOptions,
): Promise<T> {
  if (gpu || options.args?.length) {
    throw new Error("Firefox runs on software GL alone, and takes no switches of Chrome's");
  }

  const { firefox } = await import("playwright-core");
  const path = firefox.executablePath();
  if (!existsSync(path)) {
    throw new Error(
      `the tests' Firefox is not installed (no ${path}): run \`pnpm exec playwright-core install firefox\``,
    );
  }

  const { server, url } = await serve(options.mounts, options.csp, options.isolated);
  try {
    const browser = await firefox.launch({
      // The locale as chrome.ts has it.
      env: { ...process.env, ...SOFTWARE_GL, LANGUAGE: "en_US", LANG: "en_US.UTF-8" },
      firefoxUserPrefs: {
        // The page's own compositing on the CPU too.
        "gfx.webrender.software": true,
        // The renderer's own name, not one of the few that Firefox rounds it to.
        "webgl.sanitize-unmasked-renderer": false,
      },
    });
    try {
      const context = await browser.newContext();
      await context.addInitScript(GUARD_TEXTURES);
      let page = await context.newPage();
      const renderer = await page.evaluate<string>(RENDERER);
      if (!/^llvmpipe/.test(renderer)) {
        throw new Error(`Firefox's WebGL is ${renderer}, not Mesa's llvmpipe: nothing is played`);
      }

      if (!announced) {
        announced = true;
        console.error(`Firefox ${browser.version()} (${path}), ${renderer}`);
      }

      let crashed: Promise<never>;
      // A page of its own each time, as one that crashed opens nothing more.
      const fresh = async () => {
        await page.close();
        page = await context.newPage();
        crashed = new Promise((_, fail) => page.on("crash", () => fail(new Error(CRASHED))));
        // Raced below, and unheard where nothing crashes a page that is not being asked.
        crashed.catch(() => {});
        // The collector for a SWF's System.gc (play.ts, collect).
        await page.exposeFunction("gc", () => page.requestGC());
        await page.goto(pageUrl(url, options));
        await page.waitForFunction(`typeof ${ready} === 'function'`, undefined, {
          timeout: 60_000,
        });
      };
      await fresh();

      return await run(
        async <R>(expression: string): Promise<Evaluated<R>> => {
          try {
            return {
              value: await Promise.race([page.evaluate<R>(expression), crashed]),
              exception: null,
            };
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            if (message === CRASHED || !browser.isConnected()) {
              throw e;
            }

            return { exception: message };
          }
        },
        (method) =>
          Promise.reject(new Error(`${method} is Chrome's DevTools protocol, not Firefox's`)),
        fresh,
        (method) => {
          throw new Error(`${method} is Chrome's DevTools protocol, not Firefox's`);
        },
      );
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }
}
