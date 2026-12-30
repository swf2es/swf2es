// Loads into application domains the compiler has let go of: they are
// revived, their classes the same, and those that link against one wait for
// it, not for one another.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Codegen, createCodegen } from "@swf2es/codegen";
import { containerEngine, runOracle } from "../../../../oracle/oracle.ts";
import type { FetchProgress, FetchResult } from "../../../../packages/player/dist/hosts.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { bare } from "../../../player/cases.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-evicted-domains/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

const wasm = await WebAssembly.compile(
  await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
);

/**
 * Sources compiled into `out` by ASC with `ascArgs`, by name; paths in the
 * arguments are under `out`'s sources, which the container sees from the
 * repository's root.
 */
function compileWith(sources: [string, string, string[]?][]): Map<string, Uint8Array> {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const dir = `${out}sources/`;
  const at = (file: string) => relative(root, `${dir}${file}`);
  for (const [file, source] of sources) {
    mkdirSync(`${dir}${file.slice(0, file.lastIndexOf("/") + 1)}`, { recursive: true });
    writeFileSync(`${dir}${file}`, source);
  }

  const abcs = new Map<string, Uint8Array>();
  for (const [file, , args] of sources) {
    if (!args) {
      continue;
    }

    const name = file.replace(/\.as$/, "");
    const [result] = runOracle(
      [
        {
          source: `${dir}${file}`,
          name: `scripts/${name}`,
          ascArgs: args.map((a) => (a.startsWith("-") ? a : at(a))),
        },
      ],
      out,
      { imports: ["builtin", "playerglobal"], run: false },
    );
    assert.ok(result.compiled, result.compileLog);
    abcs.set(name, new Uint8Array(readFileSync(`${out}scripts/${name}.abc`)));
  }

  return abcs;
}

/**
 * A filler SWF whose code is tens of kilobytes, so that enough of them
 * let go of make the compiler's rebuild worth it.
 */
function heavyFiller(compile: ReturnType<typeof compiler>): Uint8Array {
  const methods = Array.from(
    { length: 150 },
    (_, i) => `public function m${i}(x:Number):Number { return x > ${i} ? x - ${i} : x + ${i}; }`,
  ).join("\n    ");
  return bare(
    compile(
      "NestFiller",
      `package { import flash.display.Sprite; public class NestFiller extends Sprite {
    ${methods}
  } }`,
    ),
    1,
    "NestFiller",
  );
}

/**
 * Play `main` with `swfs` to fetch by name until it traces "child loaded",
 * letting timers and idle callbacks run between frames, as a page's would:
 * its trace, how often the compiler rebuilt before the first revival, how
 * many domains were revived, how often a revival was left to a move (see
 * Codegen.reviveDomain), and the compiler's usage at the end.
 */
