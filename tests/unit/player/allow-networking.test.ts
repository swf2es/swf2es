// What a page's allowNetworking leaves a SWF, as Flash Player 32 has it
// (Ruffle's allow_networking and local_connection_allow_networking): AS3's
// calls throw, AVM1's give false or null without an error.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import type { AllowNetworking, FetchRequest } from "../../../packages/player/dist/hosts.js";
import { playerNatives } from "../../../packages/player/dist/playerglobal/index.js";
import { Scripting } from "../../../packages/player/dist/scripting.js";
import { libraryAbcs } from "../../player/libraries.ts";
import { play, take } from "./avm1/network.ts";

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);
const libraries = libraryAbcs(
  fileURLToPath(new URL("../../out/player-allow-networking/", import.meta.url)),
);

/** What each AS3 call throws under `allowNetworking`, by its name; null for nothing. */
async function thrown(
  allowNetworking: AllowNetworking,
  air = false,
): Promise<Record<string, string | null>> {
  const s = new Scripting(await createCodegen(wasm), {
    url: "http://a.test/m.swf",
    debugger: true,
    navigate: null,
    allowNetworking,
    air,
    warn: () => {},
  });
  await s.loadLibraries(libraries);
  const { rt } = s;
  const make = (name: string, ...args: avm2.Value[]) => rt.construct(rt.classNamed(name), ...args);
  const call = (o: avm2.Value, name: string, ...args: avm2.Value[]) =>
    rt.callProperty(o, rt.publicName(name), ...args);
  // Package-level functions and private natives, by the names their ABC's methods bind.
  const natives = playerNatives(s);
  const top = (name: string, ...args: avm2.Value[]) => natives[name](rt).call(null, ...args);
  const request = make("flash.net::URLRequest", "x.txt");
  const calls: Record<string, () => unknown> = {
    navigateToURL: () => top("flash.net::navigateToURL", request, "_blank"),
    fscommand: () => top("flash.system::FSCommandHost._fscommand", "a", "b"),
    sendToURL: () => top("flash.net::sendToURL", request),
    URLLoader: () => make("flash.net::URLLoader", request),
    URLStream: () => call(make("flash.net::URLStream"), "load", request),
    Loader: () => call(make("flash.display::Loader"), "load", request),
    Sound: () => make("flash.media::Sound", request),
    "Sound without a request": () => call(make("flash.media::Sound"), "load", null),
    Socket: () => make("flash.net::Socket", "a.test", 80),
    XMLSocket: () => make("flash.net::XMLSocket", "a.test", 80),
    "NetConnection of null": () => call(make("flash.net::NetConnection"), "connect", null),
    NetConnection: () => call(make("flash.net::NetConnection"), "connect", "http://a.test/"),
    SharedObject: () => call(rt.classNamed("flash.net::SharedObject"), "getLocal", "a"),
    "LocalConnection.send": () => call(make("flash.net::LocalConnection"), "send", null, "f"),
    "LocalConnection.connect": () => call(make("flash.net::LocalConnection"), "connect", "a:b"),
    "LocalConnection.connect of nothing": () =>
      call(make("flash.net::LocalConnection"), "connect", ""),
  };
  const found: Record<string, string | null> = {};
  for (const [name, run] of Object.entries(calls)) {
    try {
      run();
      found[name] = null;
    } catch (e) {
      found[name] = rt.toString(e as avm2.Value);
    }
  }

  s.destroy();
  return found;
}

const refused = (api: string, given: string) =>
  `SecurityError: Error #2146: Security sandbox violation: http://a.test/m.swf cannot call ${api} because the HTML/container parameter allowNetworking has the value ${given}.`;
const FSCOMMAND =
  "SecurityError: Error #2149: Security sandbox violation: http://a.test/m.swf cannot make fscommand calls to  (allowScriptAccess is always).";

test("AS3's calls throw #2146 and #2149 where allowNetworking refuses them", async () => {
  const open = await thrown("all");
  const internal = await thrown("internal");
  const none = await thrown("none");
  const nameless = "ArgumentError: Error #2085: Parameter connectionName must be non-empty string.";
  const page = {
    navigateToURL: refused("navigateToURL", "internal"),
    fscommand: FSCOMMAND,
  };
  assert.deepEqual(internal, { ...open, ...page });
  assert.deepEqual(none, {
    navigateToURL: refused("navigateToURL", "none"),
    fscommand: FSCOMMAND,
    sendToURL: refused("sendToURL", "none"),
    URLLoader: refused("URLStream.load", "none"),
    URLStream: refused("URLStream.load", "none"),
    Loader: refused("Loader.load", "none"),
    Sound: refused("Sound.load", "none"),
    "Sound without a request": null,
    Socket: refused("Socket.connect", "none"),
    XMLSocket: refused("Socket.connect", "none"),
    "NetConnection of null": null,
    NetConnection: refused("NetConnection.connect", "none"),
    SharedObject: refused("SharedObject.getLocal", "none"),
    "LocalConnection.send": refused("LocalConnection.send", "none"),
    "LocalConnection.connect": refused("LocalConnection.connect", "none"),
    "LocalConnection.connect of nothing": nameless,
  });
  assert.equal(open["LocalConnection.connect of nothing"], nameless);
  assert.equal(open.URLLoader, null);
});

test("AVM1's calls give false or null, and nothing reaches the page or the network", async () => {
  const source = `var socket = new XMLSocket(); var net = new NetConnection(); var local = new LocalConnection();
trace(socket.connect("a.test", 80) + " " + net.connect("http://a.test/") + " " + net.connect(null));
trace(local.connect("x") + " " + local.send("y", "f"));
trace(SharedObject.getLocal("a") + " " + SharedObject.getRemote("a", "b"));
trace(new LoadVars().load("vars.txt") + " " + new XML("<a/>").send("log.php"));
trace(System.security.loadPolicyFile("p.xml"));
getURL("page.html"); fscommand("quit"); new LoadVars().send("sent.php", "_blank");`;
  const run = async (allowNetworking?: AllowNetworking) => {
    const reached: string[] = [];
    const played = await play(source, {
      allowNetworking,
      fetch: async (request: FetchRequest) => {
        reached.push(`fetch ${request.url}`);
        return { bytes: null, status: 404, headers: [] };
      },
      socket: { connect: () => ({ send: () => {}, close: () => {} }) } as never,
      navigate: (url) => reached.push(`navigate ${url}`),
      fsCommand: (command) => reached.push(`fscommand ${command}`),
      loadPolicyFile: (url) => reached.push(`policy ${url}`),
    });
    return [take(played), reached.sort()];
  };

  const all = [
    ...["fetch file:///t/log.php", "fetch file:///t/vars.txt", "fscommand quit"],
    ...["navigate page.html", "navigate sent.php", "policy file:///t/p.xml"],
  ];
  const open = ["true true true", "true true", "[object Object] [object Object]"];
  assert.deepEqual(await run(), [[...open, "true true", "true"], all]);
  assert.deepEqual(await run("internal"), [
    [...open, "true true", "true"],
    ["fetch file:///t/vars.txt", "policy file:///t/p.xml"],
  ]);
  assert.deepEqual(await run("none"), [
    ["false false true", "false false", "null null", "true true", "true"],
    [],
  ]);
});
