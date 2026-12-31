# Roadmap

Where swf2es stands, and the work queued after it, in order. What is
built is described in [architecture.md](architecture.md) and the files it
links; how much of AS3 and Flash's behaviour it matches, in
[coverage.md](coverage.md).

## Where it stands

- **The compiler** (`codegen`, Zig to `codegen.wasm`) parses,
  links and verifies ABCs with avmplus' VerifyErrors, and compiles them
  to ES modules, structured where the control flow allows, the same in
  the browser as ahead of time. It compiles AVM1 action blocks to
  modules too. Each method compiled alone is its entry in its module,
  which `pnpm determinism` checks.
- **The runtime** runs AS3, including E4X, and AVM1 by SWF version.
  The [compatibility page](https://swf2es.dev/compatibility/) reports
  matches against avmshell and the results from Ruffle's corpus.
- **The player** plays AS3 and AVM1 SWFs, with timelines, the display
  list, text and the Flash Text Engine, bitmaps and filters, sound,
  loading, input, workers and every Stage3D profile.
- **The renderer** draws browser and desktop stages with WebGL 2.
  The [CPU rasterizer](cpu-raster.md) draws display objects into bitmaps,
  where the player finds it faster than reading the GPU's pixels back, and
  whole stages in Node.
- **The embeddings:** the `<swf2es-player>` element and `replaceFlash`
  (`@swf2es/web`), one script tag for a page that has Flash already
  (`swf2es`), the desktop app (Electron), and the site with its player
  and playground.

## Next

- **Tests of AVM1 games in Node** (#1776): a movie played from a script,
  with a fixed clock and seed, its objects read between frames.
- **More of NetStream:** AS3 plays FLV files of Sorenson H.263 or VP6
  with their sound ([bitmaps.md](architecture/bitmaps.md#netstream)); next
  are AVM1's, H.264 and AAC through WebCodecs, MP4 files, StageVideo and
  `appendBytes`.
- **API documentation** on the site, generated from what the code
  declares: the packages' types, and the classes of `flash.*` the player
  has, with what each is missing.
- **Crowds:** scenes with a hundred animated characters and more, whose
  frames go to the display list's walk and to draw calls; measured on a
  scene of our own first ([renderer.md](renderer.md#measuring)).
- **The rest of Pixel Bender:** shader lines (`lineShaderStyle`), and
  filters, blends and fills on the CPU rasterizer, where a stage with one
  is WebGL's in a browser and is not drawn in Node.

## Parked

Each waits for a profile, a case or a user that asks for it:

- **Geometry buffers owned by wasm,** so that the native module writes
  vertices where the renderer reads them; only if profiles ask.
- **A filtered layer's edges:** at 4 or 8 samples, its edge samples
  differ from the stage's, which `tests/player/filter-coverage.ts`
  allows a quarter of a pixel's coverage for.
- **The compiler's measured candidates,** after its baseline of #30–#33
  ([benchmarks.md](benchmarks.md#what-changed-and-why)):
  verification's IR kept from the first walk, where its second pass is
  34% of as3pb's verification and 52% of
  initializerLargeVector's; copy forwarding over only the registers
  that hold copies; and the rest of AMF3 decoding (457 ms on as3pb
  against avmshell's 317), mostly as3pb's own constructors.
- **Domain memory performance.** See the
  [as3pb measurements](benchmarks.md#generated-code-as3pb).
- **A second Tamarin run with ASC 1.0** from the Flex SDK.

## Done

Milestone 1, the as3pb benchmark compiled by swf2es matching avmshell's
output and faster than AwayFL's JIT, was met at #23
([architecture/overview.md](architecture/overview.md#milestone-1)). Since then, in rough
order:

- the Tamarin suite through the oracle and in swf2es, each with its
  baseline ([coverage.md](coverage.md));
- the structural and typed verifier, its IR, and faster decoding and
  verification ([benchmarks.md](benchmarks.md));
- the dispatcher emitter, then structured control flow, source maps and
  the runtime's hot paths; type references that do not depend on the
  order methods compile in, and lazy compilation, since removed for
  modules written a part at a time;
- JSON through the host's own, faster AMF3, unrolled loops, inline
  caches for untyped property access;
- the player: display list, timeline, playerglobal of its own (AS3 of
  Ruffle's and skeletons, no Adobe bodies), text, bitmaps, filters,
  sound, loading, input, ExternalInterface, globalization, touch, AIR's
  WebSocket;
- workers ([workers.md](workers.md));
- AVM1 ([avm1.md](avm1.md); what is left under
  [Known gaps](avm1.md#known-gaps));
- modules compiled ahead of time and cached in IndexedDB, AVM1's too, and
  pages without `'unsafe-eval'`;
- the web element, the desktop app and the demo site;
- Stage3D, on by default;
- zlib, LZMA, MP3 and libtess2 in wasm, built by one pinned Zig, then
  lines and BitmapData's kernels in Zig too, with no JavaScript paths
  left;
- the renderer of swf2es's own, replacing Pixi (#650, #651);
- CI's tests in parallel jobs (#652);
- a short README with the details in [guide.md](guide.md) (#669), the
  site in [Astro and Starlight](architecture/site.md) and the
  [architecture docs](architecture.md) split by topic;
- [Pixel Bender](architecture/bitmaps.md#pixel-bender) filters, blends
  and fills on the GPU, with `ShaderJob` on the CPU;
- the [CPU rasterizer](cpu-raster.md), and stages drawn in Node;
- large [JPEG XR](architecture/bitmaps.md#jpeg-xr) images decoded on Web
  Workers (#1802);
- AIR applications, in the desktop app and in a page;
- a movie's objects read, called and hooked
  [from the page](guide.md#scripting-a-movie), AS3's and AVM1's;
- gamepads, printing, and the camera and microphone;
- [video in a SWF's own timeline](architecture/bitmaps.md#embedded-video),
  Sorenson H.263 and VP6 (#1699).