async function playNested(
  [main, name]: [Uint8Array, string],
  swfs: Record<string, Uint8Array | ((progress?: FetchProgress) => Promise<FetchResult>)>,
): Promise<{
  lines: string[];
  compacted: number;
  revived: number;
  stepped: number;
  usage: ReturnType<Codegen["usage"]>;
  scripting: Scripting;
}> {
  const lines: string[] = [];
  const codegen = await createCodegen(wasm);
  const counts = { compacted: 0, revived: 0, stepped: 0 };
  const revivedDomains = new Set<number>();
  const { compactStep, reviveDomain } = codegen;
  // Each move made whole in the call that asks for it, so that the compiler
  // has let the parent's ABCs go before the child loads however busy the
  // machine running the tests is.
  codegen.compactStep = () => {
    const progress = compactStep({ timeRemaining: () => Number.POSITIVE_INFINITY });
    counts.compacted += progress === "done" && counts.revived === 0 ? 1 : 0;
    return progress;
  };
  codegen.reviveDomain = (domain, abcs, stepped) => {
    revivedDomains.add(domain);
    counts.revived = revivedDomains.size;
    const live = reviveDomain(domain, abcs, stepped);
    counts.stepped += live ? 0 : 1;
    return live;
  };
  const scripting = new Scripting(codegen, {
    print: (line) => lines.push(line),
    url: "http://example.test/main.swf",
    fetch: async ({ url }, _signal, progress) => {
      const bytes = swfs[url.slice(url.lastIndexOf("/") + 1)];
      if (!bytes) {
        throw new Error("404");
      }

      if (typeof bytes === "function") {
        return bytes(progress);
      }

      return { bytes, status: 200, headers: [] };
    },
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(bare(main, 1, name), scripting);
  await player.start();
  for (let frame = 0; frame < 2000 && !lines.includes("child loaded"); frame++) {
    await scripting.settled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    player.tick();
  }

  return { lines, ...counts, usage: codegen.usage(), scripting };
}

/** The main SWF: loads parent.swf, then `between` if any into its own domain, then FILLERS fillers, then has the parent load its child. */
function nestMain(compile: ReturnType<typeof compiler>, between: boolean): [Uint8Array, string] {
  const name = between ? "NestMainBetween" : "NestMain";
  return [
    compile(
      name,
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  import flash.system.LoaderContext;
  public class ${between ? "NestMainBetween" : "NestMain"} extends Sprite {
    private var parentLoader:Loader = new Loader();
    private var fillers:int = 0;
    public function ${between ? "NestMainBetween" : "NestMain"}() {
      parentLoader.contentLoaderInfo.addEventListener(Event.COMPLETE, ${between ? "loadBetween" : "fill"});
      parentLoader.load(new URLRequest("parent.swf"));
    }
    private function loadBetween(e:Event):void {
      var loader:Loader = new Loader();
      loader.contentLoaderInfo.addEventListener(Event.COMPLETE, fill);
      loader.load(new URLRequest("between.swf"), new LoaderContext(false, ApplicationDomain.currentDomain));
    }
    private function fill(e:Event):void {
      if (fillers++ == ${FILLERS}) {
        trace("filled");
        Object(parentLoader.content).loadChild();
        return;
      }
      var loader:Loader = new Loader();
      loader.contentLoaderInfo.addEventListener(Event.COMPLETE, fill);
      loader.load(new URLRequest("filler.swf"));
    }
  }
}`,
    ),
    name,
  ];
}

/** Enough fillers for the compiler to let go of the parent's ABCs. */
const FILLERS = 120;

const LOAD_CHILD = `public function loadChild():void {
      var loader:Loader = new Loader();
      loader.contentLoaderInfo.addEventListener(Event.COMPLETE, function (e:Event):void { trace("child loaded"); });
      loader.load(new URLRequest("child.swf"));
    }`;

test("a SWF loaded under a loaded SWF links against its classes after the compiler let them go", {
  skip,
}, async () => {
  // The parent, loaded by the main SWF, loads the child into a child of
  // its own domain once the main SWF has loaded enough others since for
  // the compiler to have let go of the parent's ABC; the child's class
  // extends the parent's and overrides a method of it, compiled against
  // the parent's ABC, which it does not define again.
  const compile = compiler(out);
  const abcs = compileWith([
    [
      "NestParent.as",
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  public class NestParent extends Sprite {
    public function NestParent() { trace("parent"); }
    public function greet():String { return "hello from the parent"; }
    ${LOAD_CHILD}
  }
}`,
      [],
    ],
    [
      "NestChild.as",
      `package {
  public class NestChild extends NestParent {
    public function NestChild() { trace("child: " + greet()); }
    override public function greet():String { return "the child of " + super.greet(); }
  }
}`,
      ["-import", "../scripts/NestParent.abc"],
    ],
  ]);
  const { lines, compacted, revived } = await playNested(nestMain(compile, false), {
    "parent.swf": bare(abcs.get("NestParent") as Uint8Array, 1, "NestParent"),
    "child.swf": bare(abcs.get("NestChild") as Uint8Array, 1, "NestChild"),
    "filler.swf": heavyFiller(compile),
  });

  assert.deepEqual(lines, [
    "parent",
    "filled",
    "parent",
    "child: the child of hello from the parent",
    "child loaded",
  ]);
  // The fillers' domains were evicted and compacted away, the parent's
  // with them, which was then revived once for the child.
  assert.ok(compacted >= 1, `${compacted} compactions`);
  assert.equal(revived, 1);
});

