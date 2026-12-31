// Fuzzes the loads of SWFs by a SWF: an AS3 movie whose Loaders load, at
// random, AS3 SWFs, AVM1 ones, some of which load more in their first
// frame, images and bytes that are neither, by URL and from bytes, into
// any domain, on the stage and off it, a second one over a first, unloaded
// and closed, from frames and from the listeners of others' events. The
// network answers in any order, in parts or at once, with a failure now
// and then, and now and then never. Whatever the order, each load that
// nothing cancelled and whose answer came must
//
//   - end in "complete", its content in its Loader and its first frame's
//     script run, if its bytes are a SWF or an image;
//   - end in "ioError" if they are not, or if it failed, and only then.
//
// The generator is seeded, so a run repeats exactly, but for the frames
// in which code compiled in real time is ready:
//
//   node tests/fuzz/loads.ts [programs, 600] [seed, 1]
//   (VERBOSE=1 prints each program and what it traced; with node's
//   --expose-gc garbage is collected now and then)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { createCodegen } from "../../packages/codegen/dist/index.js";
import type { FetchHost } from "../../packages/player/dist/hosts.js";
import { Player } from "../../packages/player/dist/player.js";
import { Scripting } from "../../packages/player/dist/scripting.js";
import { flashAssembler, script } from "../avm1-script.ts";
import { libraryAbcs } from "../player/libraries.ts";
import { compileScripts } from "../player/scripts.ts";
import * as w from "../swf-writer.ts";

const programCount = Number(process.argv[2] ?? 600);
const seed = Number(process.argv[3] ?? 1);
const VERBOSE = process.env.VERBOSE === "1";
/** Programs a player runs before the next takes its place. */
const SESSION = 60;
/** The Loaders a program names. */
const LOADERS = 5;
const NEVER = 0.03;
const FAILS = 0.05;

const out = fileURLToPath(new URL("out/loads/", import.meta.url));
const collect = (globalThis as { gc?: () => void }).gc;

