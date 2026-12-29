// Loads the extension in the tests' Chrome (playwright-core's pin; SWF2ES_CHROME names another
// that takes --load-extension) and plays the test pages.
//   node tests/extension/run.ts [group...]    SHOTS=folder keeps screenshots
// SWF2ES_RUFFLE names a folder with a self-hosted build of Ruffle's to run the group "ruffle" on
// in place of the stand-in (ruffle.ts), to hold that to it.
// Each group has a browser and ports of its own; as many run at once as half the processors.
//
// The other tests' tests/player/chrome.ts drives a page of its own over the DevTools protocol.
// Here Playwright drives Chrome itself, as it takes a profile with an extension in it and reaches
// the extension's worker, its popup and the frame of another process that a player is in.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium, type Frame, type Page } from "playwright-core";
import { startRelay } from "../../apps/relay/src/relay.ts";
import { CARRIED } from "../../packages/web/dist/tags.js";
import { decodePng } from "../player/image.ts";
import { findBubble } from "./bubble.ts";
import { input, main, threads } from "./movies.ts";
import { ADDRESS, type Seen, serve, sites } from "./server.ts";

const GROUPS: readonly string[] = [
  "flash",
  "forms",
  "attributes",
  "input",
  "threads",
  "sites",
  "guard",
  "saves",
  "off",
  "ruffle",
  "sockets",
  "settings",
  "dark",
];
const asked = process.argv.slice(2);
if (asked.length !== 1) {
  const left = asked.length > 0 ? asked : [...GROUPS];
  let bad = false;
  const worker = async () => {
    for (let name = left.shift(); name; name = left.shift()) {
      const child = spawn(process.execPath, [process.argv[1], name], { stdio: "inherit" });
      const code = await new Promise((done) => child.on("exit", done));
      bad ||= code !== 0;
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.floor(availableParallelism() / 2)) }, worker),
  );
  console.log(bad ? "some failed" : "all passed");
  process.exit(bad ? 1 : 0);
}

const [group] = asked;
assert.ok(GROUPS.includes(group), `no group ${group}`);
const PORT = 8310 + 3 * GROUPS.indexOf(group);
const here = `http://page.test:${PORT}`;
/** Where the group "sockets" has its relay, and the server that movies talk to: past every PORT. */
const RELAY = 8391;
const SERVER = 8392;
const extension = fileURLToPath(new URL("../../apps/extension/dist/extension", import.meta.url));
assert.ok(existsSync(extension), "build it first: pnpm --filter @swf2es/extension build");
/** The groups that play another movie.swf. */
const movies: Record<string, (() => Buffer) | undefined> = { input, threads };
const requests: Seen[] = [];
const close = serve(PORT, {
  movie: movies[group]?.(),
  compiledFor: group === "saves" || group === "settings" ? group : undefined,
  seen: (request) => requests.push(request),
});
const context = await chromium.launchPersistentContext("", {
  executablePath: process.env.SWF2ES_CHROME ?? chromium.executablePath(),
  headless: true,
  // As a user's dark Chrome has it: Playwright's own colours are the same in every frame, where
  // Chrome gives a frame those of its element. By default, they are light.
  ...(group === "dark" && { colorScheme: null }),
  args: [
    ...(group === "dark" ? ["--force-dark-mode"] : []),
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    // Every *.test is this machine; of its ports, Chrome is to take the last for local alone.
    // The relay is the tests' own, not one that the developer runs.
    `--host-resolver-rules=MAP *.test 127.0.0.1, MAP ${ADDRESS} 127.0.0.1, MAP 127.0.0.1:8390 127.0.0.1:${RELAY}`,
    `--ip-address-space-overrides=127.0.0.1:${PORT}=public,127.0.0.1:${PORT + 1}=public`,
    // As if over https, whose pages may ask the user for the local network.
    `--unsafely-treat-insecure-origin-as-secure=http://secure.test:${PORT}`,
    // As a Chrome with a window has it; one without lets every page sound.
    "--autoplay-policy=document-user-activation-required",
    // WebGL 2 without a graphics card.
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
  ],
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until<T>(
  what: string,
  check: () => T | Promise<T>,
  ms = 15000,
): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; await sleep(100)) {
    const value = await check();
    if (value) {
      return value;
    }

    if (Date.now() > end) {
      throw new Error(`waited in vain for ${what}`);
    }
  }
}

const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
const id = new URL(worker.url()).host;
const registered = () =>
  worker.evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts())
      .map((s) => s.id)
      .filter((id) => id !== "ruffle-tags")
      .sort()
      .join(),
  );

declare function done<T>(request: IDBRequest<T>): Promise<T>;
declare function database(): Promise<IDBDatabase>;
/** Lets the worker's requests go that the group "sockets" had it hold. */
declare function go(): void;
await worker.evaluate(() => {
  const done = (request: IDBRequest) =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const database = () => {
    const request = indexedDB.open("saves", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("saves");
      request.result.createObjectStore("sizes");
    };
    return done(request);
  };
  Object.assign(globalThis, { done, database });
});

const page = await context.newPage();

/** Where the plug-in's script is not to run. */
const excluded = () =>
  worker.evaluate(
    async () =>
      (await chrome.scripting.getRegisteredContentScripts({ ids: ["flash"] }))[0]?.excludeMatches ??
      [],
  );

/** The popup as it opens over the test page: in a tab of its own, told that the page's is the active one. */
async function openPopup(): Promise<Page> {
  const popup = await context.newPage();
  const url = page.url();
  await popup.addInitScript((url) => {
    const tabs = chrome.tabs.query({});
    chrome.tabs.query = async () =>
      (await tabs).filter((tab) => (tab.url ?? "about:blank") === url);
  }, url);
  await popup.setViewportSize({ width: 320, height: 400 });
  await popup.goto(`chrome-extension://${id}/popup/index.html`);
  await popup.locator("h1").waitFor();
  return popup;
}

/** Turns the switches of every site in the popup itself. */
async function choose(flash: boolean, ruffle: boolean): Promise<void> {
  const popup = await openPopup();
  await popup.locator("input[name=flash]").setChecked(flash);
  await popup.locator("input[name=ruffle]").setChecked(ruffle);
  const wanted = [flash && "flash", ruffle && "ruffle"].filter(Boolean).join();
  await until(`the scripts "${wanted}"`, async () => (await registered()) === wanted);
  await popup.close();
}

/** Turns the page's site on or off, and waits for the plug-in's script to follow. */
async function chooseSite(on: boolean): Promise<void> {
  const popup = await openPopup();
  await popup.locator("input[name=site]").setChecked(on);
  const pattern = `*://${new URL(page.url()).hostname}/*`;
  await until("the plug-in's script", async () => (await excluded()).includes(pattern) !== on);
  await popup.close();
}

/** Has the SWFs on the page's site do without policy files, or not. */
async function choosePolicy(isIgnored: boolean): Promise<void> {
  const popup = await openPopup();
  const box = popup.locator("input[name=policy]");
  assert.equal(await box.isChecked(), !isIgnored);
  await box.setChecked(isIgnored);
  const site = new URL(page.url()).hostname;
  await until("the switch to be stored", () =>
    worker.evaluate(
      async ([site, isIgnored]) =>
        (
          await chrome.storage.local.get<{ ignorePolicy?: string[] }>("ignorePolicy")
        ).ignorePolicy?.includes(site) === isIgnored,
      [site, isIgnored] as const,
    ),
  );
  assert.equal(await popup.locator("#reload").isVisible(), false);
  await popup.close();
}

const playerFrame = () =>
  page.frames().find((frame) => frame.url().endsWith("/player/player.html"));
const state = () =>
  playerFrame()
    ?.evaluate(() => document.documentElement.dataset.state)
    .catch(() => undefined);

async function open(name: string, site = `page.test:${PORT}`): Promise<void> {
  requests.length = 0;
  // Chrome runs no movie in a tab out of sight, as one that closes may leave another in front.
  await page.bringToFront();
  await page.goto(`http://${site}/${name}`);
}

async function shot(name: string): Promise<void> {
  if (process.env.SHOTS) {
    await sleep(500);
    await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  }
}

/** Whether the page shows the colour at (x, y), in a picture of it. */
async function shows(x: number, y: number, colour: number[]): Promise<boolean> {
  const { width, data } = decodePng(await page.screenshot());
  const at = (y * width + x) * 4;
  return colour.every((value, i) => Math.abs(value - data[at + i]) < 15);
}

/** Whether the SWF's orange square is on the page. */
const drawn = () => shows(40, 40, [255, 102, 0]);

async function plays(name: string, site?: string): Promise<void> {
  await open(name, site);
  await playing(name);
}

/** Waits for the page's one SWF to be drawn, and for the SWF it loads. */
async function playing(name: string): Promise<void> {
  if ((await until(`${name} to play`, state)) !== "playing") {
    throw new Error(await playerFrame()?.evaluate(() => document.body.innerText));
  }

  await until("the square", drawn);
  await until("child.swf", () => requests.some((r) => r.path.endsWith("/child.swf")));
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-swf2es]").length), 1);
  await shot(name);
}

async function untouched(name: string, site?: string): Promise<void> {
  await open(name, site);
  await sleep(1500);
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-swf2es]").length), 0);
  assert.equal(playerFrame(), undefined);
  await shot(`${name}-untouched`);
}

const size = () =>
  page.evaluate(() => {
    const box = document.querySelector("[data-swf2es]")?.getBoundingClientRect();
    return `${box?.width}x${box?.height}`;
  });
/** Every save that the extension's worker keeps, as text: "origin|key" or "origin|movie|key" for one in a movie's box. */
const saves = () =>
  worker.evaluate(async () => {
    const store = (await database()).transaction("saves").objectStore("saves");
    const [keys, all] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
    // But for what says where a movie's are.
    return keys.flatMap((key, i): [string, string][] =>
      typeof all[i] === "string" ? [] : [[(key as string[]).join("|"), all[i].toBase64()]],
    );
  });
/** Writes a row of the saves' database as it is: a save, or how much a site is said to have. */
const put = (store: "saves" | "sizes", key: string[] | string, value: number[] | number) =>
  worker.evaluate(
    async ([store, key, value]) => {
      const to = (await database()).transaction(store, "readwrite").objectStore(store);
      await done(to.put(typeof value === "number" ? value : new Uint8Array(value), key));
    },
    [store, key, value] as const,
  );
/** Clears every save. What a page before this still sends is refused, as after the user's Delete. */
const forget = () =>
  worker.evaluate(
    async (origins) => {
      const at = origins.map((origin) => `deletions:${origin}`);
      const before = await chrome.storage.session.get<Record<string, number>>(at);
      await chrome.storage.session.set(
        Object.fromEntries(at.map((key) => [key, (before[key] ?? 0) + 1])),
      );
      const all = (await database()).transaction(["saves", "sizes"], "readwrite");
      await Promise.all([
        done(all.objectStore("saves").clear()),
        done(all.objectStore("sizes").clear()),
      ]);
    },
    Object.values(sites(PORT)),
  );
/** Presses in the middle of a page's SWF, once it plays. */
async function press(name: string): Promise<void> {
  await open(name);
  assert.equal(await until(`${name} to play`, state), "playing");
  await page.locator("[data-swf2es]").click();
}

/** What a press in opener.swf comes to: a page opened, and a SWF loaded. */
async function pressed(name: string): Promise<{ opened: boolean; loaded: boolean }> {
  const before = context.pages().length;
  await press(name);
  await sleep(1500);
  const opened = context.pages().slice(before);
  for (const other of opened) {
    await other.close();
  }

  return { opened: opened.length > 0, loaded: childRequest() !== undefined };
}

const childRequest = () => requests.find((r) => r.path.endsWith("/child.swf"));
const askedOf = (host: string, path: string) =>
  requests.filter((r) => r.host === host && r.path === path);

