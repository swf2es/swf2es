// What a Loader loads and when it comes: a SWF from a URL or from bytes, its
// LoaderInfo's events and parameters, the frame its content comes in, and
// the frames that wait for it. Of the files beside it, load-progress.test.ts
// has a response told in pieces, requests.test.ts what no Loader asks for,
// load-images.test.ts images, avm1-loads.test.ts AVM1 SWFs, and
// evicted-domains.test.ts what is linked after the compiler let go of it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCodegen } from "@swf2es/codegen";
import type { avm2 } from "@swf2es/runtime";
import { containerEngine } from "../../../../oracle/oracle.ts";
import type { Container, MovieClip } from "../../../../packages/player/dist/display/display.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare, innerSwf } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import * as w from "../../../swf-writer.ts";
import { heldLoading } from "./held-loading.ts";
import { loadsSwfs } from "./name-order.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-loads/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

test("the main SWF delivers final progress after its first frame subscribes", {
  skip,
}, async (t) => {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const swf = bare(compiler(out)("MainLoadProgress"), 2, "MainLoadProgress");
  const player = new Player(swf, scripting);
  t.after(() => player.destroy());
  await player.start();

  // AIR with this fixture streamed over HTTP, with trailing binary data keeping the load
  // open after frame 1: its final progress follows INIT and may run a goto before COMPLETE.
  assert.deepEqual(lines, [
    "frame 1",
    "init 1",
    "progress 1 true true true true",
    "frame 2",
    "complete 2",
  ]);
  assert.equal(player.root.currentFrame, 2);
  assert.equal(player.root.playing, false);

  lines.length = 0;
  player.tick();
  player.tick();
  assert.deepEqual(lines, [], "the completed load reports progress only once");
});

test("loadBytes preserves progress before the loaded SWF subscribes", {
  skip,
}, async (t) => {
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const compile = compiler(out);
  const host = compile(
    "MainProgressHost",
    `package {
      import flash.display.Sprite;
      public class MainProgressHost extends Sprite {}
    }`,
  );
  const player = new Player(bare(host, 1, "MainProgressHost"), scripting);
  t.after(() => player.destroy());
  await player.start();

  const loader = scripting.rt.construct(scripting.rt.classNamed("flash.display::Loader"));
  player.root.addChildAt(loader.$display, 0);
  scripting.loads.requestLoad(loader, bare(compile("MainLoadProgress"), 2, "MainLoadProgress"));
  await scripting.settled();
  player.tick();
  player.tick();

  // The same fixture in AIR's loadBytes harness sees no late progress and stays stopped.
  assert.deepEqual(lines, ["frame 1", "init 1", "complete 1"]);
  const info = scripting.rt.getProperty(loader, scripting.rt.publicName("contentLoaderInfo"));
  const child = scripting.rt.getProperty(info, scripting.rt.publicName("content"));
  assert.equal((child.$display as MovieClip).currentFrame, 1);
  assert.equal((child.$display as MovieClip).playing, false);
});

test("an unloaded LoaderInfo reports its owner's URL before any load", { skip }, async () => {
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const rt = scripting.rt;
  const loader = rt.construct(rt.classNamed("flash.display::Loader"));
  const info = rt.getProperty(loader, rt.publicName("contentLoaderInfo"));

  assert.equal(rt.getProperty(info, rt.publicName("url")), null);
  assert.equal(rt.getProperty(info, rt.publicName("loaderURL")), "http://example.test/outer.swf");
});

