import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type RelayOptions, startRelay } from "../../apps/relay/src/relay.ts";

/** The relay as apps/relay/build.ts makes it. */
const BUILT = fileURLToPath(new URL("../../apps/relay/dist/cli.js", import.meta.url));
const EXTENSION = "abcdefghijklmnopabcdefghijklmnop";
const ORIGIN = `chrome-extension://${EXTENSION}`;

/** A TCP server that sends back what it gets, and who is connected to it. */
async function echo(t: TestContext) {
  const clients = new Set<Socket>();
  const server = createServer((client) => {
    clients.add(client);
    client.on("error", () => {}).on("close", () => clients.delete(client));
    client.on("data", (bytes) => client.write(bytes));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const client of clients) {
      client.destroy();
    }

    server.close();
  });
  return { port: (server.address() as AddressInfo).port, clients };
}

async function relay(t: TestContext, options: Partial<RelayOptions> = {}) {
  const lines: string[] = [];
  const { server, stop } = startRelay({
    port: 0,
    extensions: [EXTENSION],
    lookup: async () => "127.0.0.1",
    log: (line) => lines.push(line),
    ...options,
  });
  await once(server, "listening");
  t.after(stop);
  return { port: (server.address() as AddressInfo).port, lines, server, stop };
}

/** The status a WebSocket handshake for `path` is answered with, 101 if it is taken. */
function handshake(
  port: number,
  path: string,
  origin: string | null = ORIGIN,
  key = "dGhlIHNhbXBsZSBub25jZQ==",
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      port,
      path,
      host: "127.0.0.1",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": key,
        ...(origin !== null && { origin }),
      },
    });
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? 0);
    });
    request.on("response", (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on("error", reject);
    request.end();
  });
}

async function until(what: string, check: () => boolean): Promise<void> {
  for (const end = Date.now() + 5000; !check(); ) {
    assert.ok(Date.now() < end, `waited in vain for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("bytes go both ways as they are, and each end's close reaches the other", async (t) => {
  const game = await echo(t);
  const { port } = await relay(t, { allow: ["game.test"] });
  const connect = async () => {
    // Node's own WebSocket takes headers, which the standard's does not.
    const options = { headers: { origin: ORIGIN } } as unknown as string[];
    const socket = new WebSocket(`ws://127.0.0.1:${port}/game.test/${game.port}`, options);
    socket.binaryType = "arraybuffer";
    await once(socket, "open");
    return socket;
  };

  const sent = Uint8Array.from({ length: 100_000 }, (_, i) => i % 251);
  const socket = await connect();
  const got: number[] = [];
  socket.onmessage = ({ data }) => got.push(...new Uint8Array(data as ArrayBuffer));
  socket.send(sent);
  await until("the echo", () => got.length >= sent.length);
  assert.deepEqual(Uint8Array.from(got), sent);

  socket.close();
  await until("the server's end to close", () => game.clients.size === 0);

  const other = await connect();
  const closed = once(other, "close");
  await until("the connection", () => game.clients.size === 1);
  for (const client of game.clients) {
    client.end();
  }

  await closed;
});

test("what one end sent before it closed reaches the other whole, however slowly it reads", async (t) => {
  const sent = Buffer.alloc(
    12 * 1024 * 1024,
    Uint8Array.from({ length: 251 }, (_, i) => i),
  );
  const same = (got: Uint8Array[]) => Buffer.concat(got).equals(sent);
  const open = async (server: Server) => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const { port } = await relay(t, { allow: ["game.test"] });
    const path = `/game.test/${(server.address() as AddressInfo).port}`;
    const options = { headers: { origin: ORIGIN } } as unknown as string[];
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, options);
    socket.binaryType = "arraybuffer";
    return socket;
  };

  const atServer: Buffer[] = [];
  let ended = false;
  const slow = createServer({ pauseOnConnect: true }, (client) => {
    client.on("error", () => {}).on("data", (bytes) => atServer.push(bytes));
    client.on("close", () => {
      ended = true;
    });
    setTimeout(() => client.resume(), 500);
  });
  const sender = await open(slow);
  await once(sender, "open");
  // In one message, which the relay holds whole as the game is gone.
  sender.send(sent);
  sender.close();
  await until("the server's end to close", () => ended);
  assert.equal(same(atServer), true, `${Buffer.concat(atServer).length} of ${sent.length} bytes`);

  const atGame: Uint8Array[] = [];
  const receiver = await open(createServer((client) => client.on("error", () => {}).end(sent)));
  receiver.onmessage = ({ data }) => atGame.push(new Uint8Array(data as ArrayBuffer));
  await once(receiver, "close");
  assert.equal(same(atGame), true, `${Buffer.concat(atGame).length} of ${sent.length} bytes`);
});

test("only the extension is answered", async (t) => {
  const game = await echo(t);
  const { port } = await relay(t, { allow: ["game.test"] });
  const path = `/game.test/${game.port}`;
  assert.equal(await handshake(port, path), 101);
  for (const origin of [
    null,
    "null",
    "https://example.com",
    "http://localhost:8390",
    "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    `${ORIGIN}.example.com`,
  ]) {
    assert.equal(await handshake(port, path, origin), 403, String(origin));
  }

  const own = await relay(t, { allow: ["game.test"], extensions: ["another"] });
  assert.equal(await handshake(own.port, path, "chrome-extension://another"), 101);
  assert.equal(await handshake(own.port, path), 403);
});