/** mulberry32: a small generator whose sequence the seed fixes. */
function generator(start: number): () => number {
  let s = start >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = generator(seed);
const below = (n: number) => Math.floor(random() * n);
const chance = (p: number) => random() < p;
const pick = <T>(items: readonly T[]): T => items[below(items.length)];

// The movie runs a program of operations, one a frame or one as an event
// of any load comes. Each load has a number, which it traces as it is
// asked for and as it ends; its Loader has a name, and a new Loader in its
// place another, by which what cancels a load is known.
const MAIN = `package {
  import flash.display.*;
  import flash.events.*;
  import flash.net.*;
  import flash.system.*;

  public class LoadsMain extends Sprite {
    private var _loaders:Array = [];
    private var _names:Array = [];
    private var _numbers:Object = {};
    private var _made:int = 0;
    private var _frames:Array = [];
    private var _events:Object = {};

    public function LoadsMain() {
      for (var i:int = 0; i < ${LOADERS}; i++) {
        make(i, i < 3);
      }
      addEventListener(Event.ENTER_FRAME, function(e:Event):void {
        if (_frames.length) {
          run(_frames.shift());
        }
      });
    }

    public function program(text:String):void {
      _frames = [];
      _events = {};
      for each (var line:String in text.split("\\n")) {
        const at:int = line.indexOf(" ");
        const when:String = line.substr(0, at);
        const operation:String = line.substr(at + 1);
        if (when == "frame") {
          _frames.push(operation);
        } else {
          (_events[when] ||= []).push(operation);
        }
      }
    }

    private function make(i:int, shown:Boolean):void {
      const loader:Loader = new Loader();
      const name:String = "loader" + (_made++);
      _loaders[i] = loader;
      _names[i] = name;
      listen(loader, name);
      if (shown) {
        addChild(loader);
      }
    }

    private function listen(loader:Loader, name:String):void {
      for each (var type:String in ["open", "init", "complete", "ioError"]) {
        loader.contentLoaderInfo.addEventListener(type, function(e:Event):void {
          const full:Boolean = loader.numChildren == 1 && loader.content != null;
          trace(e.type, _numbers[name], full ? "full" : "empty");
          came(e.type);
        });
      }
    }

    private function came(type:String):void {
      if (_events[type] && _events[type].length) {
        run(_events[type].shift());
      }
    }

    private function context(domain:String, number:String):LoaderContext {
      const current:ApplicationDomain = ApplicationDomain.currentDomain;
      const context:LoaderContext = new LoaderContext();
      if (domain == "current") {
        context.applicationDomain = current;
      } else if (domain == "child") {
        context.applicationDomain = new ApplicationDomain(current);
      } else if (domain == "alone") {
        context.applicationDomain = new ApplicationDomain(null);
      }
      if (number) {
        context.parameters = {n: number};
      }
      context.allowCodeImport = true;
      return context;
    }

    private function ask(name:String, number:String):void {
      trace("ask", number, name);
      _numbers[name] = number;
    }

    private function run(operation:String):void {
      const words:Array = operation.split(" ");
      const i:int = int(words[1]);
      const number:String = words[2];
      var loader:Loader = _loaders[i];
      var name:String = _names[i];
      switch (words[0]) {
        case "load":
          ask(name, number);
          loader.load(new URLRequest(words[3] + "?n=" + number), context(words[4], null));
          break;
        case "dropped":
          // A Loader nothing holds but its own listeners.
          loader = new Loader();
          name = "dropped" + number;
          listen(loader, name);
          ask(name, number);
          loader.load(new URLRequest(words[3] + "?n=" + number), context(words[4], null));
          break;
        case "bytes":
          const bytes:URLLoader = new URLLoader();
          bytes.dataFormat = URLLoaderDataFormat.BINARY;
          bytes.addEventListener(Event.COMPLETE, function(e:Event):void {
            ask(name, number);
            loader.loadBytes(bytes.data, context(words[4], number));
          });
          bytes.addEventListener(IOErrorEvent.IO_ERROR, function(e:Event):void {});
          bytes.load(new URLRequest(words[3] + "?n=" + number));
          break;
        case "unload":
          trace("cancel", name);
          loader.unload();
          break;
        case "stop":
          trace("cancel", name);
          loader.unloadAndStop(true);
          break;
        case "close":
          trace("cancel", name);
          loader.close();
          break;
        case "show":
          addChild(loader);
          break;
        case "hide":
          if (loader.parent) {
            removeChild(loader);
          }
          break;
        case "fresh":
          if (loader.parent) {
            removeChild(loader);
          }
          make(i, number == "1");
          break;
      }
    }
  }
}`;

const kid = (name: string) => `package {
  import flash.display.MovieClip;

  public class ${name} extends MovieClip {
    public function ${name}() {
      trace("ran", loaderInfo.parameters.n);
    }
  }
}`;

const abcs = compileScripts(
  [
    { name: "LoadsMain", source: MAIN },
    { name: "LoadedA", source: kid("LoadedA") },
    { name: "LoadedB", source: kid("LoadedB") },
  ],
  out,
);

const size = { width: 50, height: 50, frameRate: 25 };

function as3(name: string, frameCount = 1): Uint8Array {
  return w.swf({
    ...size,
    version: 11,
    frameCount,
    tags: [
      w.fileAttributes(true),
      w.doAbc(abcs.get(name) as Uint8Array, name),
      w.symbolClass([[0, name]]),
      ...Array.from({ length: frameCount }, () => w.showFrame()),
      w.end(),
    ],
  });
}

function avm1(version: number, source = "", defined: Uint8Array[] = []): Uint8Array {
  const code = script(`trace("ran " + this.n);\n${source}`, version)(flashAssembler());

  return w.swf({
    ...size,
    version,
    frameCount: 1,
    tags: [...defined, w.doAction([...code.end().bytes()]), w.showFrame(), w.end()],
  });
}

function compressed(swf: Uint8Array): Uint8Array {
  const body = deflateSync(swf.subarray(8));
  const file = new Uint8Array(8 + body.length);
  file.set(swf.subarray(0, 8));
  file[0] = 0x43; // "CWS"
  file.set(body, 8);

  return file;
}

const image = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../player/images/${name}`, import.meta.url)));
const jpegTag = w.tag(21, new Uint8Array([1, 0, ...image("j.jpg")]));
/** A tag no player reads, which makes a SWF one that comes in many parts. */
const padding = w.tag(
  777,
  new Uint8Array(100_000).map((_, i) => (i * 7) ^ (i >> 8)),
  true,
);

const files = new Map<string, Uint8Array>([
  ["a.swf", as3("LoadedA")],
  ["b.swf", compressed(as3("LoadedB", 2))],
  ["old.swf", avm1(8)],
  ["old6.swf", avm1(6, "", [jpegTag])],
  ["large.swf", compressed(avm1(8, "", [padding]))],
  [
    "loads.swf",
    avm1(
      8,
      `this.createEmptyMovieClip("a", 1);
      this.a.loadMovie("old.swf?n=in" + this.n);
      this.createEmptyMovieClip("b", 2);
      this.loader = new MovieClipLoader();
      this.loader.loadClip("old6.swf?n=by" + this.n, this.b);`,
    ),
  ],
  ["j.jpg", image("j.jpg")],
  ["p.png", image("p.png")],
  ["page.html", new TextEncoder().encode("<html>busy</html>")],
  ["empty.swf", new Uint8Array(0)],
]);
const names = [...files.keys()];
const isContent = (name: string) => name !== "page.html" && name !== "empty.swf";
/** AVM1 content has no parameters from a LoaderContext's, so it cannot tell which load of bytes it is. */
const tellsItRan = (operation: string) =>
  /^(load|dropped) .*\.swf/.test(operation) || /^bytes .* [ab]\.swf/.test(operation);

const wasm = await WebAssembly.compile(
  readFileSync(new URL("../../packages/codegen/dist/codegen.wasm", import.meta.url)),
);
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

const sum = { asked: 0, complete: 0, failed: 0, cancelled: 0, inner: 0, unanswered: 0 };

/** A player, its network, and what it traced. */
async function session() {
  const lines: string[] = [];
  /** The answers under way, each its steps still to come. */
  const network: (() => void)[][] = [];
  const failed = new Set<string>();
  const unanswered = new Set<string>();

  const fetch: FetchHost = ({ url }, signal, progress) =>
    new Promise((resolve, reject) => {
      const { pathname, searchParams } = new URL(url);
      const number = searchParams.get("n") as string;
      const bytes = (files.get(pathname.slice(1)) as Uint8Array).slice();
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      if (chance(NEVER)) {
        unanswered.add(number);
        return;
      }

      if (chance(FAILS)) {
        failed.add(number);
        network.push([
          chance(0.5)
            ? () => reject(new TypeError("Failed to fetch"))
            : () => resolve({ bytes: null, status: 503, headers: [] }),
        ]);
        return;
      }

      const steps: (() => void)[] = [];
      if (progress && chance(0.7)) {
        const total = chance(0.5) ? bytes.length : 0;
        steps.push(() => progress.open({ status: 200, headers: [] }, total));
        for (let at = 0; at < bytes.length; ) {
          const part = bytes.slice(at, at + 1 + below(bytes.length));
          steps.push(() => progress.data(part));
          at += part.length;
        }
      }

      steps.push(() => resolve({ bytes, status: 200, headers: [] }));
      network.push(steps);
    });

  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    warn: () => {},
    onUncaught: (error) => lines.push(`uncaught ${error}`),
    realTime: null,
    audio: null,
    url: "http://example.test/main.swf",
    fetch,
    decodeImage: async () => {
      if (chance(0.3)) {
        await new Promise<void>((resolve) => network.push([resolve]));
      }

      return { width: 2, height: 1, rgba: new Uint8Array(8).fill(255) };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(as3("LoadsMain"), scripting);
  await player.start();

  return {
    lines,
    network,
    failed,
    unanswered,
    destroy: () => player.destroy(),
    program(text: string) {
      const { rt } = scripting;
      rt.callProperty(player.root.object, rt.publicName("program"), text);
    },
    /** A frame, after up to `answers` steps of the answers under way. */
    async frame(answers: number) {
      for (let i = 0; i < answers && network.length > 0; i++) {
        const at = chance(0.5) ? 0 : below(network.length);
        const steps = network[at];
        for (let n = 1 + below(steps.length); n > 0; n--) {
          (steps.shift() as () => void)();
        }

        if (steps.length === 0) {
          network.splice(at, 1);
        }

        if (chance(0.5)) {
          await turn();
        }
      }

      if (collect && chance(0.02)) {
        collect();
      }

      await turn();
      player.tick();
    },
  };
}

let numbers = 0;

function operation(): string {
  const loader = below(LOADERS);
  const n = below(100);
  if (n < 75) {
    const kind = n < 45 ? "load" : n < 62 ? "bytes" : "dropped";
    const domain = pick(["none", "none", "current", "child", "alone"]);
    return `${kind} ${loader} ${numbers++} ${pick(names)} ${domain}`;
  }

  return n < 97
    ? `${pick(["unload", "stop", "close", "show", "hide"])} ${loader}`
    : `fresh ${loader} ${below(2)}`;
}

type Session = Awaited<ReturnType<typeof session>>;

/** The loads of `program` that `lines` leave without the end they must have, each with why. */
function wrong(program: string[], lines: string[], { failed, unanswered }: Session): string[] {
  const found = lines.filter((line) => line.startsWith("uncaught "));
  for (const [at, line] of lines.entries()) {
    const [word, number, loader] = line.split(" ");
    if (word !== "ask") {
      continue;
    }

    sum.asked++;
    // Of a load of bytes, it is the URLLoader's answer that never came: that load is not asked.
    if (unanswered.has(number)) {
      sum.unanswered++;
      continue;
    }

    const rest = lines.slice(at + 1);
    const asked = program.find((line) => line.split(" ")[3] === number) as string;
    const [, kind, , , file] = asked.split(" ");
    const end = rest.find((line) => line.startsWith(`complete ${number} `));
    const error = rest.some((line) => line.startsWith(`ioError ${number} `));
    const good = isContent(file) && (kind === "bytes" || !failed.has(number));
    if (end !== undefined) {
      sum.complete++;
      if (!good) {
        found.push(`${asked}: complete, of no content`);
      } else if (!end.endsWith("full")) {
        found.push(`${asked}: complete with nothing in its Loader`);
      } else if (
        tellsItRan(asked.slice(asked.indexOf(" ") + 1)) &&
        !lines.includes(`ran ${number}`)
      ) {
        found.push(`${asked}: complete, its first frame not run`);
      }
    } else if (error) {
      sum.failed++;
      if (good) {
        found.push(`${asked}: ioError, though its answer came whole`);
      }
    } else if (
      rest.some(
        (line) =>
          line === `cancel ${loader}` || (line.startsWith("ask ") && line.endsWith(` ${loader}`)),
      )
    ) {
      sum.cancelled++;
    } else {
      found.push(`${asked}: told of nothing`);
    }

    // What an AVM1 SWF loads in its first frame, while its Loader keeps it.
    if (file !== "loads.swf" || kind === "bytes" || end === undefined) {
      continue;
    }

    const kept = !rest.some(
      (line) =>
        line === `cancel ${loader}` || (line.startsWith("ask ") && line.endsWith(` ${loader}`)),
    );
    for (const inner of [`in${number}`, `by${number}`]) {
      if (!kept || failed.has(inner) || unanswered.has(inner)) {
        continue;
      }

      sum.inner++;
      if (!lines.includes(`ran ${inner}`)) {
        found.push(`${asked}: ${inner}, which it loads, did not run`);
      }
    }
  }

  return found;
}

const start = performance.now();
let bad = 0;
let current: Session | null = null;
for (let i = 0; i < programCount && bad < 5; i++) {
  if (i % SESSION === 0) {
    current?.destroy();
    current = await session();
  }

  const played = current as Session;
  const from = played.lines.length;
  const program = Array.from({ length: 1 + below(12) }, () => {
    const when = chance(0.65) ? "frame" : pick(["open", "init", "complete", "ioError"]);
    return `${when} ${operation()}`;
  });
  played.program(program.join("\n"));
  for (let frame = 0; frame < 12; frame++) {
    await played.frame(pick([0, 1, 2, 4]));
  }

  // Every answer there is given, and what a program still loads then has
  // compiled, in real time, once a second of frames brings nothing more.
  let lines = played.lines.slice(from);
  let found: string[] = [];
  let quiet = 0;
  for (let waited = 0; quiet < 8 || (found.length > 0 && waited < 300); waited++) {
    const before = played.lines.length;
    await played.frame(8);
    quiet = played.network.length > 0 || played.lines.length > before ? 0 : quiet + 1;
    if (quiet >= 8) {
      lines = played.lines.slice(from);
      const counted = { ...sum };
      found = wrong(program, lines, played);
      if (found.length > 0 && waited < 299) {
        Object.assign(sum, counted);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
  }

  if (found.length > 0) {
    bad++;
    console.log(`program ${i} of seed ${seed}:\n  ${found.join("\n  ")}`);
  }

  if (VERBOSE || found.length > 0) {
    console.log(`${program.join("\n")}\n  > ${lines.join("\n  > ")}`);
  }
}

current?.destroy();
const seconds = ((performance.now() - start) / 1000).toFixed(1);
const { asked, complete, failed, cancelled, inner, unanswered } = sum;
console.log(
  `${programCount} programs in ${seconds} s: ${asked} loads, ${complete} complete, ${failed} failed, ${cancelled} cancelled, ${unanswered} never answered, and ${inner} by loaded SWFs`,
);
if (bad > 0) {
  console.log(`${bad} programs with a load lost`);
  process.exitCode = 1;
}