test("loaderInfo.parameters: the main SWF's query and flashvars, a loaded SWF's query or context's", {
  skip,
}, async () => {
  const lines: string[] = [];
  const compile = compiler(out);
  const inner = bare(compile("ParametersInner"), 1, "ParametersInner");
  const fetches: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf?q=1&shared=query&x=a+b#shared=fragment",
    parameters: { shared: "flashvars", f: "v w" },
    fetch: async ({ url }) => {
      fetches.push(url);
      return { bytes: inner, status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compile("FlashVars"), 2, "FlashVars"), scripting);
  await player.start();

  // The flashvars override the query's names, as Ruffle's; the stage's and
  // the root's are the main SWF's. A context's parameters are told from
  // the call on.
  const main = "{f=v w,q=1,shared=flashvars,x=a b}";
  assert.deepEqual(lines.splice(0), [
    `main ${main} ${main} ${main}`,
    "query after {}",
    "given after {g=ctx}",
  ]);
  assert.deepEqual(fetches, [
    "http://example.test/inner.swf?k=1&k=2&t&=v&w=x=y+z&s=%E2%82%AC#k=3",
    "http://example.test/inner.swf?k=1",
  ]);

  // A URL's query comes with the SWF, at the second PROGRESS, as Flash's
  // (decoded, the last of a name kept, an empty name left out); the
  // context's parameters take its place. The contents' constructors see
  // the same, before the frame's script.
  await scripting.settled();
  player.tick();
  const query = "{k=2,s=€,t=,w=x=y z}";
  assert.deepEqual(lines.splice(0), [
    "query open {}",
    "query progress {}",
    `query progress ${query}`,
    "given open {g=ctx}",
    "given progress {g=ctx}",
    "given progress {g=ctx}",
    `loaded ${query.slice(1, -1)} ${query}`,
    "loaded g=ctx {g=ctx}",
    `query init ${query}`,
    "given init {g=ctx}",
  ]);
});