let failed = 0;
async function test(name: string, run: () => unknown): Promise<void> {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n      ${error instanceof Error ? error.stack : error}`);
  }
}

if (group === "flash") {
  await test("starts with Flash tags on and Ruffle off", () =>
    until("the plug-in script", async () => (await registered()) === "flash"));
  await test("an <embed>, its id and size kept", async () => {
    await plays("embed");
    assert.equal(await size(), "400x300");
    assert.equal(
      await page.evaluate(() => document.getElementById("movie")?.hasAttribute("data-swf2es")),
      true,
    );
    assert.equal(childRequest()?.path, "/child.swf", "resolved against the page");
    assert.equal(childRequest()?.cookie, "session=secret");
  });
  await test("a save is there on the next visit", async () => {
    const before = await until("a save", async () => (await saves())[0]);
    assert.ok(before[0].startsWith(`${here}|`), before[0]);
    await plays("embed");
    await until("another count", async () => (await saves())[0][1] !== before[1]);
  });
  await test("what a SWF did not flush is kept too, whichever way it is left", async () => {
    await forget();
    const count = async () => (await until("its count", childRequest)).query;
    await open("unflushed");
    assert.equal(await count(), "?1");
    await open("none");
    await open("unflushed");
    assert.equal(await count(), "?2", "to another page");
    await open("none", `closed.test:${PORT + 1}`);
    await open("unflushed");
    assert.equal(await count(), "?3", "to another site");
    requests.length = 0;
    await page.reload();
    assert.equal(await count(), "?4", "loaded again");
    // A page's script gives no notice.
    const [[, before]] = await saves();
    await until("it to be kept as it plays", async () => (await saves())[0][1] !== before);
    await page.evaluate(() => document.querySelector("[data-swf2es]")?.remove());
    await open("unflushed");
    assert.equal(await count(), "?5", "taken away");
    await forget();
  });
  await test("Smooth Animation, off at first, takes effect in a player that runs", async () => {
    await plays("embed");
    /** What @swf2es/web goes by in the player's own page. */
    const isSmooth = () =>
      playerFrame()?.evaluate(async () => {
        const { configuration } = await import(new URL("../swf2es/swf2es.js", location.href).href);
        return configuration().interpolate === true;
      });
    const popup = await openPopup();
    const box = popup.locator("input[name=smooth]");
    assert.equal(await box.isChecked(), false);
    assert.equal(await isSmooth(), false);
    await box.setChecked(true);
    await until("it to be on", isSmooth);
    assert.equal(await popup.locator("#reload").isVisible(), false);
    // And in one that starts.
    await plays("embed");
    await until("it to be on again", isSmooth);
    await box.setChecked(false);
    await until("it to be off", async () => (await isSmooth()) === false);
    await popup.close();
  });
} else if (group === "forms") {
  await test("an <object> around an <embed>, base='.'", async () => {
    await plays("object");
    assert.equal(childRequest()?.path, "/media/child.swf");
  });
  await test("a strict Content-Security-Policy", () => plays("strict"));
  await test("the strictest Content-Security-Policy", () => plays("strictest"));
  await test("a tag added later, then resized by its script", async () => {
    await plays("late");
    await until("the new width", async () => (await size()) === "320x300");
  });
  await test("a page that looks for Flash first", () => plays("detect"));
  await test("a page without Flash loads no player", () => untouched("none"));
  await test("what a player was loading ends with it, where the page takes it away", async () => {
    await open("read-endless");
    const load = await until("the load", () => requests.find((r) => r.path === "/slow/endless"));
    await sleep(500);
    assert.equal(load.isCutOff, false);
    await page.evaluate(() => document.querySelector("[data-swf2es]")?.remove());
    await until("its end", () => load.isCutOff, 5000);
  });
  await test("Ruffle's own players are left alone", () => untouched("ruffle-api"));
} else if (group === "attributes") {
  await test("each attribute the player takes reaches it, but for two", async () => {
    await plays("attributes");
    const told = await playerFrame()?.evaluate((names) => {
      const player = document.querySelector("swf2es-player");
      return Object.fromEntries(names.map((name) => [name, player?.getAttribute(name)]));
    }, CARRIED);
    // One that the player comes to take beside these is to be tried here too.
    assert.deepEqual(told, {
      flashvars: "a=1&b=2",
      wmode: "opaque",
      scale: "noborder",
      salign: "tl",
      base: `http://page.test:${PORT}/media/`,
      allowscriptaccess: "never",
      allownetworking: "all",
      allowcapture: "false",
      allowfullscreen: "true",
      allowfullscreeninteractive: "true",
      quality: "low",
      bgcolor: "#123456",
      menu: "false",
    });
  });
  await test("wmode=transparent shows the page, a dark one too", async () => {
    await plays("transparent");
    await until("the page through the SWF", () => shows(350, 100, [0, 128, 0]));
  });
  await test("allowNetworking: a page opened and a SWF loaded, with all", async () =>
    assert.deepEqual(await pressed("networking-all"), { opened: true, loaded: true }));
  await test("the page opened gets the cookies that another site's link brings, no more", async () => {
    const strict = { name: "strict", value: "1", sameSite: "Strict", url: here } as const;
    await context.addCookies([strict]);
    for (const [name, method] of [
      ["networking-all", "GET"],
      ["opens-post", "POST"],
    ]) {
      await pressed(name);
      const opened = requests.find((r) => r.path === "/opened");
      assert.equal(opened?.method, method);
      assert.equal(opened?.cookie, "session=secret", name);
      const sent = method === "POST" ? ["a=b+c", "append=d", "submit=e"] : [""];
      assert.deepEqual((opened?.body ?? "").split("&").sort(), sent);
    }

    await context.clearCookies({ name: "strict" });
  });
  await test("About, in the player's menu, opens swf2es's site", async () => {
    const site = "https://swf2es.dev/";
    await context.route(site, (route) => route.fulfill({ body: "swf2es's site" }));
    await open("networking-none");
    assert.equal(await until("the SWF to play", state), "playing");
    await page.locator("[data-swf2es]").click({ button: "right" });
    const tab = context.waitForEvent("page");
    await playerFrame()?.getByRole("menuitem", { name: "About swf2es" }).click();
    await (await tab).waitForURL(site);
    await (await tab).close();
    await context.unroute(site);
  });
  await test("a SWF loaded alone, with internal", async () =>
    assert.deepEqual(await pressed("networking-internal"), { opened: false, loaded: true }));
  await test("neither, with none", async () =>
    assert.deepEqual(await pressed("networking-none"), { opened: false, loaded: false }));
} else if (group === "input") {
  const key = async (name: string) => {
    requests.length = 0;
    await page.keyboard.press(name);
    return (await until(`${name}'s request`, childRequest)).query;
  };
  const focused = () => page.evaluate(() => document.activeElement?.id);
  /** Waits for the frame to have it: another process, it is told a little later. */
  const hasFocus = () =>
    until("the focus", () => playerFrame()?.evaluate(() => document.hasFocus()));
  const plays = async (name: string, site?: string) => {
    await open(name, site);
    assert.equal(await until(`${name} to play`, state), "playing");
  };
  const press = () => page.locator("[data-swf2es]").click();

  await test("its keys, once it is pressed", async () => {
    await plays("keys");
    await press();
    assert.equal(await key("a"), "?key=65");
    assert.equal(await key("ArrowLeft"), "?key=37");
  });
  await test("its keys, by Tab from the page", async () => {
    await plays("keys");
    await page.locator("#before").focus();
    await page.keyboard.press("Tab");
    await hasFocus();
    assert.equal(await key("b"), "?key=66");
  });
  await test("its keys, as a script of the page gives it the focus", async () => {
    await plays("keys");
    await page.evaluate(() => document.getElementById("movie")?.focus());
    assert.equal(await focused(), "movie");
    await hasFocus();
    assert.equal(await key("c"), "?key=67");
    await page.locator("#before").focus();
    assert.equal(await focused(), "before");
  });
  await test("fills the screen at a press", async () => {
    await plays("full");
    await press();
    await until("the full screen", () => page.evaluate(() => !!document.fullscreenElement));
    await until("the frame's", () => playerFrame()?.evaluate(() => !!document.fullscreenElement));
    await playerFrame()?.evaluate(() => document.exitFullscreen());
    await until("the page again", () => page.evaluate(() => !document.fullscreenElement));
  });
  await test("a frame has no screen to fill but where its tag gives it", async () => {
    const has = async (name: string) => {
      await plays(name);
      return playerFrame()?.evaluate(() => document.fullscreenEnabled);
    };
    assert.equal(await has("full"), true);
    assert.equal(await has("full-interactive"), true);
    assert.equal(await has("copy"), false);
  });
  await test("copies a text at a press, on a secure page and another", async () => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const reader = await context.newPage();
    await reader.goto(`http://secure.test:${PORT}/none`);
    for (const site of ["secure.test", "page.test"]) {
      await plays("copy", `${site}:${PORT}`);
      await page.bringToFront();
      await until("the focus", async () => {
        await press();
        return playerFrame()?.evaluate(() => document.hasFocus());
      });
      await press();
      await reader.bringToFront();
      const text = await until(`${site}'s text`, () =>
        reader.evaluate(() => navigator.clipboard.readText()),
      );
      assert.equal(text, "copied by the SWF");
      await reader.evaluate(() => navigator.clipboard.writeText(""));
    }

    await reader.close();
  });
  await test("sounds after a press, and not before", async () => {
    // What evaluate() runs is a press to Chrome, so until ours the frame tells how it is itself.
    await page.addInitScript(() => {
      window.AudioContext = class extends AudioContext {
        constructor(options?: AudioContextOptions) {
          super(options);
          const tell = () => console.log(`sound: ${this.state}`);
          setTimeout(tell, 1000);
          this.addEventListener("statechange", tell);
        }
      };
    });
    const told: string[] = [];
    page.on("console", (message) => told.push(message.text()));
    const sound = () => told.filter((text) => text.startsWith("sound: "));
    await open("sound", `quiet.test:${PORT}`);
    await until("the sound", () => sound().length > 0);
    assert.deepEqual(sound(), ["sound: suspended"]);
    await press();
    await until("the sound to start", () => sound().includes("sound: running"));
  });
} else if (group === "threads") {
  await test("a SWF has Stage3D, and background workers, in a frame that has no origin", async () => {
    const told: string[] = [];
    page.on("console", (message) => told.push(message.text()));
    await open("embed");
    await until("Stage3D's green", () => shows(40, 40, [0, 255, 0]));
    await until("the worker's answer", () => told.includes("a worker's answer"));
    assert.deepEqual(
      told.filter((line) => line.startsWith("swf2es:")),
      [],
    );
  });
} else if (group === "sites") {
  /** Whether the movie on `name` comes to ask for what its variables named. */
  const reads = async (name: string, expected: boolean) => {
    await open(name);
    assert.equal(await until(`${name} to play`, state), "playing");
    const got = () => requests.some((r) => r.path === "/got.swf");
    if (expected) {
      await until("what the variables named", got);
    } else {
      await sleep(1500);
      assert.equal(got(), false, "it read what it may not");
    }
  };

  await test("a movie of another site, which allows no one by CORS, without this site's cookies", async () => {
    await plays("other-site");
    assert.equal(childRequest()?.host, "page.test");
    assert.equal(childRequest()?.cookie, "");
  });
  await test("a movie at a local address is not loaded", async () => {
    await open("other-site-local");
    assert.equal(await until("an answer", state), "failed");
    const told = await playerFrame()?.evaluate(() => {
      const message = document.querySelector("p");
      return [
        message?.innerText.split("\n")[0],
        message && getComputedStyle(message).backgroundColor,
      ];
    });
    assert.deepEqual(told, ["swf2es could not play this SWF", "rgb(246, 247, 250)"]);
    assert.deepEqual(askedOf("local.test", "/media/movie.swf"), []);
  });
  await test("reads its own site, with cookies", async () => {
    await reads("read-own", true);
    assert.equal(askedOf("page.test", "/vars.txt")[0].cookie, "session=secret");
  });
  await test("reads a site whose policy file grants it", () => reads("read-granted", true));
  await test("and one by its address, which has no name", () => reads("read-address", true));
  await test("does not read a site without a policy file", () => reads("read-closed", false));
  await test("does not read a site another redirects to", async () => {
    await reads("read-redirected", false);
    assert.ok(askedOf("granting.test", "/to-closed").length > 0);
  });
  await test("does not follow a redirect to a local address", async () => {
    await reads("read-redirected-local", false);
    assert.ok(askedOf("granting.test", "/to-local").length > 0);
    assert.deepEqual(
      requests.filter((r) => r.host === "local.test"),
      [],
    );
  });
  await test("does not reach a name that is a local address, whatever its policy", async () => {
    await reads("read-local", false);
    assert.deepEqual(
      requests.filter((r) => r.host === "local.test"),
      [],
    );
  });
  await test("a movie of another site does not read this one", async () => {
    await reads("read-page", false);
    assert.deepEqual(askedOf("page.test", "/vars.txt"), []);
  });
  await test("nor what only this one was granted", () => reads("read-granted-foreign", false));
  await test("but its own site it does", () => reads("read-its-own", true));
  await test("a SWF of this site that a movie loads reads this site", async () => {
    await open("read-own-child");
    await until("its variables", () => askedOf("page.test", "/vars.txt").length > 0);
  });
  await test("one of another site does not, though this site's movie loads it", async () => {
    await open("read-other-child");
    await until("the child", () => askedOf("closed.test", "/media/reader.swf").length > 0);
    await sleep(1500);
    assert.deepEqual(askedOf("page.test", "/vars.txt"), []);
  });
  await test("nor does one of its own that it serves to be downloaded", async () => {
    await reads("read-own-download", false);
    assert.deepEqual(askedOf("page.test", "/vars.txt"), []);
    await open("read-own-download-child");
    await until("the child", () => askedOf("page.test", "/download/reader.swf").length > 0);
    await sleep(1500);
    assert.deepEqual(askedOf("page.test", "/vars.txt"), []);
  });
  await test("nor one that it serves as something else, whoever asked for it", async () => {
    await reads("read-own-json", false);
    assert.deepEqual(askedOf("page.test", "/vars.txt"), []);
    await open("read-own-json-child");
    await until("the child", () => askedOf("page.test", "/json/reader.swf").length > 0);
    await sleep(1500);
    assert.deepEqual(askedOf("page.test", "/vars.txt"), []);
    await reads("read-its-own-json", false);
    assert.deepEqual(askedOf("closed.test", "/vars.txt"), []);
  });
  await test("a request that its own site sends elsewhere is not sent again", async () => {
    await reads("read-own-redirected", false);
    assert.equal(askedOf("page.test", "/to-closed").length, 1);
  });
  await test("a POST refused after a redirect is not sent again", async () => {
    await open("post-redirected");
    await until("the POST", () => askedOf("closed.test", "/vars.txt").length > 0);
    await sleep(1500);
    assert.equal(askedOf("granting.test", "/again-closed").length, 1);
    assert.equal(askedOf("closed.test", "/vars.txt").length, 1);
  });
  await test("saves are the site's the movie came from, whatever led to it", async () => {
    await forget();
    await plays("movie-redirected");
    const [key] = await until("a save", async () => (await saves())[0]);
    assert.match(key, /^http:\/\/closed\.test:\d+\|/);
  });
  /** Has the movie save on a visit of its own, to the end: its last request is not the next page's. */
  const keepAlone = async () => {
    await open("keeps-alone");
    await until("its last request", childRequest);
    await until("a save", async () => (await saves()).length > 0);
  };
  /** What another site's SWF beside the page's movie told, and what the movie could do after it. */
  const beside = async (name: string, site?: string) => {
    await open(name, site);
    const after = await until("what the movie read at last", childRequest);
    return {
      loaded: requests.some((r) => r.path === "/media/teller.swf"),
      told: requests.find((r) => r.path === "/told.swf")?.query,
      cookies: requests.filter((r) => r.path === "/vars.txt").map((r) => r.cookie !== ""),
      after: after.query,
    };
  };
  await test("another site's SWF is not let in with a movie that has read its saves or its site's data", async () => {
    const warnings: string[] = [];
    page.on("console", (message) => warnings.push(message.text()));
    for (const first of ["save", "data"]) {
      await forget();
      if (first === "save") {
        // One that is there from another visit.
        await keepAlone();
      }

      assert.deepEqual(await beside(`keeps-${first}`), {
        loaded: true,
        told: undefined,
        cookies: first === "save" ? [true] : [true, true],
        after: "?data=true&saved=true",
      });
      await until("the page's console to tell", () =>
        warnings.some((text) => /teller\.swf.* was not loaded: .*crossdomain\.xml/.test(text)),
      );
      warnings.length = 0;
    }
  });
  await test("one that came first leaves the movie without cookies, and its saves apart", async () => {
    await forget();
    assert.deepEqual(await beside("keeps-child"), {
      loaded: true,
      told: "",
      // Whichever of the two asks, their sites must both be let read what it asks for.
      cookies: [],
      after: "?data=false&saved=true",
    });
    const [[key], ...others] = await until("its save", async () => {
      const kept = await saves();
      return kept.length > 0 ? kept : null;
    });
    assert.deepEqual(key.split("|").slice(0, 2), [here, "/media/keeper.swf"]);
    assert.equal(others.length, 0);
  });
  await test("one that the movie's site lets read it is as one of its own", async () => {
    await forget();
    for (const [first, told] of [
      ["save", "?undefined"],
      ["data", "?1"],
      ["child", ""],
    ]) {
      assert.deepEqual(await beside(`keeps-${first}-granted`, `granting.test:${PORT}`), {
        loaded: true,
        told,
        cookies: first === "data" ? [true, true] : [true],
        after: "?data=true&saved=true",
      });
    }
  });
  await test("without policy files, by the switch, on the site in the address bar alone", async () => {
    await open("none");
    await choosePolicy(true);
    await reads("read-closed", true);
    assert.equal(askedOf("closed.test", "/vars.txt")[0].cookie, "");
    await reads("read-redirected", true);
    // In a frame of another site there too, but not on that site itself.
    await open("framed-reading");
    await until("what its variables named", () => askedOf("closed.test", "/got.swf").length > 0);
    await open("read-granted", `closed.test:${PORT + 1}`);
    assert.equal(await until("it to play", state), "playing");
    await sleep(1500);
    assert.ok(!requests.some((r) => r.path === "/got.swf"));
  });
  await test("nor does the switch open local addresses, or this site to what it lets in", async () => {
    for (const name of ["read-local", "read-redirected-local"]) {
      await reads(name, false);
      assert.deepEqual(
        requests.filter((r) => r.host === "local.test"),
        [],
      );
    }

    // Whether another site's SWF is as one of this site's own is for this site's policy file to say.
    await forget();
    await keepAlone();
    assert.deepEqual(await beside("keeps-save"), {
      loaded: true,
      told: undefined,
      cookies: [true],
      after: "?data=true&saved=true",
    });
    await choosePolicy(false);
    await reads("read-closed", false);
  });
  await test("a page cannot reach the player's frame", async () => {
    await plays("hostile");
    assert.deepEqual(
      await page.evaluate(() => (window as unknown as { caught: string[] }).caught),
      [],
    );
  });
} else if (group === "guard") {
  const local = `http://local.test:${PORT + 2}`;
  await test("a page's CORS does not reach a local address either", async () => {
    // The page may, as the user let it; the SWFs on it are not asked about.
    await context.grantPermissions(["local-network-access"]);
    for (const site of [`secure.test:${PORT}`, `page.test:${PORT}`]) {
      await open("other-site-cors", site);
      assert.equal(await until("an answer", state), "failed", site);
      assert.deepEqual(
        requests.filter((r) => r.host === "local.test"),
        [],
      );
    }
  });
  await test("a site's SWFs save no more than its share, and are told so", async () => {
    await open("hoarder");
    const { query } = await until("what it was told", childRequest);
    assert.equal(query, "?saved=true,false");
    const [key] = await until("the first save", async () => (await saves())[0]);
    assert.match(key, /little$/);
    assert.equal((await saves()).length, 1);
    await forget();
  });

  await test("nobody's SWF has no saves", async () => {
    await plays("blob");
    const [key] = await until("the page's save", async () => (await saves())[0]);
    // By the page, so that the next visit finds it: the bytes' own address is another each time.
    assert.ok(key.startsWith(`${here}|page.test:${PORT}/blob/`), key);
    await forget();
    for (const name of ["blob-sandboxed", "download"]) {
      await open(name);
      assert.equal(await until(`${name} to play`, state), "playing");
      await until("the SWF it loads", childRequest);
      await sleep(500);
      assert.deepEqual(await saves(), [], name);
    }
  });

  await test("a player's frame reaches no address by itself", async () => {
    await plays("embed");
    const frame = playerFrame();
    requests.length = 0;
    const run = <T>(what: (urls: string[]) => T) =>
      frame?.evaluate(what, [here, `http://closed.test:${PORT + 1}`, local]);
    // What evaluate() runs is a user's press to Chrome, so a window may open too.
    const errors = await run(async (urls) => {
      const failed: string[] = [];
      const tried = (what: string, run: () => unknown) =>
        Promise.resolve()
          .then(run)
          .then(
            () => {},
            () => failed.push(what),
          );
      const inWorker = (url: string) =>
        new Promise((done, fail) => {
          const code = `fetch("${url}", { mode: "no-cors" }).then(() => postMessage(true), () => postMessage(false))`;
          const worker = new Worker(URL.createObjectURL(new Blob([code])));
          worker.onmessage = ({ data }) => (data ? done(data) : fail());
          worker.onerror = fail;
        });
      for (const url of urls) {
        await tried("fetch", () => fetch(url, { mode: "no-cors" }));
        await tried("worker", () => inWorker(url));
        new WebSocket(url.replace("http", "ws"));
        new EventSource(url);
        navigator.sendBeacon(url);
        new Image().src = url;
        const html = `<link rel="stylesheet" href="${url}"><link rel="icon" href="${url}">
          <link rel="prefetch" href="${url}"><style>@import url("${url}");</style>
          <video src="${url}"></video><iframe src="${url}"></iframe><object data="${url}"></object>
          <a href="#here" ping="${url}"></a>`;
        document.body.insertAdjacentHTML("beforeend", html);
        document.querySelector<HTMLElement>("body > a:last-of-type")?.click();
        const own = document.createElement("form");
        own.action = url;
        document.body.append(own);
        own.requestSubmit();
        await tried("parent", () => {
          parent.location.href = url;
        });
      }

      return failed;
    });
    assert.deepEqual(new Set(errors), new Set(["fetch", "worker", "parent"]));
    assert.equal(errors?.length, 9);
    // WebRTC knows no Content-Security-Policy, and no frame in this one's reach has it to lend.
    const lent = await run(() => {
      const frame = document.createElement("iframe");
      document.body.append(frame);
      const names = Object.getOwnPropertyNames(window).filter((n) =>
        /RTCPeer.*Connection$/.test(n),
      );
      try {
        return [...names, typeof (frame.contentWindow as typeof window).RTCPeerConnection];
      } catch {
        return names;
      }
    });
    assert.deepEqual(lent, []);
    // Held by the frame itself too, so that no page it may come to is without it.
    const around = page.frames().find((frame) => frame.url().endsWith("/player/frame.html"));
    assert.equal(
      await around?.evaluate(() => document.querySelector("iframe")?.sandbox.value),
      "allow-scripts allow-pointer-lock",
    );
    await run(([url]) => {
      location.href = url;
    });
    await sleep(1500);
    assert.deepEqual(
      requests.map((r) => `${r.host}${r.path}`),
      [],
    );
    assert.match(frame?.url() ?? "", /^chrome-error:/);
    await forget();
  });
  const there = `http://closed.test:${PORT + 1}`;
  /** Runs code in our content script's world, as a page could that has taken over its process. */
  const inOurWorld = async () => {
    const session = await context.newCDPSession(page);
    const worlds: { id: number; origin: string }[] = [];
    session.on("Runtime.executionContextCreated", ({ context }) => worlds.push(context));
    await session.send("Runtime.enable");
    const ours = await until("our script's world", () =>
      worlds.find(({ origin }) => origin.startsWith("chrome-extension://")),
    );
    const run = async (code: string) => {
      const { result } = await session.send("Runtime.evaluate", {
        expression: `(async () => JSON.stringify((await (${code}).catch(String)) ?? null))()`,
        contextId: ours.id,
        awaitPromise: true,
        returnByValue: true,
      });
      return JSON.parse(result.value);
    };
    return { run, leave: () => session.detach() };
  };
  await test("a page's process, taken over, gets no saves, files or sockets by any question", async () => {
    await put("saves", [here, "a"], [1, 2, 3]);
    await put("saves", [there, "a"], [1, 2, 3]);
    const before = await saves();
    await open("none");
    const { run, leave } = await inOurWorld();
    for (const area of ["local", "session"]) {
      assert.match(await run(`chrome.storage.${area}.get(null)`), /not allowed/);
      assert.match(await run(`chrome.storage.${area}.set({ off: [] })`), /not allowed/);
    }

    const askFor = (question: object) =>
      run(`chrome.runtime.sendMessage(${JSON.stringify(question)})`);
    assert.deepEqual(await askFor({ kind: "wanted" }), { value: { flash: true, ruffle: false } });
    for (const origin of [here, there]) {
      const movie = { origin, path: "/media/movie.swf" };
      for (const question of [
        { kind: "saves", movie },
        { kind: "save", movie, isBox: false, key: "a", bytes: null },
        { kind: "save", movie, isBox: false, key: "b", bytes: "AQID" },
        { kind: "box", movie, keys: ["a"] },
        { kind: "keeps-site", movie },
        { kind: "grants", origin, to: here },
      ]) {
        assert.equal(await askFor(question), null, question.kind);
      }
    }

    const connect = (name: string, request: object) =>
      run(`new Promise((done) => {
        const port = chrome.runtime.connect({ name: "${name}" });
        port.onMessage.addListener((answer) => done(answer.kind));
        port.onDisconnect.addListener(() => done("refused"));
        port.postMessage(${JSON.stringify(request)});
      })`);
    for (const purpose of ["movie", "content", "data"]) {
      const request = {
        askers: purpose === "movie" ? [] : [there],
        purpose,
        url: `${there}/media/movie.swf`,
        method: "GET",
        headers: [],
        body: null,
        policyFiles: [],
      };
      assert.equal(await connect("cross-site", request), "refused", purpose);
    }

    // An "error" would be the worker's answer to one it hears, as no relay runs here.
    const socket = { page: here, visit: 1, askers: [here], host: "server.test", port: 8000 };
    assert.equal(await connect("socket", socket), "refused");

    await leave();
    assert.deepEqual(await saves(), before);
    assert.deepEqual(askedOf("closed.test", "/media/movie.swf"), []);
    await forget();
  });

  /**
   * Puts a player's frame in a page and speaks to it in the content script's place, as the page
   * could that has taken over its process: it says that it is closed.test's, and answers whatever
   * it is to fetch with a SWF of `from`'s.
   */
  const pretend = async (frame: Frame, src: string, from: string) =>
    frame.evaluate(
      async ([address, src, from, there, movie]) => {
        const player = document.createElement("iframe");
        player.src = address;
        document.body.append(player);
        await new Promise((done) => player.addEventListener("load", done, { once: true }));
        const { port1, port2 } = new MessageChannel();
        const heard: string[] = [];
        port1.onmessage = ({ data }) => {
          heard.push(data.kind);
          if (data.kind === "fetch") {
            const headers = [["content-type", "application/x-shockwave-flash"]];
            const bytes = Uint8Array.from(atob(movie), (byte) => byte.charCodeAt(0));
            port1.postMessage({ id: data.id, answer: { url: from, status: 200, headers, bytes } });
          }
        };
        Object.assign(window, { heard });
        const start = { attributes: { src, base: `${there}/media/` }, page: `${there}/` };
        player.contentWindow?.postMessage(start, "*", [port2]);
      },
      [
        await worker.evaluate(() => chrome.runtime.getURL("player/frame.html")),
        src,
        from,
        there,
        main.toString("base64"),
      ] as const,
    );
  const heardBy = (frame: Frame) =>
    frame.evaluate(() => (window as unknown as { heard: string[] }).heard);
  /** Whose saves there are, once a movie is so far that it has saved. */
  const savers = async () => {
    await until("the SWF it loads", childRequest);
    await sleep(500);
    const all = await saves();
    await forget();
    return all.map(([key]) => key.split("|")[0]);
  };
  await test("nor does the frame of a movie tell it any, which has them there all the same", async () => {
    await plays("other-site");
    const [first] = await until("the movie's save", async () => (await saves())[0]);
    assert.ok(first.startsWith(`${there}|`), first);
    const [[, one]] = await saves();
    await open("none");
    await pretend(page.mainFrame(), `${there}/media/movie.swf`, "");
    await until("another count", async () => (await saves())[0][1] !== one);
    // It is given nothing, and asked for nothing.
    assert.deepEqual(await heardBy(page.mainFrame()), []);
    await forget();
  });
  await test("what it answers is its own site's or nobody's, whatever it says", async () => {
    await open("none");
    await pretend(page.mainFrame(), `${here}/media/movie.swf`, `${there}/media/movie.swf`);
    assert.deepEqual(await savers(), []);
    await open("none");
    await pretend(page.mainFrame(), `${here}/media/movie.swf`, `${here}/media/movie.swf`);
    assert.deepEqual(await savers(), [here]);
  });
  await test("whose page a movie is in is what Chrome says, and else nobody's", async () => {
    const blob = "blob:made-by-the-page";
    const pages: Record<string, [page: string, frame: string, saver: string[]]> = {
      "a page": ["none", "", [here]],
      "one that names itself to no one": ["no-referrer", "", [here]],
      "another site's in it": ["none", `src="${there}/none"`, [there]],
      "about:blank": ["none", `src="about:blank"`, [here]],
      srcdoc: ["none", `srcdoc="<body>"`, [here]],
      "a sandboxed srcdoc": ["none", `srcdoc="<body>" sandbox="allow-scripts"`, []],
      "a sandboxed site's": ["none", `src="${there}/none" sandbox="allow-scripts"`, []],
      "data:": ["none", `src="data:text/html,<body>"`, []],
    };
    for (const [what, [name, frame, saver]] of Object.entries(pages)) {
      await open(name);
      await page.evaluate((frame) => {
        document.body.insertAdjacentHTML("beforeend", frame && `<iframe ${frame}></iframe>`);
      }, frame);
      const its = frame ? page.frames()[1] : page.mainFrame();
      await its.waitForLoadState();
      await pretend(its, blob, blob);
      assert.deepEqual(await savers(), saver, what);
    }
  });
  await test("and it must say so twice: of the window above, and of the message", async () => {
    await open("none");
    const address = await worker.evaluate(() => chrome.runtime.getURL("player/frame.html"));
    await page.evaluate((address) => {
      const frame = document.createElement("iframe");
      frame.src = address;
      document.body.append(frame);
    }, address);
    const frame = await until("the frame", () =>
      page.frames().find((frame) => frame.url().endsWith("/player/frame.html")),
    );
    await frame.waitForLoadState();
    /** Whether the frame plays by a message that is from its parent or itself, and of an origin. */
    const takes = (fromParent: boolean, origin: string) =>
      frame.evaluate(
        ([fromParent, origin]) => {
          const source = fromParent ? parent : window;
          const ports = [new MessageChannel().port1];
          const data = { attributes: { src: "blob:x" }, page: "http://closed.test/" };
          dispatchEvent(new MessageEvent("message", { source, origin, ports, data }));
          return document.querySelector("iframe") !== null;
        },
        [fromParent, origin] as const,
      );
    assert.equal(await takes(true, there), false);
    assert.equal(await takes(true, "null"), false);
    assert.equal(await takes(false, here), false);
    assert.equal(await takes(true, here), true);
  });

  // From here on a player's frame is as if its SWF had taken it over: the test speaks in the
  // player's place, on the port it is given.
  await page.addInitScript(() => {
    if (!location.pathname.endsWith("/player/player.html")) {
      return;
    }

    addEventListener(
      "message",
      (event) => {
        const [port] = event.ports;
        const waiting = new Map<number, (answer: unknown) => void>();
        event.stopImmediatePropagation();
        port.onmessage = ({ data }) => {
          if (data.kind === "start") {
            document.documentElement.dataset.state = "playing";
          } else if (data.kind === "part") {
            for (const kind of (window as unknown as Taken).parting) {
              port.postMessage({ kind });
            }
          } else {
            waiting.get(data.id)?.({
              error: data.error,
              status: data.result?.status,
              read: data.result?.bytes?.length > 0,
              saves: data.given?.saves.map(([key]: [string]) => key),
              code: data.module?.module,
            });
          }
        };
        const question = (message: object) =>
          new Promise((done) => {
            const id = waiting.size;
            waiting.set(id, done);
            port.postMessage({ id, ...message });
          });
        Object.assign(window, {
          parting: ["parted"],
          tell: (message: object) => port.postMessage(message),
          ask: (request: object) =>
            question({
              kind: "load",
              request: { method: "GET", headers: [], body: null, ...request },
            }),
          readCode: (key: unknown) => question({ kind: "read-code", key }),
        });
      },
      { capture: true, once: true },
    );
  });
  interface Answer {
    error?: string;
    status?: number;
    read: boolean;
    saves?: string[];
    code?: string;
  }
  interface Taken {
    ask(request: object): Promise<Answer>;
    readCode(key: unknown): Promise<Answer>;
    tell(message: object): void;
    /** What it answers where it is to let go of its site's saves. */
    parting: string[];
  }
  const takeOver = async (name: string) => {
    await open(name);
    await until(name, state);
  };
  const ask = async (request: object) => {
    const answer = await playerFrame()?.evaluate(
      (request) => (window as unknown as Taken).ask(request),
      request,
    );
    assert.ok(answer);
    return answer;
  };
  const tell = (message: object) =>
    playerFrame()?.evaluate((message) => (window as unknown as Taken).tell(message), message);

  await test("a taken-over frame gets the saves of its SWF's site alone", async () => {
    await put("saves", [here, "a"], [1, 2, 3]);
    await put("saves", [there, "a"], [1, 2, 3]);
    await takeOver("embed");
    // An image may come from anywhere: it says nothing of whose SWF this is.
    const image = await ask({ url: `${there}/media/child.swf`, purpose: "content" });
    assert.equal(image.read, true);
    assert.equal(image.saves, undefined);
    await tell({ kind: "save", key: "b", bytes: new Uint8Array(3) });
    await sleep(300);
    assert.equal((await saves()).length, 2);
    const movie = await ask({ url: `${here}/media/movie.swf`, purpose: "movie" });
    assert.deepEqual(movie.saves, ["a"]);
    await forget();
  });
  await test("and no SWF of another site once it has read them, nor one with what the user's cookies open", async () => {
    const strange = { url: `${there}/media/child.swf`, purpose: "content" };
    const begin = async () => {
      await forget();
      await takeOver("embed");
      await ask({ url: `${here}/media/movie.swf`, purpose: "movie" });
    };
    await begin();
    await tell({ kind: "reads-saves" });
    assert.match((await ask(strange)).error ?? "", /does not let read/);
    // Read as it is asked whether it has.
    await begin();
    await playerFrame()?.evaluate(() => {
      (window as unknown as Taken).parting = ["reads-saves", "parted"];
    });
    assert.match((await ask(strange)).error ?? "", /does not let read/);
    // Data that was asked for with the cookies before it came is withheld after.
    await begin();
    const asking = ask({ url: `${here}/slow/vars.txt`, purpose: "data" });
    await until("its request", () => requests.some((r) => r.path === "/slow/vars.txt"));
    assert.equal((await ask(strange)).read, true);
    await fetch(`http://127.0.0.1:${PORT}/slow/release`);
    const slow = await asking;
    assert.equal(requests.find((r) => r.path === "/slow/vars.txt")?.cookie, "session=secret");
    assert.equal(slow.read, false);
    assert.match(slow.error ?? "", /came in before it/);
    // What it saves is no more its site's.
    await tell({ kind: "save", key: "a", bytes: new Uint8Array(3) });
    const [[key]] = await until("a save", async () => ((await saves()).length ? saves() : null));
    assert.equal(key, `${here}|/media/movie.swf|a`);
    await forget();
  });
  await test("and has no more room for them than an honest one", async () => {
    await takeOver("embed");
    await ask({ url: `${here}/media/movie.swf`, purpose: "movie" });
    const keep = (key: string, size: number) =>
      playerFrame()?.evaluate(
        ([key, size]) =>
          (window as unknown as Taken).tell({ kind: "save", key, bytes: new Uint8Array(size) }),
        [key, size] as const,
      );
    const kept = async () =>
      (await saves()).map(([key, text]) => [key.split("|")[1], (text.length * 3) / 4]);
    // "much" is one too many beside the first, and the last "a" stands in that one's place.
    await keep("a", 600_000);
    await keep("much", 600_000);
    await keep("b", 300_000);
    await keep("a", 720_000);
    await until("the saves", async () => (await kept()).flat().includes(720_000));
    assert.deepEqual(await kept(), [
      ["a", 720_000],
      ["b", 300_000],
    ]);

    // Nor can sites fill the disk, or be rid of another's by it: what is new is refused.
    await put("sizes", "http://many.test", 512 * 1024 * 1024 - 1_100_000);
    await keep("b", 390_000);
    await keep("a", 3);
    await until("the small one", async () => (await kept()).flat().includes(3));
    assert.deepEqual(await kept(), [
      ["a", 3],
      ["b", 300_000],
    ]);
    await choose(true, true);
    await choose(true, false);
    await forget();
  });
  await test("and spoils no code but what the same SWFs find on the same page", async () => {
    const key = "a".repeat(64);
    const code = async (at: unknown = key) =>
      (await playerFrame()?.evaluate((at) => (window as unknown as Taken).readCode(at), at))?.code;
    const keep = (module: unknown, at: unknown = key) =>
      tell({
        kind: "keep-code",
        key: at,
        module: { module, log: "", lengths: [String(module).length, 0] },
      });
    const begin = async (name: string, site: string) => {
      await takeOver(name);
      await ask({ url: `${site}/media/movie.swf`, purpose: "movie" });
    };

    await takeOver("embed");
    await keep("nobody's");
    await ask({ url: `${here}/media/movie.swf`, purpose: "movie" });
    assert.equal(await code(), undefined, "kept before there was a movie");
    await keep("the site's");
    await until("it to be kept", async () => (await code()) === "the site's");
    // Asked for before there is a movie, it waits for that, and to know whose it is; what nobody
    // has is not waited for.
    const early = async (name: string, movie: string) => {
      await takeOver(name);
      assert.equal(await code("b".repeat(64)), undefined);
      let isAnswered = false;
      const answer = code().finally(() => {
        isAnswered = true;
      });
      await sleep(500);
      assert.equal(isAnswered, false);
      await ask({ url: movie, purpose: "movie" });
      return answer;
    };
    assert.equal(await early("embed", `${here}/media/movie.swf`), "the site's");
    const granting = `http://granting.test:${PORT + 1}`;
    await worker.evaluate(
      async ([from, to]) => {
        const db = await done(indexedDB.open("compiled") as IDBRequest<IDBDatabase>);
        const modules = db.transaction("modules", "readwrite").objectStore("modules");
        await done(modules.put(await done(modules.get(from)), to));
        db.close();
      },
      [JSON.stringify([here, here, key]), JSON.stringify([here, granting, key])] as const,
    );
    assert.equal(await early("movie-redirected", `${granting}/movie-closed`), undefined);
    await begin("embed", here);

    // No key of another's, nor what is no code.
    await keep("x", `${key}"]`);
    await keep("x", [key]);
    await keep(1);
    await sleep(1500);
    assert.equal(await code(`${key}"]`), undefined);
    assert.equal(await code(), "the site's");

    // With a SWF of another site beside it, it has those two's.
    assert.equal((await ask({ url: `${there}/media/child.swf`, purpose: "content" })).read, true);
    assert.equal(await code(), undefined);
    await keep("the two's");
    await until("it to be kept", async () => (await code()) === "the two's");

    // The other site's movie has none of either, and this page's still its own.
    await begin("other-site", there);
    assert.equal(await code(), undefined);
    await begin("embed", here);
    assert.equal(await code(), "the site's");
    await tell({ kind: "keep-code", key, module: null });
    await until("it to be gone", async () => (await code()) === undefined);
  });
  await test("and one movie, the one its tag names", async () => {
    await takeOver("embed");
    // Not its movie: judged as what a script reads, and refused.
    assert.equal((await ask({ url: `${there}/vars.txt`, purpose: "movie" })).read, false);
    assert.equal((await ask({ url: `${here}/media/movie.swf`, purpose: "movie" })).read, true);
    assert.equal((await ask({ url: `${there}/vars.txt`, purpose: "movie" })).read, false);
    assert.equal((await ask({ url: `${there}/vars.txt`, purpose: "data" })).read, false);
  });
  await test("and is not taken for the frame around it", async () => {
    await takeOver("embed");
    const before = context.pages().length;
    const frame = playerFrame();
    const address = await worker.evaluate(() => chrome.runtime.getURL("player/frame.html"));
    requests.length = 0;
    const api = await frame?.evaluate((there) => {
      // As the content script speaks to the frame, and the frame to the content script.
      const start = { attributes: { src: `${there}/media/movie.swf` }, page: `${there}/` };
      const request = { url: "/vars.txt", method: "GET", headers: [], body: null };
      for (const window of [parent, parent.parent]) {
        window.postMessage(start, "*", [new MessageChannel().port1]);
        window.postMessage({ kind: "fetch", id: 1, request, asPage: true }, "*");
      }

      return typeof chrome === "undefined" ? "undefined" : typeof chrome.runtime?.sendMessage;
    }, there);
    assert.equal(api, "undefined");
    await sleep(500);
    assert.equal(context.pages().length, before);
    assert.deepEqual(requests, []);
    // Knew it the address, it could go to such a frame, and be no more: nobody gives that a port.
    await frame?.evaluate((address) => {
      location.href = address;
    }, address);
    await until("it to be there", () => frame?.url().endsWith("/player/frame.html"));
    await sleep(1000);
    assert.equal(await frame?.evaluate(() => document.querySelector("iframe")), null);
    assert.deepEqual(requests, []);
  });
  await test("and reads what a named policy file grants, and not what a redirect from there leads to", async () => {
    await takeOver("embed");
    await ask({ url: `${here}/media/movie.swf`, purpose: "movie" });
    await tell({ kind: "policy", url: `${there}/open/policy.xml` });
    const reads = async (path: string) =>
      (await ask({ url: `${there}/${path}`, purpose: "data" })).read;
    assert.equal(await reads("open/vars.txt"), true);
    assert.equal(await reads("private/vars.txt"), false);
    assert.equal(await reads("open/to-private"), false);
    assert.ok(requests.some((r) => r.path === "/private/vars.txt"));
  });
  await test("and does without one from the moment the switch is on until it is off", async () => {
    await takeOver("embed");
    await ask({ url: `${here}/media/movie.swf`, purpose: "movie" });
    const plain = { url: `${there}/private/vars.txt`, purpose: "data" };
    const headed = { url: `${there}/media/child.swf`, purpose: "content", headers: [["X-A", "1"]] };
    const reads = async () => [(await ask(plain)).read, (await ask(headed)).read];
    assert.deepEqual(await reads(), [false, false]);
    await choosePolicy(true);
    assert.deepEqual(await reads(), [true, true]);
    // What no policy file could grant stays refused.
    assert.match((await ask({ ...plain, headers: [["Cookie", "a=1"]] })).error ?? "", /header/);
    assert.match((await ask({ ...plain, url: `${local}/vars.txt` })).error ?? "", /fetch|local/);
    await choosePolicy(false);
    assert.deepEqual(await reads(), [false, false]);
  });
  await test("and reads an answer without an end up to its limit, and asks for it once", async () => {
    await takeOver("embed");
    await ask({ url: `${here}/media/movie.swf`, purpose: "movie" });
    for (const site of [here, there]) {
      const answer = await ask({ url: `${site}/endless`, purpose: "content" });
      assert.match(answer.error ?? "", /more than \d+ bytes/, site);
    }

    assert.equal(requests.filter((r) => r.path === "/endless").length, 2);
  });
  await test("and asks the page's own site by GET and POST alone", async () => {
    await takeOver("embed");
    await ask({ url: `${here}/media/movie.swf`, purpose: "movie" });
    const answer = await ask({ url: `${here}/vars.txt`, method: "DELETE", purpose: "data" });
    assert.match(answer.error ?? "", /DELETE/);
    assert.equal(requests.filter((r) => r.method === "DELETE").length, 0);
  });
} else if (group === "saves") {
  const warnings: string[] = [];
  page.on("console", (message) => warnings.push(message.text()));
  /**
   * What a counting movie had, whether flush() wrote it, what another getLocal had, and whether the
   * SWF of another site came; and how often the console told of that one.
   */
  const counted = async (name: string) => {
    warnings.length = 0;
    await open(name);
    const told = () => requests.find((r) => r.path.endsWith("/child.swf") && r.query);
    const { query } = await until(`${name} to count`, told);
    await sleep(300);
    const its = warnings.filter((text) => /child\.swf.*crossdomain\.xml/.test(text));
    return `${query.slice(1)} ${its.map((text) => /not loaded|kept apart/.exec(text)?.[0])}`;
  };
  /** The keys of all that is saved, whose room is counted as it is taken. */
  const kept = async () => {
    const { taken, counted } = await worker.evaluate(async () => {
      const all = (await database()).transaction(["saves", "sizes"]);
      const store = all.objectStore("saves");
      const [keys, values, sizes] = await Promise.all([
        done(store.getAllKeys()) as Promise<(string | string[])[][]>,
        done<Uint8Array | string>(store.getAll() as IDBRequest),
        done<number[]>(all.objectStore("sizes").getAll()),
      ]);
      const rows = values as unknown as (Uint8Array | string)[];
      return {
        taken: keys.reduce(
          (sum, key, i) =>
            sum +
            (typeof rows[i] === "string"
              ? key[1][0].length
              : (key.at(-1) as string).length + rows[i].length),
          0,
        ),
        counted: sizes.reduce((sum, size) => sum + size, 0),
      };
    });
    assert.equal(counted, taken);
    return (await saves()).map(([key]) => key.replace(`${here}|`, ""));
  };
  for (const name of ["counter", "counter3"]) {
    const site = `page.test:${PORT}//plays${name === "counter3" ? "#amf3" : ""}`;
    const box = `/media/${name}.swf|${site}`;
    await test(`${name}: one that lets another site's SWF in has a box, whichever is first`, async () => {
      for (const visits of [
        ["helped", "helped-late", "helped"],
        ["helped-late", "helped", "helped-late"],
      ]) {
        await forget();
        for (const [i, visit] of visits.entries()) {
          const told = await counted(`${name}-${visit}`);
          assert.equal(told, `${i},true,${i + 1},true kept apart`, `${visits} ${i}`);
          assert.deepEqual(await kept(), [box]);
        }

        // Another movie of its site has nothing of it, nor it of that one's.
        assert.equal(await counted(`${name}-other`), "0,true,1,false ");
        assert.deepEqual(await kept(), [site, box]);
        assert.equal(await counted(`${name}-helped`), "3,true,4,true kept apart");
        // Nor has it any without the other site's SWF, but its own.
        assert.equal(await counted(name), "4,true,5,false ");
        assert.equal(await counted(`${name}-other`), "1,true,2,false ");
        assert.deepEqual(await kept(), [site, box]);
      }
    });
    await test(`${name}: one that has saves of its site's keeps them, and lets none in`, async () => {
      // Its own, or another's.
      for (const first of [name, `${name}-other`]) {
        await forget();
        assert.equal(await counted(first), "0,true,1,false ");
        for (const [i, visit] of ["helped-late", "helped", "helped-late", "helped"].entries()) {
          const told = await counted(`${name}-${visit}`);
          assert.equal(told, `${i + 1},true,${i + 2},false not loaded`, `${first} ${i}`);
          assert.deepEqual(await kept(), [site]);
        }
      }
    });
    await test(`${name}: nobody's saves as long as it is there`, async () => {
      await forget();
      for (const visit of ["one visit", "the next"]) {
        assert.equal(await counted(`${name}-nobodys`), "0,true,1,false ", visit);
      }

      await sleep(500);
      assert.deepEqual(await kept(), []);
    });
  }
  await test("what others of its site have takes of its room, though it has none of theirs", async () => {
    await forget();
    await put("sizes", here, 1024 * 1024 - 20);
    assert.equal(await counted("counter-helped"), "0,false,1,true kept apart");
    await forget();
  });
} else if (group === "off") {
  const other = `closed.test:${PORT + 1}`;
  const popupText = (popup: Page) => popup.evaluate(() => document.body.innerText);
  /** How many players there are in the page and its frames. */
  const players = async () => {
    const all = await Promise.all(
      page
        .frames()
        .map((frame) => frame.evaluate(() => document.querySelectorAll("[data-swf2es]").length)),
    );
    return all.reduce((sum, count) => sum + count);
  };

  await test("a site turned off: its tags stay, and no plug-in is claimed", async () => {
    await plays("embed");
    await chooseSite(false);
    await untouched("embed");
    await untouched("detect");
    assert.equal(await page.evaluate(() => document.body.innerText.trim()), "no Flash");
  });
  await test("a site is its host's name on any port, and no other name", async () => {
    await untouched("embed", `page.test:${PORT + 1}`);
    await plays("embed", `www.page.test:${PORT}`);
    await plays("embed", other);
    await plays("detect", other);
  });
  await test("its pages' frames go with it, those of another site too, told of it or not", async () => {
    for (const name of ["framed", "framed-hidden"]) {
      await open(name);
      assert.equal(page.frames().length, 2);
      await sleep(1500);
      assert.equal(await players(), 0, name);
    }
  });
  await test("Play plays the page once, and the frames that come later", async () => {
    await open("embed");
    const popup = await openPopup();
    await popup.getByRole("button", { name: "Play this page once" }).click();
    await until("the popup to tell", async () => /Playing/.test(await popupText(popup)));
    await popup.close();
    await playing("embed");
    await page.evaluate((src) => {
      const frame = document.createElement("iframe");
      frame.src = src;
      document.body.append(frame);
    }, `http://${other}/embed`);
    await until("the frame's player", async () => (await players()) === 2);
    assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get(["flash", "off"])), {
      off: ["page.test"],
    });
    await untouched("embed");
  });
  await test("turned on again, it plays", async () => {
    await open("embed");
    await chooseSite(true);
    await playing("embed");
    await plays("detect");
  });
  await test("a frame of a site turned off, in a page of one that is on", async () => {
    await open("embed", other);
    await chooseSite(false);
    await plays("framed");
    await sleep(1000);
    assert.equal(await players(), 1, "the page's own alone");
    await open("embed", other);
    await chooseSite(true);
  });

  await choose(false, false);
  await test("both off: tags stay, and no plug-in is claimed", async () => {
    await untouched("embed");
    await untouched("detect");
    assert.equal(await page.evaluate(() => document.body.innerText.trim()), "no Flash");
  });
  await test("Play then plays the page, a tag Ruffle swapped too", async () => {
    for (const name of ["framed", "ruffle-tag"]) {
      await open(name);
      const popup = await openPopup();
      await popup.locator("#play").click();
      await playing(name);
      await popup.close();
    }
  });
  await test("Play tells of a page without Flash, and there is none to press where nothing can play", async () => {
    await open("none");
    const popup = await openPopup();
    await popup.locator("#play").click();
    await until("the popup to tell", async () => /No Flash/.test(await popupText(popup)));
    await popup.close();
    await page.goto("about:blank");
    const blank = await openPopup();
    assert.equal(await blank.locator("#play").isVisible(), false);
    assert.equal(await blank.locator("input[name=site]").isVisible(), false);
    await blank.close();
  });
} else if (group === "ruffle") {
  await choose(false, true);
  const noRuffleLoads = () =>
    assert.equal(requests.filter((r) => r.path === "/media/movie.swf").length, 1);
  await test("Ruffle only: original tags stay", () => untouched("embed"));
  await test("Ruffle only: a tag Ruffle swapped", async () => {
    await plays("ruffle-tag");
    assert.equal(await size(), "400x300");
    noRuffleLoads();
  });
  await test("Ruffle only: an <object> it swapped, its <param>s and base", async () => {
    await plays("ruffle-object");
    assert.equal(await size(), "400x300");
    assert.equal(childRequest()?.path, "/media/child.swf");
    noRuffleLoads();
  });
  await test("Ruffle only: the <embed> it swapped inside an <object>", async () => {
    await plays("ruffle-activex");
    assert.equal(await size(), "400x300");
    noRuffleLoads();
  });
  await test("Ruffle only: placed as the page's rules for Ruffle's tag have it", async () => {
    await plays("ruffle-styled");
    assert.equal(await size(), "400x300");
    await page.evaluate(() => {
      const box = document.querySelector<HTMLElement>("#box");
      box?.style.setProperty("width", "300px");
    });
    await until("its new size", async () => (await size()) === "300x300");
  });
  await test("Ruffle only: player.load()", async () => {
    await plays("ruffle-api");
    assert.equal(await size(), "400x300");
    noRuffleLoads();
  });
  await test("Ruffle only: player.ruffle().load()", async () => {
    await plays("ruffle-api-v1");
    noRuffleLoads();
  });

  await test("Ruffle only: player.load()'s allowNetworking", async () =>
    assert.deepEqual(await pressed("ruffle-networking"), { opened: false, loaded: false }));

  await choose(true, true);
  await test("both on: Flash tags and Ruffle", async () => {
    await plays("embed");
    await plays("ruffle-tag");
    await plays("ruffle-api");
  });
} else if (group === "dark") {
  const colours = (frame: Frame | null | undefined, selector: string) =>
    frame?.evaluate((selector) => {
      const player = document.querySelector("swf2es-player");
      const element = (player?.shadowRoot ?? document).querySelector(selector);
      const { backgroundColor, color } = getComputedStyle(element as Element);
      return [backgroundColor, color];
    }, selector);
  const night = ["rgb(13, 14, 18)", "rgb(244, 245, 247)"];
  await test("what the player says is dark as the popup is, though its frame is not", async () => {
    await open("missing");
    assert.equal(await until("an end", state), "failed");
    const isDark = () => matchMedia("(prefers-color-scheme: dark)").matches;
    assert.deepEqual(
      [await page.evaluate(isDark), await playerFrame()?.evaluate(isDark)],
      [true, false],
    );
    assert.deepEqual(await colours(playerFrame(), "p"), ["rgb(18, 19, 24)", night[1]]);
    const around = playerFrame()?.parentFrame();
    assert.deepEqual(await colours(around, "#notice"), ["rgb(20, 21, 26)", night[1]]);
    await shot("missing-dark");
  });
  await test("and so is the loading screen, but where the page is seen through it", async () => {
    await open("loading");
    const isThere = () =>
      playerFrame()?.evaluate(
        () => document.querySelector("swf2es-player")?.shadowRoot?.querySelector(".splash") != null,
      );
    await until("the loading screen", isThere);
    assert.deepEqual(await colours(playerFrame(), ".loading"), night);
    await shot("loading-dark");
    await open("loading-transparent");
    await until("the loading screen", isThere);
    assert.deepEqual(await colours(playerFrame(), ".loading"), [
      "rgba(0, 0, 0, 0)",
      "rgb(0, 0, 0)",
    ]);
  });
  await test("a SWF is seen through as ever", async () => {
    await open("transparent");
    await until("the page's green", () => shows(390, 290, [0, 128, 0]));
  });
} else if (group === "settings") {
  const other = `closed.test:${PORT + 1}`;
  await open("none");
  const popup = await openPopup();
  const opened = context.waitForEvent("page");
  await popup.getByRole("button", { name: "Settings" }).click();
  /** The settings page, in the tab that the popup's cog opens. */
  const settings = await opened;
  await settings.waitForURL(`chrome-extension://${id}/settings/index.html`);
  const box = (name: string) => settings.getByRole("checkbox", { name });
  const list = (name: string) => settings.getByRole("list", { name });
  const said = (text: RegExp) =>
    until(`the page to say ${text}`, async () =>
      text.test((await settings.getByRole("status").textContent()) ?? ""),
    );
  /** What has the focus: what it says, and what it is of. */
  const focused = () =>
    settings.evaluate(
      () => document.activeElement?.ariaLabel ?? document.activeElement?.textContent,
    );
  /** What @swf2es/web goes by in the player's own page. */
  const configured = () =>
    playerFrame()?.evaluate(async () => {
      const { configuration } = await import(new URL("../swf2es/swf2es.js", location.href).href);
      const { interpolate, bitmapResolution, drawer } = configuration();
      return [interpolate === true, bitmapResolution, drawer].join();
    });

  await test("the popup's cog opens it in a tab, and Chrome's Options do", async () => {
    await settings.getByRole("heading", { level: 1 }).waitFor();
    const options = await worker.evaluate(() => chrome.runtime.getManifest().options_ui);
    assert.deepEqual(options, { page: "settings/index.html", open_in_tab: true });
  });
  await test("which scripts run follows its switches", async () => {
    assert.equal(await box("Replace Flash objects").isChecked(), true);
    await box("Replace Flash objects").setChecked(false);
    await box("Replace Ruffle").setChecked(true);
    await until("Ruffle's alone", async () => (await registered()) === "ruffle");
    await choose(true, false);
    await until("the popup's to show", () => box("Replace Flash objects").isChecked());
    assert.equal(await box("Replace Ruffle").isChecked(), false);
  });
  await test("how SWFs are drawn reaches a player: Smooth Animation at once, the rest from the next", async () => {
    await plays("embed");
    assert.equal(await configured(), "false,stage,auto");
    await box("Smooth Animation").setChecked(true);
    await box("Sharp Bitmaps").setChecked(true);
    await settings.getByRole("combobox", { name: "Drawing into bitmaps" }).selectOption("GPU");
    await until("the animation", async () => (await configured()) === "true,stage,auto");
    await plays("embed");
    await until("the rest", async () => (await configured()) === "true,display,gpu");
  });

  await test("sites on a list are shown there, and Remove takes them off", async () => {
    const off = "Play Flash is off";
    const ignoring = "Ignore policy files is on";
    assert.equal(await settings.getByText("On no site.").count(), 2);
    assert.equal(await settings.getByText("On no site.").first().isVisible(), true);
    await open("embed");
    await choosePolicy(true);
    await chooseSite(false);
    await open("embed", other);
    await chooseSite(false);
    await until("both", async () => (await list(off).getByRole("listitem").count()) === 2);
    assert.match(await list(ignoring).innerText(), /^page\.test\s+Remove$/);
    assert.equal(await settings.getByText("On no site.").first().isVisible(), false);

    // By the keys, whose place is then the next site, and with none left the list's name.
    await list(off).getByRole("button", { name: "Remove closed.test" }).press("Enter");
    await said(/closed\.test was removed/);
    assert.equal(await focused(), "Remove page.test");
    await settings.keyboard.press("Enter");
    await said(/page\.test was removed/);
    assert.equal(await focused(), off);
    assert.equal(await settings.getByText("On no site.").first().isVisible(), true);
    await until("the script", async () => (await excluded()).length === 0);
    await plays("embed");
    await list(ignoring).getByRole("button").click();
    await until("none", () => settings.getByText("On no site.").nth(1).isVisible());
    const stored = await worker.evaluate(() => chrome.storage.local.get(["off", "ignorePolicy"]));
    assert.deepEqual(stored, { off: [], ignorePolicy: [] });
  });

  const sites = () => list("Saves").getByRole("listitem").allInnerTexts();
  /** What a visit of a counting movie tells: child.swf's query. */
  const count = async (name: string, site?: string) => {
    await open(name, site);
    const told = () => requests.find((r) => r.path.endsWith("/child.swf") && r.query);
    return (await until(`${name} to count`, told)).query.slice(1);
  };
  /** Presses Delete at a site's saves, and answers. */
  const remove = async (origin: string, answer: "Delete" | "Cancel") => {
    const item = list("Saves").getByRole("listitem").filter({ hasText: origin });
    await item.getByRole("button", { name: `Delete ${origin}` }).click();
    const question = item.getByRole("group", { name: "Delete its saves?" });
    assert.equal(await focused(), "Cancel");
    await question.getByRole("button", { name: answer }).click();
  };
  /** Shows the page as it is when one comes back to its tab. */
  const comeBack = () =>
    settings.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  await test("Delete, asked once, removes a site's saves, its movies' boxes with them", async () => {
    await forget();
    assert.equal(await count("counter"), "0,true,1,false");
    assert.equal(await count("counter3-helped"), "0,true,1,true");
    assert.equal(await count("counter", other), "0,true,1,false");
    await open("none");
    await comeBack();
    await until("both sites", async () => (await sites()).length === 2);
    assert.match((await sites())[1], new RegExp(`^${here}\\s+0\\.\\d KB\\s+Delete$`));

    await remove(here, "Cancel");
    assert.equal(await focused(), `Delete ${here}`);
    assert.equal((await saves()).length, 3);
    await remove(here, "Delete");
    await said(/saves of http:\/\/page\.test:\d+ were deleted/);
    assert.deepEqual(
      (await saves()).map(([key]) => key.split("|")[0]),
      [`http://${other}`],
    );
    assert.equal((await sites()).length, 1);
    assert.equal(await focused(), `Delete http://${other}`);
    assert.equal(await count("counter"), "0,true,1,false");
    await forget();
    await comeBack();
    await until("none", () => settings.getByText("No site has saved anything.").isVisible());
  });
  await test("and an open movie does not write them back: not as it plays, nor as it closes", async () => {
    const warnings: string[] = [];
    page.on("console", (message) => warnings.push(message.text()));
    for (const name of ["saver", "unflushed"]) {
      await forget();
      await put("saves", [here, "old"], [1]);
      await put("sizes", here, 4);
      const first = name === "saver" ? "0" : "1";
      assert.equal(await count(name), first);
      await comeBack();
      await until("its site", async () => (await sites()).length === 1);
      await remove(here, "Delete");
      await said(/were deleted/);
      // Past the time by which a player writes what its movie has changed.
      await sleep(6000);
      assert.deepEqual(await saves(), [], name);
      await open("none");
      await sleep(500);
      assert.deepEqual(await saves(), [], name);
      // The next visit begins anew, and is kept.
      assert.equal(await count(name), first);
      await until("its save", async () => (await saves()).length === 1);
    }

    // Told once a movie, not at each save.
    const told = warnings.filter((text) => /were deleted/.test(text));
    assert.equal(told.length, 2, `${told}`);
    await open("none");
    await forget();
  });
  await test("a player's frame gets neither the sizes nor a site deleted", async () => {
    await put("saves", [`http://${other}`, "a"], [1, 2, 3]);
    await plays("embed");
    const frame = page.frames().find((frame) => frame.url().endsWith("/player/frame.html"));
    const answers = await frame?.evaluate(
      async (origin) => [
        await chrome.runtime.sendMessage({ kind: "sizes" }),
        await chrome.runtime.sendMessage({ kind: "delete-saves", origin }),
      ],
      `http://${other}`,
    );
    assert.deepEqual(answers, [undefined, undefined]);
    assert.ok((await saves()).some(([key]) => key === `http://${other}|a`));
    await forget();
  });

  /** The keys of the code kept, each marked so that a player that runs it counts it as `hits`. */
  const mark = () =>
    worker.evaluate(async () => {
      const db = await done(indexedDB.open("compiled") as IDBRequest<IDBDatabase>);
      const store = db.transaction("modules", "readwrite").objectStore("modules");
      const [keys, all] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
      const first = "export default function (rt) {\n";
      const text = `${first}globalThis.hits = (globalThis.hits ?? 0) + 1;\n`;
      for (const [i, kept] of all.entries()) {
        if (!kept.module.startsWith(text)) {
          const module = kept.module.replace(first, text);
          await done(
            store.put({ ...kept, module, lengths: [module.length, kept.log.length] }, keys[i]),
          );
        }
      }

      db.close();
      return keys as string[];
    });
  /** Plays the counting movie, and gives how much of its code was kept from an earlier visit. */
  const hits = async (name = "counter3", site?: string) => {
    await count(name, site);
    return playerFrame()?.evaluate(() => (globalThis as { hits?: number }).hits ?? 0);
  };
  /** Waits until as much code is kept: it is put away once the page has nothing else to do. */
  const keeps = async (many: number) => {
    await until(`${many} modules`, async () => (await mark()).length === many);
  };
  const cacheSize = () => settings.locator("#size").innerText();

  await test("compiled code is kept for the next visit, for the same site on the same page's alone", async () => {
    await settings.getByRole("button", { name: "Clear" }).click();
    await said(/was cleared/);
    assert.equal(await cacheSize(), "0 KB of 64 MB");
    assert.equal(await hits(), 0);
    // The two libraries': its own is too little to be worth it.
    await keeps(2);
    assert.equal(await hits(), 2);
    await comeBack();
    await until("the size", async () => /^\d+(\.\d)? MB of 64 MB$/.test(await cacheSize()));
    // The same SWF of another site has the same code, but is not given this one's.
    assert.equal(await hits("counter3", other), 0);
    await keeps(4);
    assert.equal(await hits("counter3", other), 2);
    assert.equal(await hits(), 2);
    // And nobody's has none, nor is any kept of it.
    assert.equal(await hits("counter3-nobodys"), 0);
    await sleep(2000);
    assert.equal((await mark()).length, 4);
  });
  await test("Clear lets go of it, and turned off none is read or kept", async () => {
    await box("Keep compiled code").setChecked(false);
    assert.equal(await hits(), 0);
    await settings.getByRole("button", { name: "Clear" }).click();
    await until("the size", async () => (await cacheSize()) === "0 KB of 64 MB");
    assert.equal(await hits(), 0);
    await sleep(2000);
    assert.equal((await mark()).length, 0);
    await box("Keep compiled code").setChecked(true);
    assert.equal(await hits(), 0);
    await keeps(2);
    assert.equal(await hits(), 2);
  });

  await test("Reset, asked once, has every setting as at first, and leaves what is kept", async () => {
    await box("Replace Ruffle").setChecked(true);
    await box("Keep compiled code").setChecked(false);
    await open("embed");
    await choosePolicy(true);
    await chooseSite(false);
    await worker.evaluate(async (page) => {
      const request = indexedDB.open("servers", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("answers");
      const db = await done(request);
      const answer = { page, movies: [page], host: "a.test", isAllowed: true };
      const store = db.transaction("answers", "readwrite").objectStore("answers");
      await done(store.put(answer, [page, [page], "a.test"]));
      db.close();
    }, here);
    const kept = (await saves()).length;
    assert.ok(kept > 0);

    const reset = settings.getByRole("button", { name: "Reset" });
    await reset.click();
    await settings.keyboard.press("Escape");
    assert.equal(await focused(), "Reset");
    assert.equal(await box("Replace Ruffle").isChecked(), true);
    await reset.click();
    await settings
      .getByRole("group", { name: "Reset every setting?" })
      .getByText("Reset", { exact: true })
      .click();
    await said(/as it was at first/);
    const now = await settings.evaluate(() =>
      [...document.querySelectorAll("input")].map(({ name, checked }) => `${name}=${checked}`),
    );
    assert.deepEqual(now, [
      "flash=true",
      "ruffle=false",
      "smooth=false",
      "sharpBitmaps=false",
      "cache=true",
    ]);
    assert.equal(await settings.getByRole("combobox").inputValue(), "auto");
    assert.equal(await list("Play Flash is off").getByRole("listitem").count(), 0);
    await until("the scripts", async () => (await registered()) === "flash");
    await plays("embed");
    assert.equal(await configured(), "false,stage,auto");
    assert.equal((await mark()).length, 2);
    assert.ok((await saves()).length >= kept);

    // The answers are the popup's too, whose tests are the group "sockets".
    await settings.reload();
    const answers = settings.getByRole("list", { name: /^Connections/ });
    assert.match(await answers.innerText(), /^Allowed: a\.test, any port/);
    await answers.getByRole("button", { name: /^Forget/ }).click();
    await until("none", () => settings.getByText("No app has asked for a server yet.").isVisible());
    assert.match((await focused()) ?? "", /^Connections/);
  });
  await test("it fits a narrow window, questions and all", async () => {
    await comeBack();
    await until("a site", async () => (await sites()).length > 0);
    await settings.setViewportSize({ width: 360, height: 640 });
    await list("Saves").getByRole("button").first().click();
    await settings.getByRole("button", { name: "Reset" }).click();
    const width = await settings.evaluate(() => document.documentElement.scrollWidth);
    assert.equal(width, 360);
  });
} else if (group === "sockets") {
  // More than what is between the two ends holds by itself.
  const MUCH = 12 * 1024 * 1024;
  /** What each connection to the server has sent, and those still open. */
  const sent: { text: string; size: number }[] = [];
  const clients = new Set<Socket>();
  let pause = 0;
  const target = createServer({ allowHalfOpen: false }, (client) => {
    const its = { text: "", size: 0 };
    sent.push(its);
    clients.add(client);
    client.on("error", () => {}).on("close", () => clients.delete(client));
    client.on("data", (bytes) => {
      its.size += bytes.length;
      its.text = its.text.slice(0, 20) + bytes.toString("latin1", 0, 20);
      if (its.text === "ping\0") {
        client.write("pong\0");
      } else if (its.text === "more\0") {
        client.end(`${"y".repeat(MUCH)}\0`);
      } else if (pause > 0) {
        client.pause();
        setTimeout(() => client.resume(), pause);
        pause = 0;
      }
    });
  }).listen(SERVER, "127.0.0.1");
  let relay: ReturnType<typeof startRelay> | null = null;
  /** The relay as a user starts it, for the servers named: this machine has no public one. */
  const start = async (allow = ["server.test", "other.test", ADDRESS], extensions = [id]) => {
    relay?.stop();
    const lookup = async () => "127.0.0.1";
    relay = startRelay({ port: RELAY, allow, extensions, lookup, log: () => {} });
    await new Promise((done) => relay?.server.once("listening", done));
  };

  const play = (vars: string) => open(`socket?port=${SERVER}&${vars}`);
  /** The bubble with a question, if one is open. */
  const question = async () => {
    const bubble = await findBubble(page, id);
    return bubble?.url.includes("/popup/question.html") ? bubble : null;
  };
  const asked = async () => {
    const bubble = await until("the question", question);
    // Its script, which says who asks, comes last.
    const isThere = "Boolean(document.querySelector('#server')?.textContent)";
    await until("the bubble's page", () => bubble.evaluate(isThere));
    return bubble;
  };
  const closed = () => until("the question to close", async () => !(await question()));
  const enabled = "!document.querySelector('#allow').disabled";
  /** Answers the question and gives what it said. */
  const answer = async (button: "Allow" | "Block") => {
    const bubble = await asked();
    await until("the bubble to take an answer", () => bubble.evaluate(enabled));
    const said = await bubble.evaluate<string>("document.querySelector('dl').innerText");
    await bubble.click(`#${button.toLowerCase()}`);
    await closed();
    return said;
  };
  /** The mark on the extension's button over the page, and what a click on it opens. */
  const mark = () =>
    worker.evaluate(async (url) => {
      const tabId = (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id;
      const popup = new URL(await chrome.action.getPopup({ tabId })).pathname;
      return `${popup} ${await chrome.action.getBadgeText({ tabId })}`;
    }, page.url());
  const unmarked = () =>
    until("the button as it was", async () => (await mark()) === "/popup/index.html ");
  /** What the user is told over the movie, by the frame around its player. */
  const notice = () => {
    const frame = page.frames().findLast((it) => it.url().endsWith("/player/frame.html"));
    assert.ok(frame, "no player");
    return frame.locator("#notice");
  };
  const told = () => requests.filter((r) => r.path === "/got.swf").map((r) => r.query.slice(1));
  const tells = (what: string) => until(what, () => told().includes(what));
  const left = () => until("the connections to end", () => clients.size === 0);
  /** The movie is told that it failed, and neither the user nor the server hears of it. */
  const refused = async (vars: string) => {
    sent.length = 0;
    await play(vars);
    await tells("failed");
    assert.equal(await question(), null, "it asked");
    assert.equal(sent.length, 0, "it connected");
  };
  /** The popup with its part on connections open. */
  const connections = async () => {
    const popup = await openPopup();
    await popup.locator("summary").click();
    return popup;
  };
  /** Forgets all that the user answered. */
  const forgetAll = async () => {
    const popup = await connections();
    const known = popup.locator("li");
    await until("the list", () => known.count());
    for (let left = await known.count(); left > 0; left--) {
      await known.first().getByRole("button").click();
      await until("one to be forgotten", async () => (await known.count()) < left);
    }

    await popup.close();
  };
  const says = (popup: Page, status: string) =>
    popup.locator("#relay", { hasText: new RegExp(`^${status}$`) }).waitFor();

  await test("without a relay: no socket, no question, and the popup tells how to start one", async () => {
    await refused("host=server.test&say=ping");
    const why = `This app cannot connect to server.test:${SERVER}: no relay runs for it.`;
    await notice().getByText(why).waitFor();
    // The bubble as it is over any page, which has the rest.
    await notice().getByRole("button", { name: "Show how" }).click();
    const bubble = await until("the popup", () => findBubble(page, id));
    assert.match(bubble.url, /\/popup\/index\.html$/);
    await notice().getByRole("button", { name: "Close" }).click();
    assert.equal(await notice().isVisible(), false);
    const popup = await connections();
    await says(popup, "Relay not running");
    assert.equal(
      await popup.locator("code").innerText(),
      `pnpm --filter @swf2es/relay start --extension ${id}`,
    );
    const isWide = () => document.documentElement.scrollWidth > innerWidth;
    assert.equal(await popup.evaluate(isWide), false, "the command runs out of the popup");
    await start(["server.test"], ["a".repeat(32)]);
    await says(popup, "Relay running for another extension");
    await start();
    await says(popup, "Relay running, 0 open");
    assert.equal(await popup.locator("code").isVisible(), false);
    if (process.env.SHOTS) {
      await popup.setViewportSize({ width: 320, height: 520 });
      await popup.screenshot({ path: `${process.env.SHOTS}/connections.png` });
    }

    assert.equal(await popup.getByText("No app has asked for a server yet.").isVisible(), true);
    const lines = () => {
      const status = document.querySelector("#relay") as HTMLElement;
      const height = status.offsetHeight;
      status.textContent = "Relay running, 256 open";
      return status.offsetHeight / height;
    };
    assert.equal(await popup.evaluate(lines), 1, "as many as the relay has are not in one line");
    await popup.close();
  });
  await test("a relay for another copy of the extension is not asked", async () => {
    await start(["server.test"], ["a".repeat(32)]);
    await refused("host=server.test&say=ping");
    await start();
  });
  await test("nor is the user, of a server that the relay does not reach", async () => {
    await start(["*.server.test", "127.0.0.1"]);
    await refused("host=other.test&say=ping");
    await notice().getByText("the relay was started for other servers").waitFor();
    await start();
  });
  await test("the user is asked, and then the movie talks to its server", async () => {
    await play("host=server.test&say=ping");
    const bubble = await asked();
    assert.equal(await bubble.evaluate(enabled), false, "at once");
    // Who goes on clicking, as in a movie, has it wait on.
    for (let i = 0; i < 5; i++) {
      await sleep(200);
      await bubble.click("#allow");
    }

    assert.equal(await bubble.evaluate(enabled), false, "under quick clicks");
    if (process.env.SHOTS) {
      await until("the bubble to take an answer", () => bubble.evaluate(enabled));
      await bubble.screenshot(`${process.env.SHOTS}/question.png`);
      await shot("question-page");
    }

    assert.equal(sent.length, 0, "it connected before the answer");
    const said = await answer("Allow");
    assert.deepEqual(said.match(/http\S+|\S+:\d+$/g), [here, here, `server.test:${SERVER}`]);
    await tells("pong");
    assert.deepEqual(sent, [{ text: "ping\0", size: 5 }]);
    await unmarked();
    assert.equal(await notice().isVisible(), false);
  });
  await test("its socket closes with its page, and the popup tells how many are open", async () => {
    assert.equal(clients.size, 1);
    const popup = await connections();
    await says(popup, "Relay running, 1 open");
    assert.equal(await popup.getByText("No app has asked").isVisible(), false);
    await open("none");
    await left();
    await says(popup, "Relay running, 0 open");
    await popup.close();
  });
  await test("and with its player, where the page takes that away", async () => {
    await play("host=server.test&say=ping");
    await tells("pong");
    assert.equal(clients.size, 1);
    await page.evaluate(() => document.querySelector("[data-swf2es]")?.remove());
    await left();
  });
  await test("the user is not asked again, until the answer is forgotten", async () => {
    await play("host=server.test&say=ping");
    await tells("pong");
    const popup = await connections();
    const known = popup.locator("li");
    assert.match(
      await known.innerText(),
      /^Allowed: server\.test, any port\s+On http:\/\/page\.test:\d+, files from http:\/\/page\.test:\d+\s+Forget$/,
    );
    await known.getByRole("button").click();
    await known.waitFor({ state: "detached" });
    await popup.close();
    await play("host=server.test&say=ping");
    await answer("Allow");
    await tells("pong");
  });
  await test("a movie of another site is asked about by itself", async () => {
    await open("none");
    await left();
    await open(`socket?port=${SERVER}&host=server.test&say=ping`, `other.test:${PORT}`);
    assert.ok((await answer("Block")).includes(`http://other.test:${PORT}`));
    await tells("failed");
  });
  await test("a server the user blocks is not reached, then or later", async () => {
    sent.length = 0;
    await play("host=other.test&say=ping");
    await answer("Block");
    await tells("failed");
    await refused("host=other.test&say=ping");
    const popup = await connections();
    const known = popup.locator("li", { hasText: "Blocked: other.test, any port" });
    await known.getByRole("button").click();
    await known.waitFor({ state: "detached" });
    await popup.close();
  });
  await test("a click elsewhere closes the question, which waits behind the button and in the player", async () => {
    sent.length = 0;
    await play("host=other.test&say=ping");
    await asked();
    await page.mouse.click(600, 500);
    await closed();
    assert.equal(await mark(), "/popup/question.html ?");
    await notice().getByText(`This app wants to connect to other.test:${SERVER}.`).waitFor();
    await shot("notice");
    assert.deepEqual(told(), [], "the movie was told");
    await notice().getByRole("button", { name: "Answer" }).click();
    await answer("Allow");
    await tells("pong");
    await unmarked();
    assert.equal(await notice().isVisible(), false);
    await forgetAll();
  });
  await test("no page can have it open again and again, but a new visit has it open once", async () => {
    await play("host=other.test&say=ping");
    await asked();
    await page.mouse.click(600, 500);
    await closed();
    const again = `<embed type="application/x-shockwave-flash" width="400" height="200"
      src="/media/socket.swf" flashvars="host=other.test&port=${SERVER}&say=ping">`;
    await page.evaluate((tag) => {
      document.querySelector("[data-swf2es]")?.remove();
      document.body.insertAdjacentHTML("beforeend", tag);
    }, again);
    await until("the new player", () => page.frames().length === 3);
    await notice().getByRole("button", { name: "Answer" }).waitFor();
    await sleep(500);
    assert.equal(await question(), null, "it opened by itself");
    await play("host=other.test&say=ping");
    await answer("Block");
    await tells("failed");
    await forgetAll();
  });
  await test("it does not open over another tab, and one answer is for every tab that waits", async () => {
    // The worker hears from the relay only once the user has gone to another tab.
    await worker.evaluate(() => {
      const { fetch } = globalThis;
      const gone = new Promise<void>((go) => Object.assign(globalThis, { go }));
      globalThis.fetch = async (...request) => {
        await gone;
        globalThis.fetch = fetch;
        return fetch(...request);
      };
    });
    await play("host=other.test&say=ping");
    await until("the movie", () => playerFrame()?.locator("canvas").first().isVisible());
    await sleep(500);
    const other = await context.newPage();
    await worker.evaluate(() => go());
    await until("the mark", async () => (await mark()) === "/popup/question.html ?");
    await sleep(500);
    assert.equal(await question(), null, "it opened over another page");
    await other.goto(`${here}/socket?port=${SERVER}&host=other.test&say=ping`);
    await answer("Allow");
    await tells("pong");
    await unmarked();
    // The one that waited out of sight may be the first to hear of it, and this one still to.
    await page.bringToFront();
    await until("both to connect", () => told().filter((it) => it === "pong").length === 2);
    await other.close();
    await forgetAll();
  });
  await test("one given by its address is asked about as one with a name is", async () => {
    await play(`host=${ADDRESS}&say=ping`);
    assert.ok((await answer("Allow")).includes(`${ADDRESS}:${SERVER}`));
    await tells("pong");
  });
  await test("the question fits its bubble, with long addresses too", async () => {
    const long = `${"a-long-name.".repeat(5)}test`;
    // The popup's own size is set by its window's, which has it stay a small one.
    const browser = await context.newCDPSession(page);
    const { windowId } = await browser.send("Browser.getWindowForTarget");
    const place = (bounds: { left: number; width?: number; height?: number }) =>
      browser.send("Browser.setWindowBounds", { windowId, bounds });
    await place({ left: 10, width: 1280, height: 900 });
    await start([long]);
    await open(`socket?port=${SERVER}&host=${long}&say=ping`, `${long}:${PORT}`);
    const bubble = await asked();
    const fits = `(() => {
      const { scrollWidth, scrollHeight } = document.documentElement;
      return scrollWidth <= innerWidth && scrollHeight <= innerHeight;
    })()`;
    await until("the bubble to have its size", () => bubble.evaluate(fits));
    if (process.env.SHOTS) {
      await bubble.screenshot(`${process.env.SHOTS}/question-long.png`);
    }

    const inside = await notice().evaluate((it) => {
      const { left, right, bottom } = it.getBoundingClientRect();
      return left >= 0 && right <= innerWidth && bottom <= innerHeight;
    });
    assert.ok(inside, "the notice runs out of the player");
    await shot("notice-long");
    await answer("Block");
    // Chrome gives it no more than there is of the screen to the left of its button.
    await place({ left: -40, width: 320, height: 480 });
    await start(["server.test"]);
    await play("host=server.test&say=ping&narrow");
    const narrow = await asked();
    const room = "document.documentElement.scrollWidth <= innerWidth && innerWidth < 300";
    await until("it to fit in less room", () => narrow.evaluate(room)).catch(async (error) => {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: evaluated in the bubble.
      const sizes = "`${document.documentElement.scrollWidth} in ${innerWidth}x${innerHeight}`";
      throw new Error(`${error.message}: ${await narrow.evaluate(sizes)}`);
    });
    if (process.env.SHOTS) {
      await narrow.screenshot(`${process.env.SHOTS}/question-narrow.png`);
    }

    await answer("Allow");
    await place({ left: 10 });
    await start();
  });
  await test("with the box ticked, the user is asked about no more public servers", async () => {
    await forgetAll();
    await play("host=other.test&say=ping");
    await answer("Block");
    await tells("failed");
    await play("host=server.test&say=ping");
    const bubble = await asked();
    const box = "document.querySelector('[name=any]')";
    assert.equal(await bubble.evaluate(`${box}.checked`), false);
    assert.equal(await bubble.evaluate(`${box}.disabled`), true, "at once");
    await until("the box", () => bubble.evaluate(`!${box}.disabled`));
    await bubble.click("[name=any]");
    assert.equal(await bubble.evaluate(`${box}.checked`), true);
    await answer("Allow");
    await tells("pong");
    await play(`host=${ADDRESS}&say=ping`);
    await tells("pong");
    assert.equal(await question(), null, "it asked");
  });
  await test("but one blocked by name stays so, and a local one is asked about by itself", async () => {
    await refused("host=other.test&say=ping");
    await refused("host=127.0.0.1&say=ping");
    await start(["server.test", "127.0.0.1"]);
    await play("host=127.0.0.1&say=ping");
    const bubble = await asked();
    assert.equal(await bubble.evaluate("document.querySelector('label').checkVisibility()"), false);
    await answer("Block");
    await tells("failed");
    await start();
  });
  await test("and it is for that site's alone, until it is forgotten", async () => {
    await open(`socket?port=${SERVER}&host=server.test&say=ping`, `other.test:${PORT}`);
    await answer("Block");
    await tells("failed");
    const popup = await connections();
    const any = popup.locator("li", { hasText: "any server" });
    assert.match(
      await any.innerText(),
      /^Allowed: any server, any port\s+On http:\/\/page\.test:\d+, files from http:\/\/page\.test:\d+\s+Forget$/,
    );
    await any.getByRole("button").click();
    await any.waitFor({ state: "detached" });
    await popup.close();
    await play("host=server.test&say=ping");
    // Ticked, a no is still about the one server.
    const bubble = await asked();
    await until("the box", () => bubble.evaluate("!document.querySelector('[name=any]').disabled"));
    await bubble.click("[name=any]");
    await answer("Block");
    await tells("failed");
    await play(`host=${ADDRESS}&say=ping`);
    await answer("Allow");
    await tells("pong");
    // As it was before: the server has the user's yes.
    await forgetAll();
    await play("host=server.test&say=ping");
    await answer("Allow");
    await tells("pong");
  });
  await test("a server on the local network is not asked about unless the relay was told of it", async () => {
    await refused("host=127.0.0.1&say=ping");
    await refused("host=localhost&say=ping");
    await start(["server.test", "other.test", "127.0.0.1"]);
    await play("host=127.0.0.1&say=ping");
    await answer("Allow");
    await tells("pong");
  });
  await test("nor a port of mail or shells, a host that is none, or a page without an origin", async () => {
    await refused("host=server.test&say=ping&port=25");
    await refused("host=server.test/x&say=ping");
    await open("socket-sandboxed");
    await tells("failed");
    assert.equal(await question(), null);
  });
  await test("what the movie sent before it closed reaches the server whole, a slow one too", async () => {
    await open("none");
    await left();
    for (pause of [0, 5000]) {
      sent.length = 0;
      await play(`host=server.test&say=0123456789ab&size=${MUCH}`);
      await until("the server to have it", () => clients.size === 0 && sent[0]?.size > 0, 30_000);
      assert.equal(sent[0].size, MUCH + 1);
    }
  });
  await test("what the server sent before it closed reaches the movie whole", async () => {
    await play("host=server.test&say=more");
    await tells(`heard=${MUCH}`);
  });

  (relay as ReturnType<typeof startRelay> | null)?.stop();
  target.close();
}

await context.close();
close();
process.exit(failed ? 1 : 0);