test("a revived SWF's classes keep the types they resolved, though its parent's domain defines one later", {
  skip,
}, async () => {
  // The parent's Foo resolves its slot x to the parent's T as the parent
  // runs; then the main SWF loads another SWF into its own domain, with a
  // T of another layout, which a lookup from the parent's domain now finds
  // first. After the compiler let go of the parent's ABC and linked it
  // again for the child, Foo.x must still be the parent's T, as it is in
  // avmplus, which resolves a class's types once.
  const compile = compiler(out);
  const parentT = "package { public class T { public function a():int { return 1; } } }";
  const abcs = compileWith([
    ["parent/T.as", parentT],
    [
      "nest/Foo.as",
      "package { public class Foo { public static var last:Foo; public var x:T; public function Foo() { x = new T(); last = this; } } }",
    ],
    [
      "main/T.as",
      'package { public class T { public var pad:Number; public function z():int { return 9; } public function a():String { return "the main SWF\'s T"; } } }',
    ],
    [
      "NestShadowParent.as",
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  public class NestShadowParent extends Sprite {
    public var foo:Foo = new Foo();
    public function NestShadowParent() { trace("parent " + foo.x.a()); }
    ${LOAD_CHILD}
  }
}`,
      ["-in", "parent/T.as", "-in", "nest/Foo.as"],
    ],
    [
      "NestShadowBetween.as",
      'package { import flash.display.Sprite; public class NestShadowBetween extends Sprite { public function NestShadowBetween() { trace("between " + new T().a()); } } }',
      ["-in", "main/T.as"],
    ],
    [
      "NestShadowChild.as",
      'package { import flash.display.Sprite; public class NestShadowChild extends Sprite { public function NestShadowChild() { trace("child " + Foo.last.x.a()); } } }',
      ["-import", "../scripts/NestShadowParent.abc"],
    ],
  ]);
  const { lines, compacted, revived } = await playNested(nestMain(compile, true), {
    "parent.swf": bare(abcs.get("NestShadowParent") as Uint8Array, 1, "NestShadowParent"),
    "between.swf": bare(abcs.get("NestShadowBetween") as Uint8Array, 1, "NestShadowBetween"),
    "child.swf": bare(abcs.get("NestShadowChild") as Uint8Array, 1, "NestShadowChild"),
    "filler.swf": heavyFiller(compile),
  });

  assert.deepEqual(lines, [
    "parent 1",
    "between the main SWF's T",
    "filled",
    "child 1",
    "child loaded",
  ]);
  assert.ok(compacted >= 1, `${compacted} compactions`);
  assert.equal(revived, 1);
});

test("a SWF loaded under a loaded SWF waits for the revival a large domain moves to make", {
  skip,
}, async () => {
  // As the first nested case, but the main SWF also loads into its own
  // domain, which stays, a SWF of thousands of methods: the compiler's
  // domain is then large enough that reviving the parent's, which links
  // every live ABC again, is left to a move a part at a time, and the
  // child's link waits for it while frames go on.
  const compile = compiler(out);
  const abcs = compileWith([
    [
      "NestMovedParent.as",
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  public class NestMovedParent extends Sprite {
    public function NestMovedParent() { trace("parent"); }
    public function greet():String { return "hello from the parent"; }
    ${LOAD_CHILD}
  }
}`,
      [],
    ],
    [
      "NestMovedChild.as",
      `package {
  public class NestMovedChild extends NestMovedParent {
    public function NestMovedChild() { trace("child: " + greet()); }
    override public function greet():String { return "the child of " + super.greet(); }
  }
}`,
      ["-import", "../scripts/NestMovedParent.abc"],
    ],
  ]);
  const methods = Array.from(
    { length: HEAVY_Methods },
    (_, i) =>
      `public function h${i}(x:Number, s:String):String { return x > ${i} ? s + "${i}" : String(x * ${i}); }`,
  ).join("\n    ");
  const heavy = compile(
    "NestHeavy",
    `package { import flash.display.Sprite; public class NestHeavy extends Sprite {
    public function NestHeavy() { trace("between " + h1(2, "a")); }
    ${methods}
  } }`,
  );
  const { lines, revived, stepped, usage } = await playNested(nestMain(compile, true), {
    "parent.swf": bare(abcs.get("NestMovedParent") as Uint8Array, 1, "NestMovedParent"),
    "between.swf": bare(heavy, 1, "NestHeavy"),
    "child.swf": bare(abcs.get("NestMovedChild") as Uint8Array, 1, "NestMovedChild"),
    "filler.swf": heavyFiller(compile),
  });

  assert.deepEqual(lines, [
    "parent",
    "between a1",
    "filled",
    "parent",
    "child: the child of hello from the parent",
    "child loaded",
  ]);
  assert.ok(usage.live > 4 << 20, `live ${usage.live}`);
  assert.equal(revived, 1);
  assert.ok(stepped >= 1, "the revival was left to a move");
  assert.equal(usage.moves.revived, 1);
});

