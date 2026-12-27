// Loads the extension in the tests' Chrome (playwright-core's pin; SWF2ES_CHROME names another
// that takes --load-extension) and plays the test pages.
//   node tests/extension/run.ts [group...]    SHOTS=folder keeps screenshots
// Each group has a browser and ports of its own; as many run at once as half the processors.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { type Peer, webSocketServer } from "../desktop/websocket-server.ts";
import { type Seen, serve } from "./server.ts";

const GROUPS: readonly string[] = ["flash", "forms", "sites", "off", "ruffle", "sockets"];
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
const extension = fileURLToPath(new URL("../../apps/extension/dist/extension", import.meta.url));
assert.ok(existsSync(extension), "build it first: pnpm --filter @swf2es/extension build");
const requests: Seen[] = [];
const close = serve(PORT, { seen: (request) => requests.push(request) });
const context = await chromium.launchPersistentContext("", {
  executablePath: process.env.SWF2ES_CHROME ?? chromium.executablePath(),
  headless: true,
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    // Every *.test is this machine; of its ports, Chrome is to take the last for local alone.
    // The relay the extension looks for by itself is ours too, not one the developer runs.
    "--host-resolver-rules=MAP *.test 127.0.0.1, MAP 127.0.0.1:8390 127.0.0.1:8342",
    `--ip-address-space-overrides=127.0.0.1:${PORT}=public,127.0.0.1:${PORT + 1}=public`,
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
      .sort()
      .join(),
  );

/** Turns the switches in the popup itself. */
async function choose(flash: boolean, ruffle: boolean): Promise<void> {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/src/popup/index.html`);
  for (const [name, on] of Object.entries({ flash, ruffle })) {
    const box = popup.locator(`input[name=${name}]`);
    await sleep(100);
    if ((await box.isChecked()) !== on) {
      await box.click();
    }
  }

  const wanted = [flash && "flash", ruffle && "ruffle"].filter(Boolean).join();
  await until(`the scripts "${wanted}"`, async () => (await registered()) === wanted);
  await popup.close();
}

const page = await context.newPage();
const playerFrame = () =>
  page.frames().find((frame) => frame.url().endsWith("/player/player.html"));
const state = () =>
  playerFrame()
    ?.evaluate(() => document.documentElement.dataset.state)
    .catch(() => undefined);

async function open(name: string): Promise<void> {
  requests.length = 0;
  await page.goto(`http://page.test:${PORT}/${name}`);
}

async function shot(name: string): Promise<void> {
  if (process.env.SHOTS) {
    await sleep(500);
    await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  }
}

/** Whether the movie's orange square is on the page, in a picture of it. */
async function drawn(): Promise<boolean> {
  const picture = (await page.screenshot()).toString("base64");
  return worker.evaluate(async (data) => {
    const bitmap = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${data}`)).blob(),
    );
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    if (!context) {
      return false;
    }

    context.drawImage(bitmap, 0, 0);
    const [r, g, b] = context.getImageData(40, 40, 1, 1).data;
    return r > 240 && Math.abs(g - 102) < 15 && b < 15;
  }, picture);
}

async function plays(name: string): Promise<void> {
  await open(name);
  if ((await until(`${name} to play`, state)) !== "playing") {
    throw new Error(await playerFrame()?.evaluate(() => document.body.innerText));
  }

  await until("the square", drawn);
  await until("child.swf", () => requests.some((r) => r.path.endsWith("/child.swf")));
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-swf2es]").length), 1);
  await shot(name);
}

async function untouched(name: string): Promise<void> {
  await open(name);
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
const saves = () =>
  worker.evaluate(async () => {
    const all = await chrome.storage.local.get(null);
    return Object.entries(all).filter(([key]) => key.startsWith("save:"));
  });
const childRequest = () => requests.find((r) => r.path.endsWith("/child.swf"));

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
      await page.evaluate(() => document.getElementById("game")?.hasAttribute("data-swf2es")),
      true,
    );
    assert.equal(childRequest()?.path, "/child.swf", "resolved against the page");
    assert.equal(childRequest()?.cookie, "session=secret");
  });
  await test("a saved game is there on the next visit", async () => {
    const before = await until("a save", async () => (await saves())[0]);
    assert.match(before[0], new RegExp(`^save:page.test:${PORT}\\|`));
    await plays("embed");
    await until("another count", async () => (await saves())[0][1] !== before[1]);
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
  await test("Ruffle's own players are left alone", () => untouched("ruffle-api"));
} else if (group === "sites") {
  const askedOf = (host: string, path: string) =>
    requests.filter((r) => r.host === host && r.path === path);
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
    assert.equal(
      askedOf("local.test", "/media/movie.swf").filter((r) => r.mode !== "cors").length,
      0,
    );
  });
  await test("reads its own site, with cookies", async () => {
    await reads("read-own", true);
    assert.equal(askedOf("page.test", "/vars.txt")[0].cookie, "session=secret");
  });
  await test("reads a site whose policy file grants it", () => reads("read-granted", true));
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
  await test("a POST refused after a redirect is not sent again", async () => {
    await open("post-redirected");
    await until("the POST", () => askedOf("closed.test", "/vars.txt").length > 0);
    await sleep(1500);
    assert.equal(askedOf("granting.test", "/again-closed").length, 1);
    assert.equal(askedOf("closed.test", "/vars.txt").length, 1);
  });
  await test("saves are the site's the movie came from, whatever led to it", async () => {
    await worker.evaluate(() => chrome.storage.local.clear());
    await plays("movie-redirected");
    const [key] = await until("a save", async () => (await saves())[0]);
    assert.match(key, /^save:closed\.test:/);
  });
  await test("a page cannot reach the player's frame", async () => {
    await plays("hostile");
    assert.deepEqual(
      await page.evaluate(() => (window as unknown as { caught: string[] }).caught),
      [],
    );
  });
} else if (group === "off") {
  await choose(false, false);
  await test("both off: tags stay, and no plug-in is claimed", async () => {
    await untouched("embed");
    await untouched("detect");
    assert.equal(await page.evaluate(() => document.body.innerText.trim()), "no Flash");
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

  await choose(true, true);
  await test("both on: Flash tags and Ruffle", async () => {
    await plays("embed");
    await plays("ruffle-tag");
    await plays("ruffle-api");
  });
} else if (group === "sockets") {
  // A game server, by TCP: "pong" for a "ping".
  const RELAY = 8341;
  const clients = new Set<Socket>();
  const received: string[] = [];
  createServer((client) => {
    clients.add(client);
    client.on("error", () => {}).on("close", () => clients.delete(client));
    client.on("data", (bytes) => {
      received.push(bytes.toString("latin1"));
      client.write("pong\0");
    });
  }).listen(8340, "127.0.0.1");
  /** A relay as apps/relay's, for the game server's two names alone. */
  const relayAt = async (port: number) => {
    const games = new Map<Peer, Socket>();
    const relay = await webSocketServer(
      {
        refuse: ({ url }) =>
          /^\/(game\.test|127\.0\.0\.1)\/8340$/.test(url ?? "") ? undefined : 403,
        open(peer) {
          const game = connect(8340, "127.0.0.1");
          games.set(peer, game);
          game.on("error", () => {}).on("data", (bytes) => peer.send(new Uint8Array(bytes)));
        },
        message: (peer, data) => games.get(peer)?.write(data),
        close: (peer) => games.get(peer)?.destroy(),
      },
      undefined,
      { port },
    );
    relay.server.removeAllListeners("request");
    relay.server.on("request", (_request, response) => response.end('{"relay":"swf2es"}'));
    return relay;
  };
  await relayAt(RELAY);

  const template = `ws://localhost:${RELAY}/{host}/{port}`;
  const prompts = async () => context.pages().filter((p) => p.url().includes("/src/prompt/"));
  const answer = async (button: string) => {
    const prompt = await until("the question", async () => (await prompts())[0]);
    const shown = await prompt.locator("dl").innerText();
    await prompt.waitForSelector(`${button}:enabled`);
    await prompt.click(button).catch(() => {}); // it closes under the click
    await until("the question to close", async () => (await prompts()).length === 0);
    return shown;
  };
  const got = () => requests.some((r) => r.path === "/got.swf");
  const nothing = async () => {
    await sleep(2000);
    assert.equal((await prompts()).length, 0, "it asked");
    assert.equal(clients.size, 0, "it connected");
    assert.equal(got(), false);
  };
  /** Fills in the popup's form, presses `button` and gives what it says. */
  const settings = async (values: Record<string, string>, button: string) => {
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/src/popup/index.html`);
    await sleep(200);
    await popup.evaluate(() => {
      for (const details of document.querySelectorAll("details")) {
        details.open = true;
      }
    });
    for (const [name, value] of Object.entries(values)) {
      await popup.locator(`[name=${name}]`).fill(value);
    }

    await popup.click(button);
    const said = await until("an answer", () =>
      popup.locator("output").evaluate((o) => (o.textContent === "Trying…" ? "" : o.textContent)),
    );
    if (process.env.SHOTS) {
      await popup.setViewportSize({ width: 320, height: 640 });
      await popup.screenshot({ path: `${process.env.SHOTS}/popup-relay.png` });
    }

    await popup.close();
    await page.bringToFront();
    return said;
  };

  await test("no relay: no socket, and no question", async () => {
    await open("socket-game");
    await until("the movie", state);
    await nothing();
  });
  await test("the user's own relay is found, without any setting", async () => {
    const own = await relayAt(8342);
    await open("socket-game");
    await answer("#allow");
    await until("the server's answer in the game", got);
    assert.match(await settings({ server: "game.test:8340" }, "#test"), /took the connection/);
    await open("none");
    await until("the connections to end", () => clients.size === 0);
    await own.close();
    assert.match(await settings({ server: "game.test:8340" }, "#test"), /No relay is running/);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/src/popup/index.html`);
    await popup.click("summary");
    await popup.waitForSelector("li button");
    await until("the relay's state", () =>
      popup.locator("#own").evaluate((o) => o.textContent?.includes("not running")),
    );
    if (process.env.SHOTS) {
      await popup.setViewportSize({ width: 352, height: 420 });
      await popup.screenshot({ path: `${process.env.SHOTS}/popup-own.png` });
    }

    await popup.click("li button"); // Forget
    await popup.waitForFunction(() => document.querySelector("section")?.hidden);
    await popup.close();
    await page.bringToFront();
  });
  await test("the popup refuses a relay that would not do", async () => {
    const save = (relay: string, rules = "") => settings({ relay, rules }, "[type=submit]");
    assert.match(await save("http://a.example/{host}/{port}"), /starts with wss/);
    assert.match(await save("ws://a.example/{host}/{port}"), /not encrypted/);
    assert.match(await save("wss://a.example/"), /Put \{host\}/);
    assert.match(await save("wss://{host}/{port}"), /after the relay/);
    assert.match(await save("", "game.test"), /write the game server/);
  });
  await test("the popup tries a relay", async () => {
    const tried = (server: string) => settings({ relay: template, server }, "#test");
    assert.match(await tried("game.test:8340"), /took the connection/);
    assert.match(await tried("other.test:8340"), /refused this server/);
    await until("its connection to end", () => clients.size === 0);
  });
  await test("saves a relay", async () =>
    assert.match(await settings({ relay: template }, "[type=submit]"), /^Saved/));
  await test("a game asks, then talks to its server", async () => {
    received.length = 0;
    await open("socket-game");
    const prompt = await until("the question", async () => (await prompts())[0]);
    await prompt.waitForSelector("#allow:enabled");
    if (process.env.SHOTS) {
      await prompt.screenshot({ path: `${process.env.SHOTS}/prompt.png` });
    }

    assert.equal(clients.size, 0, "it connected before the answer");
    const shown = await answer("#allow");
    assert.ok(
      shown.includes(`http://page.test:${PORT}`) && shown.includes("game.test:8340"),
      shown,
    );
    await until("the server's answer in the game", got);
    assert.deepEqual(received, ["ping\0"]);
  });
  await test("its socket closes with its page", async () => {
    assert.equal(clients.size, 1);
    await open("none");
    await until("the connection to end", () => clients.size === 0);
  });
  await test("it is not asked again", async () => {
    await open("socket-game");
    await until("the server's answer in the game", got);
    assert.equal((await prompts()).length, 0);
    await open("none");
    await until("the connection to end", () => clients.size === 0);
  });
  await test("a server the user blocks is not reached, then or later", async () => {
    await open("socket-other");
    await answer("#block");
    await nothing();
    await open("socket-other");
    await nothing();
  });
  await test("a local server needs a rule that names it", async () => {
    await open("socket-local");
    await nothing();
    await settings({ relay: template, rules: `127.0.0.1 ${template}` }, "[type=submit]");
    await open("socket-local");
    await answer("#allow");
    await until("the server's answer in the game", got);
  });
}

await context.close();
close();
process.exit(failed ? 1 : 0);