test("a Loader's load of a URL fetches through the host, and fails as one, in frames", {
  skip,
}, async () => {
  const lines: string[] = [];
  const codegen = await createCodegen(wasm);
  const compile = compiler(out);
  const inner = innerSwf(compile("Inner"));
  const nested = bare(compile("LoadsNested"), 2, "LoadsNested");
  const replacer = bare(compile("Replacer"), 1, "Replacer");
  const fetches: string[] = [];
  const aborted: string[] = [];
  const scripting = new Scripting(codegen, {
    print: (line) => lines.push(line),
    url: "http://example.test/outer.swf",
    fetch: async ({ url }, signal) => {
      fetches.push(url);
      signal.addEventListener("abort", () => aborted.push(url));
      if (url.endsWith("inner.swf") || url.endsWith("deep.swf")) {
        return { bytes: inner, status: 200, headers: [] };
      }

      if (url.endsWith("nested.swf")) {
        return { bytes: nested, status: 200, headers: [] };
      }

      if (url.endsWith("replacer.swf")) {
        return { bytes: replacer, status: 200, headers: [] };
      }

      throw new Error("404");
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(compile("LoadsUrl"), 6), scripting);
  await player.start();
  // The frame that asks sees nothing of the loads; the host is asked for the URLs resolved against the SWF's.
  assert.deepEqual(lines.splice(0), ["0 requested inner.swf", "1 requested missing.swf"]);
  assert.deepEqual(fetches, ["http://example.test/inner.swf", "http://example.test/missing.swf"]);

  // The next frame: the bytes that came are told as a URL load tells them,
  // OPEN and the progress, then the content comes as from loadBytes (the
  // loads case has Flash's trace of that); the fetch that failed is an
  // IO_ERROR worded as Flash's, in the order asked; the frame's scripts
  // follow, the content's first after its parent's; INIT and COMPLETE end
  // the frame.
  await scripting.settled();
  player.tick();
  const content = [
    "Inner made false false true true 1 true",
    "Inner added true false false false false true",
    "Inner added true false false true true true",
    "Inner addedToStage true true true true true true",
  ];
  assert.deepEqual(lines.splice(0), [
    "0 open - null false",
    `0 progress 0/${inner.length} null false`,
    `0 progress ${inner.length}/${inner.length} null false`,
    ...content,
    "1 ioError Error #2035: URL Not Found. URL: http://example.test/missing.swf null false",
    "2 requested inner.swf",
    "3 requested nested.swf",
    "4 requested inner.swf",
    "5 requested missing.swf",
    "inner frame 1 true true true true",
    "0 init - http://example.test/inner.swf true",
    "0 complete - http://example.test/inner.swf true",
  ]);
  // Closing a load and replacing one abort their fetches at once.
  assert.deepEqual(aborted, ["http://example.test/inner.swf", "http://example.test/missing.swf"]);
  const contentOf = (loader: number) => (player.root.children[loader] as Container).children[0];
  const first = contentOf(0);

  // The same SWF again, into a child domain of its own, as a Loader without
  // a context loads: its classes are its own, not the first load's, and it
  // plays on its own.
  // The closed load and the replaced one come to nothing; the replacement
  // loads. A loaded SWF's own load resolves against it.
  await scripting.settled();
  // Each load's bytes are told as they came, in the order they came, before
  // the contents that came of them, in the order asked.
  player.tick();
  assert.deepEqual(lines.splice(0), [
    "2 open - null false",
    `2 progress 0/${inner.length} null false`,
    `2 progress ${inner.length}/${inner.length} null false`,
    `3 open - null false`,
    `3 progress 0/${nested.length} null false`,
    `3 progress ${nested.length}/${nested.length} null false`,
    "5 open - null false",
    `5 progress 0/${inner.length} null false`,
    `5 progress ${inner.length}/${inner.length} null false`,
    ...content,
    ...content,
    "frame 3 1,0,1,1,0,1",
    `before reload true ${inner.length} 10`,
    "after reload true 0 0 true true",
    "6 requested inner.swf",
    "7 requested inner.swf",
    "inner frame 2",
    "inner frame 1 true true true true",
    "nested requested deep.swf",
    "inner frame 1 true true true true",
    "2 init - http://example.test/inner.swf true",
    "2 complete - http://example.test/inner.swf true",
    "3 init - http://example.test/nested.swf true",
    "3 complete - http://example.test/nested.swf true",
    "5 init - http://example.test/inner.swf true",
    "5 complete - http://example.test/inner.swf true",
  ]);
  assert.equal(fetches[fetches.length - 1], "http://example.test/deep.swf");
  const second = contentOf(2);
  assert.ok(first.object && second.object);
  assert.notEqual(first.object, second.object);
  assert.notEqual(Object.getPrototypeOf(second.object), Object.getPrototypeOf(first.object));

  // The reload: the first Loader's content went at the call, and the new
  // content comes as a first load's does; the one unloaded before its bytes
  // came stays empty. The nested SWF's content reports the nested SWF as its
  // loaderURL (the last field of addedToStage). The loaded clips' scripts
  // run in tree order, the reloaded one's first again.
  await scripting.settled();
  player.tick();
  assert.deepEqual(lines.splice(0), [
    "0 open - null false",
    `0 progress 0/${inner.length} null false`,
    `0 progress ${inner.length}/${inner.length} null false`,
    // A load replaced from its OPEN listener ends there: no progress, no content.
    "7 open - null false",
    "replaced from open true 0",
    ...content,
    ...content,
    // Loader 0's first content, let go of by the reload, plays on as an orphan: its scripts first.
    "inner frame 1 false true true false",
    "frame 4 1,0,1,1,0,1,0,0 1",
    // An unload asked for again from REMOVED finds no content: one REMOVED; this one stops the content.
    "unloaded from removed 1 0 true",
    "8 requested replacer.swf",
    "inner frame 1 true true true true",
    "inner frame 2",
    "inner frame 1 true true true true",
    "inner frame 2",
    "0 init - http://example.test/inner.swf true",
    "0 complete - http://example.test/inner.swf true",
  ]);
  assert.deepEqual(aborted.slice(2), ["http://example.test/inner.swf"]);

  // The replacement asked for from OPEN loads as any, and the replaced never
  // attached; the nested SWF's two frames loop, so it asks for its load again.
  await scripting.settled();
  player.tick();
  assert.deepEqual(lines.splice(0), [
    "7 open - null false",
    `7 progress 0/${nested.length} null false`,
    `7 progress ${nested.length}/${nested.length} null false`,
    // Content that replaces its own load from its constructor never attaches, and its scripts never run.
    "8 open - null false",
    `8 progress 0/${replacer.length} null false`,
    `8 progress ${replacer.length}/${replacer.length} null false`,
    "replaced from constructor true 0",
    // Loader 0's orphan plays on; loader 2's, stopped, is silent.
    "inner frame 2",
    "frame 5 1,0,0,1,0,1,0,1,0 LoadsNested",
    // From bytes, closing from the first PROGRESS: no second, no content.
    `9 progress 0/${inner.length}`,
    // The content replaced loads another from REMOVED; the replacement that asked is dropped for it.
    "loaded from removed",
    "inner frame 2",
    "nested requested deep.swf",
    "inner frame 2",
    // The replaced content, off the display list, still runs the script it had queued.
    "inner frame 1 false true true false",
    "nested requested deep.swf",
    "7 init - http://example.test/nested.swf true",
    "7 complete - http://example.test/nested.swf true",
  ]);

  // The load the constructor asked for instead comes as any, and with it
  // the loads the two nested SWFs asked for in frame 5, in the order asked.
  await scripting.settled();
  player.tick();
  assert.deepEqual(lines.splice(0), [
    "8 open - null false",
    `8 progress 0/${inner.length} null false`,
    `8 progress ${inner.length}/${inner.length} null false`,
    // The load asked for from REMOVED, the nested SWF, is loader 5's; the one that replaced it is not.
    "5 open - null false",
    `5 progress 0/${nested.length} null false`,
    `5 progress ${nested.length}/${nested.length} null false`,
    ...content,
    ...content,
    ...content,
    // The orphans, newest first: loader 5's replaced content, then loader 0's.
    "inner frame 2",
    "inner frame 1 false true true false",
    "frame 6 1,0,0,1,0,1,0,1,1,0 Inner LoadsNested",
    "inner frame 1 true true true true",
    "inner frame 1 true true true true",
    "inner frame 1 true true true true",
    "nested requested deep.swf",
    "inner frame 1 true true true true",
    "inner frame 1 true true true true",
    "8 init - http://example.test/inner.swf true",
    "8 complete - http://example.test/inner.swf true",
    "5 init - http://example.test/nested.swf true",
    "5 complete - http://example.test/nested.swf true",
  ]);
});

test("a loaded SWF's class is bound to its symbol as soon as a script can find it", {
  skip,
}, async () => {
  const lines: string[] = [];
  const compile = compiler(out);
  // A class bound to a sprite of three frames, in a SWF loaded into its
  // loader's own domain, as an application loads its parts into one
  // domain; and its loader.
  const shared = compile(
    "BoundFrames",
    `package {
  import flash.display.MovieClip;
  public class BoundFrames extends MovieClip {
    public function BoundFrames() { trace("loaded"); }
  }
  public class Frames extends MovieClip {}
}`,
  );
  const loads = compile(
    "LoadsShared",
    `package {
  import flash.display.Loader;
  import flash.display.MovieClip;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  import flash.system.LoaderContext;
  public class LoadsShared extends MovieClip {
    public function LoadsShared() {
      new Loader().load(new URLRequest("frames.swf"), new LoaderContext(false, ApplicationDomain.currentDomain));
    }
  }
}`,
  );
  const frames = w.swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 3, [w.showFrame(), w.showFrame(), w.showFrame(), w.end()]),
      w.doAbc(shared, "BoundFrames"),
      w.symbolClass([
        [0, "BoundFrames"],
        [1, "Frames"],
      ]),
      w.showFrame(),
      w.end(),
    ],
  });
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/outer.swf",
    fetch: async () => ({ bytes: frames, status: 200, headers: [] }),
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(loads, 2, "LoadsShared"), scripting);
  await player.start();

  // Linked, its frame not yet come, as its document class has not traced:
  // the class found then, as another SWF's load completing would find it,
  // makes the symbol's clip, all its frames, not an empty one.
  await scripting.settled();
  const cls = scripting.rt.classNamed("Frames", scripting.mainDomain);
  const made = scripting.rt.constructClass(cls, []) as avm2.AsObject;
  assert.equal((made.$display as MovieClip).totalFrames, 3);
  assert.deepEqual(lines, []);
});