/** The methods of the class that makes the compiler's domain large enough for a revival to move. */
const HEAVY_Methods = 3000;

test("links into a large evicted domain and into a child of it wait for one revival, a load failed midway beside them", {
  skip,
}, async () => {
  // As the case above, but the parent loads three SWFs at once: one into
  // its own domain, one into a child of it, and one whose response breaks
  // off after its first bytes, the first two of them only. Each begins a
  // revival of the parent's domain as its bytes come; the two links wait
  // for the one revival, and the broken load fails as it would anyway.
  const compile = compiler(out);
  const abcs = compileWith([
    [
      "NestTwoParent.as",
      `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.events.IOErrorEvent;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  import flash.system.LoaderContext;
  public class NestTwoParent extends Sprite {
    private var done:int = 0;
    public function NestTwoParent() { trace("parent"); }
    public function greet():String { return "hello from the parent"; }
    public function loadChild():void {
      var broken:Loader = new Loader();
      broken.contentLoaderInfo.addEventListener(IOErrorEvent.IO_ERROR, function (e:Event):void { trace("broken failed"); loaded(); });
      broken.load(new URLRequest("broken.swf"), new LoaderContext(false, ApplicationDomain.currentDomain));
      var sibling:Loader = new Loader();
      sibling.contentLoaderInfo.addEventListener(Event.COMPLETE, function (e:Event):void { loaded(); });
      sibling.load(new URLRequest("sibling.swf"), new LoaderContext(false, ApplicationDomain.currentDomain));
      var child:Loader = new Loader();
      child.contentLoaderInfo.addEventListener(Event.COMPLETE, function (e:Event):void { loaded(); });
      child.load(new URLRequest("child.swf"));
    }
    private function loaded():void { if (++done == 3) { trace("child loaded"); } }
  }
}`,
      [],
    ],
    [
      "NestTwoSibling.as",
      `package {
  public class NestTwoSibling extends NestTwoParent {
    public function NestTwoSibling() { trace("sibling: " + greet()); }
  }
}`,
      ["-import", "../scripts/NestTwoParent.abc"],
    ],
    [
      "NestTwoChild.as",
      `package {
  public class NestTwoChild extends NestTwoParent {
    public function NestTwoChild() { trace("child: " + greet()); }
  }
}`,
      ["-import", "../scripts/NestTwoParent.abc"],
    ],
  ]);
  const methods = Array.from(
    { length: HEAVY_Methods },
    (_, i) =>
      `public function h${i}(x:Number, s:String):String { return x > ${i} ? s + "${i}" : String(x * ${i}); }`,
  ).join("\n    ");
  const heavy = compile(
    "NestTwoHeavy",
    `package { import flash.display.Sprite; public class NestTwoHeavy extends Sprite {
    public function NestTwoHeavy() { trace("between " + h1(2, "a")); }
    ${methods}
  } }`,
  );
  const sibling = bare(abcs.get("NestTwoSibling") as Uint8Array, 1, "NestTwoSibling");
  const { lines, revived, stepped, usage, scripting } = await playNested(nestMain(compile, true), {
    "parent.swf": bare(abcs.get("NestTwoParent") as Uint8Array, 1, "NestTwoParent"),
    "between.swf": bare(heavy, 1, "NestTwoHeavy"),
    "sibling.swf": sibling,
    "child.swf": bare(abcs.get("NestTwoChild") as Uint8Array, 1, "NestTwoChild"),
    "filler.swf": heavyFiller(compile),
    // Its first bytes in pieces of two and the rest, a SWF of AS3 as far as they go.
    "broken.swf": async (progress) => {
      progress?.open({ status: 200, headers: [] }, sibling.length);
      progress?.data(sibling.subarray(0, 2));
      progress?.data(sibling.subarray(2, 3));
      progress?.data(sibling.subarray(3, sibling.length >> 1));
      throw new Error("connection reset");
    },
  });

  assert.deepEqual(lines.slice(0, 3), ["parent", "between a1", "filled"]);
  assert.equal(lines.at(-1), "child loaded");
  assert.deepEqual(lines.slice(3, -1).sort(), [
    "broken failed",
    "child: hello from the parent",
    "parent",
    "parent",
    "sibling: hello from the parent",
  ]);
  assert.ok(usage.live > 4 << 20, `live ${usage.live}`);
  assert.equal(revived, 1);
  assert.ok(stepped >= 1, "the revival was left to a move");
  assert.equal(usage.moves.revived, 1);
  // The links that needed the domain keep it live; none was left to the early revivals alone.
  const code = (scripting as unknown as { code: { revivedEarly: Set<number> } }).code;
  assert.equal(code.revivedEarly.size, 0);
});