test("a local address is reached only by a name --allow gives", async (t) => {
  const game = await echo(t);
  const path = `/game.test/${game.port}`;
  const any = await relay(t);
  assert.equal(await handshake(any.port, path), 403);
  assert.match(any.lines.join(), /127\.0\.0\.1 is a local address/);

  // A pattern covers names whose addresses their owner may point anywhere.
  const wide = await relay(t, { allow: ["*.test"] });
  assert.equal(await handshake(wide.port, path), 403);

  const named = await relay(t, { allow: ["Game.test"] });
  assert.equal(await handshake(named.port, path), 101);
  assert.equal(await handshake(named.port, `/other.test/${game.port}`), 403);
});

test("--allow keeps it to those servers", async (t) => {
  // Public addresses kept for examples would hang; a refusal comes before any connection.
  const { port, lines } = await relay(t, {
    allow: ["*.example.com"],
    lookup: async (host) => {
      throw new Error(`looked up ${host}`);
    },
  });
  assert.equal(await handshake(port, "/game.example.com/80"), 502);
  assert.equal(await handshake(port, "/example.com/80"), 502);
  assert.equal(await handshake(port, "/badexample.com/80"), 403);
  assert.equal(await handshake(port, "/example.com.evil.test/80"), 403);
  assert.deepEqual(
    lines.filter((line) => line.includes("looked up")).length,
    2,
    "no name is looked up that may not be reached",
  );
});

test("addresses that are none, a server that is not there, and the token", async (t) => {
  const { port } = await relay(t, { allow: ["game.test"] });
  for (const path of ["/", "/game.test", "/game.test/0", "/game.test/65536", "/game.test/8x"]) {
    assert.equal(await handshake(port, path), 400, path);
  }

  const game = await echo(t);
  const gone = createServer().listen(0, "127.0.0.1");
  await once(gone, "listening");
  const free = (gone.address() as AddressInfo).port;
  gone.close();
  await once(gone, "close");
  assert.equal(await handshake(port, `/game.test/${free}`), 502);

  const secret = await relay(t, { allow: ["game.test"], token: "s3cret" });
  assert.equal(await handshake(secret.port, `/game.test/${game.port}`), 403);
  assert.equal(await handshake(secret.port, `/game.test/${game.port}?token=s3cret`), 101);
  assert.ok(!secret.lines.join().includes("s3cret"), "the token is not logged");
});

test("a handshake that is none leaves no connection to the server", async (t) => {
  const game = await echo(t);
  const { port } = await relay(t, { allow: ["game.test"] });
  const path = `/game.test/${game.port}`;
  assert.equal(await handshake(port, path, ORIGIN, "no key"), 400);
  await until("the server's end to close", () => game.clients.size === 0);
});

test("it tells the extension that it is the relay, for whom and what it is kept to", async (t) => {
  const { port } = await relay(t, { allow: ["Game.test"] });
  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.deepEqual(await response.json(), {
    relay: "swf2es",
    extensions: [EXTENSION],
    allow: ["game.test"],
  });
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("the built file relays by itself, with nothing beside it", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "swf2es-relay-"));
  t.after(() => rm(folder, { recursive: true }));
  await copyFile(BUILT, join(folder, "relay.mjs"));
  const game = await echo(t);
  // A port that was free a moment ago.
  const free = await relay(t);
  free.stop();
  await once(free.server, "close");
  const args = ["--extension", EXTENSION, "--allow", "localhost", "--port", String(free.port)];
  const child = spawn(process.execPath, [join(folder, "relay.mjs"), ...args], { cwd: folder });
  t.after(() => child.kill());
  await once(child.stdout, "data");

  const options = { headers: { origin: ORIGIN } } as unknown as string[];
  const socket = new WebSocket(`ws://127.0.0.1:${free.port}/localhost/${game.port}`, options);
  socket.binaryType = "arraybuffer";
  await once(socket, "open");
  const sent = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
  socket.send(sent);
  const [{ data }] = await once(socket, "message");
  assert.deepEqual(new Uint8Array(data), sent);
  socket.close();
});

test("the command says when its port is taken, and what it does not know", async (t) => {
  const run = async (...args: string[]) => {
    const child = spawn(process.execPath, [BUILT, ...args]);
    t.after(() => child.kill());
    let output = "";
    child.stdout.on("data", (text) => {
      output += text;
    });
    child.stderr.on("data", (text) => {
      output += text;
    });
    const [code] = await once(child, "close");
    return { code, output };
  };
  const { port } = await relay(t);
  const [taken, unknown, noPort, noExtension, badExtension, help] = await Promise.all([
    run("--extension", EXTENSION, "--port", String(port)),
    run("--what"),
    run("--extension", EXTENSION, "--port", "x"),
    run(),
    run("--extension", "swf2es"),
    run("--help"),
  ]);
  assert.equal(taken.code, 1);
  assert.match(taken.output, /is taken/);
  assert.equal(unknown.code, 1);
  assert.match(unknown.output, /--allow <host>/);
  assert.equal(noPort.code, 1);
  assert.match(noPort.output, /"x" is not a port/);
  assert.equal(noExtension.code, 1);
  assert.match(noExtension.output, /Which extension/);
  assert.equal(badExtension.code, 1);
  assert.match(badExtension.output, /"swf2es" is not an extension's id/);
  assert.equal(help.code, 0);
});