test("LoaderInfo reports HTTP status between init and complete, and before an I/O error", {
  skip,
}, async () => {
  const compile = compiler(out);
  const inner = innerSwf(compile("Inner"));
  const scripting = new Scripting(await createCodegen(wasm), {
    print: () => {},
    url: "http://example.test/outer.swf",
    fetch: async ({ url }) =>
      url.endsWith("inner.swf")
        ? { bytes: inner, status: 200, headers: [] }
        : { bytes: null, status: 404, headers: [] },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  assert.equal(
    scripting.rt.toString(scripting.httpStatus(200)),
    '[HTTPStatusEvent type="httpStatus" bubbles=false cancelable=false eventPhase=2 status=200 redirected=false responseURL=null]',
  );
  const statusEvent = scripting.httpStatus(200);
  const responseURL = scripting.rt.publicName("responseURL");
  scripting.rt.setProperty(statusEvent, responseURL, "http://example.test/inner.swf");
  assert.equal(scripting.rt.getProperty(statusEvent, responseURL), "http://example.test/inner.swf");
  const root = compile(
    "StreamLoaderRoot",
    "package { import flash.display.Sprite; public class StreamLoaderRoot extends Sprite {} }",
  );
  const player = new Player(bare(root, 1, "StreamLoaderRoot"), scripting);
  await player.start();

  const loader = scripting.rt.construct(
    scripting.rt.classNamed("flash.display::Loader"),
  ) as avm2.AsObject;
  scripting.loads.requestLoadUrl(loader, "inner.swf");
  const events: string[] = [];
  const info = loader.$loaderInfo as avm2.AsObject;
  info.$listeners = new Map(
    ["open", "progress", "init", "httpStatus", "complete", "ioError"].map((type) => [
      type,
      [
        {
          fn: {
            $f: (event: avm2.AsObject) => {
              events.push(
                type === "httpStatus"
                  ? `${type}:${scripting.rt.getProperty(event, scripting.rt.publicName("status"))}`
                  : type,
              );
            },
          },
          capture: false,
          priority: 0,
        },
      ],
    ]),
  );

  await scripting.settled();
  player.tick();
  assert.deepEqual(events.splice(0), [
    "open",
    "progress",
    "progress",
    "init",
    "httpStatus:200",
    "complete",
  ]);

  scripting.loads.requestLoadUrl(loader, "missing.swf");
  await scripting.settled();
  player.tick();
  assert.deepEqual(events, ["httpStatus:404", "ioError"]);
});

test("a load from bytes comes in the next frame however long its code takes, the timers after it", {
  skip,
}, async () => {
  const held = await heldLoading(out);
  held.scripting.loads.requestLoad(held.loader, innerSwf(compiler(out)("Inner"), 1));
  // Timers set at the call that count on the content by then, as content may.
  held.arm(10);
  held.arm(1000);
  held.every(10);

  // Two seconds of the host's: no frame, and only the timers due by the
  // frame's slot, between frames, as Flash's before its parse.
  held.step(120);
  assert.deepEqual(
    held.lines.filter((line) => line !== "tick"),
    ["timeout 10"],
  );
  assert.ok(held.lines.filter((line) => line === "tick").length <= 3, held.lines.join(" | "));
  assert.equal(held.content(), null);

  held.release();
  await held.scripting.settled();
  held.lines.length = 0;
  held.step();
  assert.equal(held.lines[0], "frame");
  assert.ok(!held.lines.some((line) => line.startsWith("timeout") || line === "tick"));
  assert.ok(held.content());

  // The time held counts: what fell due in it fires now, once each, the
  // interval's lost ticks dropped, not the second's wait over again.
  held.step(3);
  const after = held.lines.filter((line) => line === "tick" || line.startsWith("timeout"));
  assert.deepEqual(
    after.filter((line) => line !== "tick"),
    ["timeout 1000"],
  );
  assert.ok(after.filter((line) => line === "tick").length <= 3, held.lines.join(" | "));
});

test("a closed load from bytes still compiling does not end the wait for one after it", {
  skip,
}, async () => {
  const held = await heldLoading(out);
  const inner = innerSwf(compiler(out)("Inner"), 1);
  // The second load closes the first, which still compiles ahead of it.
  held.scripting.loads.requestLoad(held.loader, inner);
  held.scripting.loads.requestLoad(held.loader, inner);

  held.step(120);
  assert.equal(held.lines.length, 0, held.lines.join(" | "));
  held.release();
  await held.scripting.settled();
  held.step();
  assert.equal(held.lines[0], "frame");
  assert.ok(held.content());
});

test("a frame waits ten seconds at most for a load from bytes", { skip }, async () => {
  const held = await heldLoading(out);
  held.scripting.loads.requestLoad(held.loader, innerSwf(compiler(out)("Inner"), 1));

  held.step(590);
  assert.equal(held.lines.length, 0, held.lines.join(" | "));
  held.step(20);
  assert.ok(held.lines.includes("frame"));
  assert.equal(held.content(), null);
  held.release();
});

test("each load from bytes waited for has ten seconds of its own", { skip }, async () => {
  const held = await heldLoading(out);
  const inner = innerSwf(compiler(out)("Inner"), 1);
  held.scripting.loads.requestLoad(held.loader, inner);
  held.step(480);
  held.release();
  await held.scripting.settled();
  held.step();
  assert.ok(held.content());

  // Asked again as the first came: eight seconds on, it still holds the frame.
  held.hold();
  held.scripting.loads.requestLoad(held.loader, inner);
  held.lines.length = 0;
  held.step(480);
  assert.equal(held.lines.length, 0, held.lines.join(" | "));
  held.release();
  await held.scripting.settled();
  held.step();
  assert.equal(held.lines[0], "frame");
  assert.ok(held.content());
});

test("a SWF loaded again by URL into a domain of all its ABCs runs as the domain's", {
  skip,
}, async (t) => {
  // Its script, run again, finds the domain's names, loads a SWF into a
  // child of the domain by default, and leaves a timer that runs after
  // the SWF's own domain was evicted; and Code keeps no copy of its ABC.
  const compile = compiler(out);
  const gear = compile(
    "DupGear",
    `package {
  import flash.display.Sprite;
  public class DupGear extends Sprite {}
}

import flash.display.Loader;
import flash.events.Event;
import flash.net.URLRequest;
import flash.system.ApplicationDomain;
import flash.utils.setTimeout;

(function():void {
  var names:Function = function(d:ApplicationDomain):String {
    return d.getQualifiedDefinitionNames().join(",");
  };
  trace("script: " + names(ApplicationDomain.currentDomain));
  var probe:Loader = new Loader();
  probe.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void {
    trace("probe's parent: " + names(probe.contentLoaderInfo.applicationDomain.parentDomain));
  });
  probe.load(new URLRequest("probe.swf"));
  setTimeout(function():void {
    trace("timer: " + names(ApplicationDomain.currentDomain));
  }, 100);
})();
`,
  );
  const main = compile(
    "DupMain",
    `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  import flash.system.LoaderContext;
  import flash.utils.setTimeout;
  public class DupMain extends Sprite {
    private var shared:ApplicationDomain = new ApplicationDomain(ApplicationDomain.currentDomain);
    private var loads:int = 0;
    private var keep:Array = [];
    public function DupMain() { next(); }
    private function next():void {
      if (loads == 2) {
        setTimeout(function():void { trace("done"); }, 300);
        return;
      }

      loads++;
      var loader:Loader = new Loader();
      keep.push(loader);
      loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function(e:Event):void {
        trace("loaded: " + (loader.content is (shared.getDefinition("DupGear") as Class)));
        next();
      });
      loader.load(new URLRequest("gear.swf"), new LoaderContext(false, shared));
    }
  }
}`,
  );
  const swfs: Record<string, Uint8Array> = {
    "gear.swf": bare(gear, 1, "DupGear"),
    "probe.swf": bare(
      compile(
        "DupProbe",
        "package { import flash.display.Sprite; public class DupProbe extends Sprite {} }",
      ),
      1,
      "DupProbe",
    ),
  };
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
    fetch: async ({ url }) => {
      const bytes = swfs[url.slice(url.lastIndexOf("/") + 1)];
      if (!bytes) {
        throw new Error("404");
      }

      return { bytes, status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(main, 1, "DupMain"), scripting);
  t.after(() => player.destroy());
  await player.start();
  for (let frame = 0; frame < 2000 && !lines.includes("done"); frame++) {
    await scripting.settled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    player.tick();
  }

  assert.deepEqual([...lines].sort(), [
    "done",
    "loaded: true",
    "loaded: true",
    "probe's parent: DupGear",
    "probe's parent: DupGear",
    "script: DupGear",
    "script: DupGear",
    "timer: DupGear",
    "timer: DupGear",
  ]);
  // The domain's copy of the ABC alone, for a revival: none for the domain the second load linked into.
  const evictable = (
    scripting.code as unknown as { evictable: Map<number, Map<number, Uint8Array>> }
  ).evictable;
  const copies = [...evictable.values()].filter((abcs) =>
    [...abcs.values()].some((bytes) => bytes.length === gear.length),
  );
  assert.equal(copies.length, 1);
});

// Flash Player 32's projector, and adl, give Loader.load and loadBytes the
// next instance name in the call, for the root of the SWF to come, AS3's
// or AVM1's; a load that fails or is replaced leaves its own unused.
test("Loader.load and loadBytes take the name of the root to come in the call", {
  skip,
}, async () => {
  const files = loadsSwfs(compiler(out));
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    url: "http://example.test/test.swf",
    fetch: async ({ url }) => {
      const bytes = files[url.slice(url.lastIndexOf("/") + 1)] ?? null;
      return { bytes, status: bytes ? 200 : 404, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(files["test.swf"], scripting);
  try {
    await player.start();
    for (let i = 0; i < 4; i++) {
      await scripting.settled();
      player.tick();
    }
  } finally {
    player.destroy();
  }

  // The calls in order; what comes, in the order it arrives, which is the network's.
  assert.deepEqual(
    lines.filter((line) => /^(before|after) /.test(line)),
    [
      "before url0 instance2",
      "after url0 instance4",
      "before url1 instance6",
      "after url1 instance8",
      "before url2 instance10",
      "after url2 instance12",
      "before url3 instance13",
      "after url3 instance15",
      "before bytes instance17",
      "after bytes instance19",
    ],
  );
  assert.deepEqual(lines.filter((line) => /^(init|ioError) /.test(line)).sort(), [
    "init bytes instance18",
    "init url0 instance14",
    "init url1 instance7",
    "init url3 instance14",
    "ioError url2",
  ]);
  // An AS3 root has its load's name as its constructor runs.
  assert.deepEqual(
    lines
      .filter((line) => line.startsWith("child "))
      .map((line) => line.split(" ")[1])
      .sort(),
    ["instance18", "instance7"],
  );
});

test("a loaded SWF's document class made again is its main timeline in Flash Player, a bare clip in AIR", {
  skip,
}, async () => {
  const compile = compiler(out);
  const inner = w.swf({
    version: 30,
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 2,
    tags: [
      w.fileAttributes(true),
      w.sprite(1, 1, [w.showFrame(), w.end()]),
      w.doAbc(
        compile(
          "LoadedDocument",
          `package {
            import flash.display.MovieClip;
            public dynamic class LoadedDocument extends MovieClip {
              public function LoadedDocument() {
                super();
                trace("made at", currentFrame, "of", totalFrames, numChildren, this["first"] != null);
                addFrameScript(0, ran, 1, ran);
              }
              private function ran():void { trace("script of", currentFrame, numChildren); }
            }
          }
          package {
            public dynamic class LoadedMore extends LoadedDocument {
              public function LoadedMore() { super(); trace("and more"); }
            }
          }`,
        ),
      ),
      w.symbolClass([[0, "LoadedDocument"]]),
      w.place({ depth: 1, character: 1, name: "first" }),
      w.showFrame(),
      w.place({ depth: 2, character: 1, name: "second" }),
      w.showFrame(),
      w.end(),
    ],
  });
  const host = compile(
    "LoadedDocumentHost",
    `package {
      import flash.display.Loader;
      import flash.display.MovieClip;
      import flash.events.Event;
      import flash.system.ApplicationDomain;
      import flash.system.LoaderContext;
      import flash.utils.ByteArray;
      public class LoadedDocumentHost extends MovieClip {
        private var loader:Loader = new Loader();
        private var made:MovieClip;
        private var n:int = 0;
        public function LoadedDocumentHost() {
          var bytes:ByteArray = new ByteArray();
          var hex:String = "${Buffer.from(inner).toString("hex")}";
          for (var i:int = 0; i < hex.length; i += 2) { bytes.writeByte(parseInt(hex.substr(i, 2), 16)); }
          var context:LoaderContext = new LoaderContext(false, new ApplicationDomain(ApplicationDomain.currentDomain));
          context.allowCodeImport = true;
          loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function (e:Event):void {
            MovieClip(loader.content).stop();
            addEventListener(Event.ENTER_FRAME, entered);
          });
          loader.loadBytes(bytes, context);
        }
        private function entered(e:Event):void {
          if (n % 3 == 0) {
            if (made) { made.stop(); removeChild(made); }
            var name:String = n == 0 ? "LoadedDocument" : "LoadedMore";
            trace("new", name);
            made = new (Class(loader.contentLoaderInfo.applicationDomain.getDefinition(name)))();
            addChild(made);
          }
          trace(++n + ":", made.currentFrame, "of", made.totalFrames, made.numChildren);
        }
      }
    }`,
  );
  const traced = async (air: boolean) => {
    const lines: string[] = [];
    const scripting = new Scripting(await createCodegen(wasm), {
      print: (line) => lines.push(line),
      air,
    });
    await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
    const player = new Player(bare(host, 1, "LoadedDocumentHost"), scripting);
    await player.start();
    for (let i = 0; i < 20 && !lines.some((line) => line.startsWith("6:")); i++) {
      await scripting.settled();
      player.tick();
    }

    player.destroy();
    return lines;
  };

  // As Flash Player 32's debug projector traces it, and adl.
  const first = ["made at 1 of 2 1 true", "script of 1 1"];
  assert.deepEqual(await traced(false), [
    ...first,
    "new LoadedDocument",
    "made at 1 of 2 1 true",
    "1: 1 of 2 1",
    "script of 1 1",
    "2: 1 of 2 1",
    "3: 2 of 2 2",
    "script of 2 2",
    "new LoadedMore",
    "made at 1 of 2 1 true",
    "and more",
    "4: 1 of 2 1",
    // The first one's too, taken off as it came round.
    "script of 1 1",
    "script of 1 1",
    "5: 1 of 2 1",
    "6: 2 of 2 2",
    "script of 2 2",
  ]);
  assert.deepEqual(await traced(true), [
    ...first,
    "new LoadedDocument",
    "made at 0 of 1 0 false",
    ...[1, 2, 3].map((n) => `${n}: 0 of 1 0`),
    "new LoadedMore",
    "made at 0 of 1 0 false",
    "and more",
    ...[4, 5, 6].map((n) => `${n}: 0 of 1 0`),
  ]);
});