test("the main SWF's code keeps its domain after a load where frames name no Function's script", {
  skip,
}, async () => {
  // JavaScriptCore's frames name no script for a Function's code, as here:
  // a module's then names none, and must not be taken for the host code
  // the next frame is, whose every caller, the main SWF's code too, would
  // then be in the child's domain. (In a document the player evaluates
  // modules as scripts of their own there; node has none.)
  const compile = compiler(out);
  const child = compile(
    "FramesChild",
    `package {
  import flash.display.Sprite;
  public class FramesChild extends Sprite {}
}
class ChildOnly {}`,
  );
  const main = compile(
    "FramesMain",
    `package {
  import flash.display.Loader;
  import flash.display.Sprite;
  import flash.events.Event;
  import flash.net.URLRequest;
  import flash.system.ApplicationDomain;
  public class FramesMain extends Sprite {
    public function FramesMain() {
      var loader:Loader = new Loader();
      loader.contentLoaderInfo.addEventListener(Event.INIT, function (e:Event):void {
        trace(ApplicationDomain.currentDomain.hasDefinition("FramesChild"));
        trace(ApplicationDomain.currentDomain.hasDefinition("FramesMain"));
        trace("child loaded");
      });
      loader.load(new URLRequest("child.swf"));
    }
  }
}`,
  );
  const prepare = Error.prepareStackTrace;
  Error.prepareStackTrace = (_error, sites) =>
    sites
      .map((site) => {
        const at = site.isEval()
          ? ""
          : `${site.getScriptNameOrSourceURL()}:${site.getLineNumber()}:${site.getColumnNumber()}`;
        return `${site.getFunctionName() ?? ""}@${at}`;
      })
      .join("\n");
  try {
    const { lines } = await playNested([main, "FramesMain"], {
      "child.swf": bare(child, 1, "FramesChild"),
    });

    assert.deepEqual(lines, ["false", "true", "child loaded"]);
  } finally {
    Error.prepareStackTrace = prepare;
  }
});
