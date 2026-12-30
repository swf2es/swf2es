import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { bare } from "../player/cases.ts";
import { withPage } from "../player/chrome.ts";
import { decodePng } from "../player/image.ts";
import { libraryAbcs } from "../player/libraries.ts";
import { compileScripts } from "../player/scripts.ts";
import { fixtureSource } from "./fixtures.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const out = `${here}out/`;
mkdirSync(out, { recursive: true });
libraryAbcs();
const scripts = compileScripts(
  [
    "Triangle",
    "Composition",
    "Lifecycle",
    "Recovery",
    "Arithmetic",
    "Texturing",
    "Depth",
    "Blending",
    "ColorMask",
    "Stencil",
    "BufferBytes",
    "TextureBytes",
    "AtfTextures",
    "AtfLegacy",
    "VertexFormats",
    "ShaderMath",
    "ScalarMath",
    "PowerSigns",
    "Comparisons",
    "ContextRequests",
    "ContextStartup",
    "AGALValidation",
    "ByteBudgets",
    "ResourceObjects",
    "ResourceLimits",
    "IgnoreResourceLimits",
    "FrameValidation",
    "FrameValidationFlat",
    "Reconfigure",
    "BackBuffer",
    "BackBufferLegacy",
    "BackBufferConstrained",
    "Scissor",
    "Mipmaps",
    "BitmapUploads",
    "SamplerStates",
    "LodBias",
    "RectangleTextures",
    "Multisampling",
    "TargetMultisampling",
    "RenderTargets",
    "CubeTargets",
    "CubeBitmapUploads",
    "CubeTextures",
    "TemporaryMatrices",
    "IndirectConstants",
    "IndirectRange",
    "Readback",
    "BestResolution",
    "ContextArguments",
    "Profiles",
    "AGALProfiles",
    "AGALStandard",
    "BranchTextures",
    "TextureFormats",
    "MultipleTargets",
    "Refusals",
  ].map((name) => ({
    name,
    source: fixtureSource(name),
  })),
  out,
);
for (const name of [
  "Triangle",
  "Composition",
  "Lifecycle",
  "Recovery",
  "Arithmetic",
  "Texturing",
  "Depth",
  "Blending",
  "ColorMask",
  "Stencil",
  "BufferBytes",
  "TextureBytes",
  "AtfTextures",
  "AtfLegacy",
  "VertexFormats",
  "ShaderMath",
  "ScalarMath",
  "PowerSigns",
  "Comparisons",
  "ContextRequests",
  "ContextStartup",
  "AGALValidation",
  "ByteBudgets",
  "ResourceObjects",
  "ResourceLimits",
  "IgnoreResourceLimits",
  "FrameValidation",
  "FrameValidationFlat",
  "Reconfigure",
  "BackBuffer",
  "BackBufferLegacy",
  "BackBufferConstrained",
  "Scissor",
  "Mipmaps",
  "BitmapUploads",
  "SamplerStates",
  "LodBias",
  "RectangleTextures",
  "Multisampling",
  "TargetMultisampling",
  "RenderTargets",
  "CubeTargets",
  "CubeBitmapUploads",
  "CubeTextures",
  "TemporaryMatrices",
  "IndirectConstants",
  "IndirectRange",
  "Readback",
  "BestResolution",
  "ContextArguments",
  "Profiles",
  "AGALProfiles",
  "AGALStandard",
  "BranchTextures",
  "TextureFormats",
  "MultipleTargets",
  "Refusals",
]) {
  const abc = scripts.get(name);
  assert.ok(abc);
  const size = name === "Triangle" ? 64 : 96;
  const swf = bare(abc, 1, name, size, size);
  // AIR's ATF, sampler and back buffer size rules follow the SWF's version: AIR built these
  // as 51, 13 and 15.
  swf[3] =
    name === "AtfTextures" ||
    name === "Lifecycle" ||
    name === "Profiles" ||
    name === "AGALProfiles" ||
    name === "AGALStandard" ||
    name === "IndirectRange" ||
    name === "BranchTextures" ||
    name === "TextureFormats" ||
    name === "MultipleTargets" ||
    name === "Refusals" ||
    name === "RenderTargets" ||
    name === "BackBuffer" ||
    name === "BackBufferConstrained" ||
    name === "BestResolution" ||
    name === "ContextArguments" ||
    name === "IgnoreResourceLimits"
      ? 51
      : name === "AtfLegacy"
        ? 13
        : name === "BackBufferLegacy"
          ? 15
          : swf[3];
  writeFileSync(`${out}${name}.swf`, swf);
}
if (!process.argv.includes("--build-only")) {
  const reference: string[] = JSON.parse(readFileSync(`${here}reference.json`, "utf8"));
  await withPage(
    "runSwf",
    async (evaluate, send) => {
      for (const mode of ["enabled", "fallback", "cancel"]) {
        const result = await evaluate<{ trace: string[]; presented: string[]; contexts: number }>(
          `import("/repo/tests/context3d/page.ts").then(m => m.triangle(${JSON.stringify(mode)}))`,
        );
        assert.equal(result.exception, null, JSON.stringify(result));
        assert.ok(result.value);
        if (mode === "enabled") {
          assert.deepEqual(result.value.trace, reference);
          assert.deepEqual(
            result.value.presented,
            ["ffff0000", "ff336699"],
            "presented buffer changed after clear",
          );
          assert.equal(result.value.contexts, 1);
        } else {
          assert.equal(result.value.contexts, 0);
          assert.deepEqual(result.value.trace, [
            "request",
            "request-returned null",
            ...(mode === "fallback" ? ["context-error 3702"] : []),
          ]);
        }
        console.log(`context3d: ${mode} ok`);
      }
      const host = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.canvasHost())',
      );
      assert.equal(host.exception, null, JSON.stringify(host));
      assert.equal(host.value?.passed, true);
      console.log("context3d: canvas host placement, failure rollback and listener cleanup ok");
      const uploads = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.bitmapUploads())',
      );
      assert.equal(uploads.exception, null, JSON.stringify(uploads));
      assert.equal(uploads.value?.passed, true);
      console.log("context3d: clipped/padded bitmap uploads reuse bounded staging storage");
      const attributes = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.contextAttributes())',
      );
      assert.equal(attributes.exception, null, JSON.stringify(attributes));
      assert.equal(attributes.value?.passed, true);
      console.log("context3d: incompatible antialiased host contexts rejected before allocation");
      const validation = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.drawValidation())',
      );
      assert.equal(validation.exception, null, JSON.stringify(validation));
      assert.equal(validation.value?.passed, true);
      console.log("context3d: draw validation reuses cached ranges and invalidates uploaded data");
      const budgets = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.byteBudgets())',
      );
      assert.equal(budgets.exception, null, JSON.stringify(budgets));
      assert.equal(budgets.value?.passed, true);
      console.log(
        "context3d: independent per-type byte budgets, mip reserve and disposal recovery ok",
      );
      const limits = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.resourceLimits())',
      );
      assert.equal(limits.exception, null, JSON.stringify(limits));
      assert.equal(limits.value?.passed, true);
      console.log("context3d: configurable count/byte budgets, rollback and budget release ok");
      const result = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.lifetime())',
      );
      assert.equal(result.exception, null, JSON.stringify(result));
      assert.equal(result.value?.passed, true);
      console.log("context3d: ownership, failed uploads, resize, disposal and context loss ok");
      const targets = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.renderTargets())',
      );
      assert.equal(targets.exception, null, JSON.stringify(targets));
      assert.equal(targets.value?.passed, true);
      console.log("context3d: render target reuse, feedback, allocation failures and cleanup ok");
      const levels = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.targetLevels())',
      );
      assert.equal(levels.exception, null, JSON.stringify(levels));
      assert.equal(levels.value?.passed, true);
      console.log("context3d: a render target's smaller levels, made once something needs them");
      const cubes = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.cubeTargets())',
      );
      assert.equal(cubes.exception, null, JSON.stringify(cubes));
      assert.equal(cubes.value?.passed, true);
      console.log(
        "context3d: cube target faces, mipmaps, reuse, allocation rollback and cleanup ok",
      );
      const msaa = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.multisampling())',
      );
      assert.equal(msaa.exception, null, JSON.stringify(msaa));
      assert.equal(msaa.value?.passed, true);
      console.log("context3d: multisample edges, resolve reuse, resize and allocation failures ok");
      const targetMsaa = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.targetMultisampling())',
      );
      assert.equal(targetMsaa.exception, null, JSON.stringify(targetMsaa));
      assert.equal(targetMsaa.value?.passed, true);
      console.log("context3d: texture MSAA edges, cube faces, budgets, rollback and cleanup ok");
      const reconfiguration = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.reconfiguration())',
      );
      assert.equal(reconfiguration.exception, null, JSON.stringify(reconfiguration));
      assert.equal(reconfiguration.value?.passed, true);
      console.log("context3d: unchanged back buffers reuse resources and preserve pixels");
      const backBuffer = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.backBufferLimit())',
      );
      assert.equal(backBuffer.exception, null, JSON.stringify(backBuffer));
      assert.equal(backBuffer.value?.passed, true);
      console.log("context3d: a back buffer past the GPU's limit is drawn smaller and stretched");
      const stateCache = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.drawState())',
      );
      assert.equal(stateCache.exception, null, JSON.stringify(stateCache));
      assert.equal(stateCache.value?.passed, true);
      console.log(
        "context3d: draw state survives readback, presentation, targets and program replacement",
      );
      const textures = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.textureBindings())',
      );
      assert.equal(textures.exception, null, JSON.stringify(textures));
      assert.equal(textures.value?.passed, true);
      console.log("context3d: texture bindings survive uploads, cube switches and MSAA copies");
      const vertices = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.vertexBindings())',
      );
      assert.equal(vertices.exception, null, JSON.stringify(vertices));
      assert.equal(vertices.value?.passed, true);
      console.log("context3d: vertex reuse preserves layouts, program switches and validation");
      const indices = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.indexBindings())',
      );
      assert.equal(indices.exception, null, JSON.stringify(indices));
      assert.equal(indices.value?.passed, true);
      console.log("context3d: index reuse survives uploads, disposal and MSAA copies");
      const pipeline = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.pipelineState())',
      );
      assert.equal(pipeline.exception, null, JSON.stringify(pipeline));
      assert.equal(pipeline.value?.passed, true);
      console.log("context3d: pipeline state survives clears, resize and MSAA copies");
      const uniforms = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.uniformUploads())',
      );
      assert.equal(uniforms.exception, null, JSON.stringify(uniforms));
      assert.equal(uniforms.value?.passed, true);
      console.log(
        "context3d: uniform reuse preserves values across updates and program replacement",
      );
      const masks = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.colorMasks())',
      );
      assert.equal(masks.exception, null, JSON.stringify(masks));
      assert.equal(masks.value?.passed, true);
      console.log("context3d: color masks preserve resolve/presentation and reuse GPU state");
      const stencil = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.stencil())',
      );
      assert.equal(stencil.exception, null, JSON.stringify(stencil));
      assert.equal(stencil.value?.passed, true);
      console.log(
        "context3d: stencil preserves presentation, reuses GPU state and releases resources",
      );
      const bytes = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.bufferBytes())',
      );
      assert.equal(bytes.exception, null, JSON.stringify(bytes));
      assert.equal(bytes.value?.passed, true);
      console.log("context3d: raw byte uploads preserve bits, reuse storage and validate indices");
      const dxtUploads = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.dxtUploads())',
      );
      assert.equal(dxtUploads.exception, null, JSON.stringify(dxtUploads));
      assert.equal(dxtUploads.value?.passed, true);
      console.log("context3d: native DXT uploads and fallback match, with and without S3TC");

      const textureBytes = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.textureBytes())',
      );
      assert.equal(textureBytes.exception, null, JSON.stringify(textureBytes));
      assert.equal(textureBytes.value?.passed, true);
      console.log(
        "context3d: texture byte uploads preserve channels, reuse staging and release resources",
      );
      const rectangles = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.rectangleTextures())',
      );
      assert.equal(rectangles.exception, null, JSON.stringify(rectangles));
      assert.equal(rectangles.value?.passed, true);
      console.log("context3d: rectangle textures reuse staging and targets without mip generation");
      for (const mode of ["native", "clamped", "missing"]) {
        const samplers = await evaluate<{ passed: boolean }>(
          `import("/repo/tests/context3d/page.ts").then(m => m.samplerStates(${JSON.stringify(mode)}))`,
        );
        assert.equal(samplers.exception, null, JSON.stringify(samplers));
        assert.equal(samplers.value?.passed, true);
      }
      console.log(
        "context3d: runtime samplers share cached handles and preserve resource lifetime",
      );
      const branches = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.branchReads())',
      );
      assert.equal(branches.exception, null, JSON.stringify(branches));
      assert.equal(branches.value?.passed, true);
      console.log(
        "context3d: branch texture reads follow runtime sampler state, linked again once a sampler",
      );
      const indirect = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.indirectConstants())',
      );
      assert.equal(indirect.exception, null, JSON.stringify(indirect));
      assert.equal(indirect.value?.passed, true);
      console.log("context3d: indexed constants reuse their bank and preserve program lifetime");
      const vertexFormats = await evaluate<{ passed: boolean }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.vertexFormats())',
      );
      assert.equal(vertexFormats.exception, null, JSON.stringify(vertexFormats));
      assert.equal(vertexFormats.value?.passed, true);
      console.log(
        "context3d: packed vertex formats normalize on GPU and preserve resource lifetime",
      );
      const lifecycle: string[] = JSON.parse(
        readFileSync(`${here}lifecycle-reference.json`, "utf8"),
      );
      for (const cancel of [false, true]) {
        const result = await evaluate<{ trace: string[]; created: number; presented: string[] }>(
          `import("/repo/tests/context3d/page.ts").then(m => m.lifecycle(${cancel}))`,
        );
        assert.equal(result.exception, null, JSON.stringify(result));
        assert.ok(result.value);
        assert.deepEqual(
          result.value.trace,
          cancel ? lifecycle.slice(0, lifecycle.indexOf("life dispose-returned 1") + 1) : lifecycle,
        );
        assert.equal(result.value.created, cancel ? 1 : 3);
        assert.deepEqual(
          result.value.presented,
          cancel ? ["ffff0000"] : ["ffff0000", "ff00ff00", "ff0000ff"],
        );
      }

      console.log("context3d: AIR lifecycle, disposed errors and cancellation of recreation ok");
      for (const cancel of ["none", "lost", "queued"]) {
        const result = await evaluate<{ passed: boolean }>(
          `import("/repo/tests/context3d/page.ts").then(m => m.recovery(${JSON.stringify(cancel)}))`,
        );
        assert.equal(result.exception, null, JSON.stringify(result));
        assert.equal(result.value?.passed, true);
        console.log(`context3d: real WebGL loss/restoration (${cancel}) ok`);
      }
      for (const fixture of [
        "Arithmetic",
        "Texturing",
        "Depth",
        "Blending",
        "ColorMask",
        "Stencil",
        "BufferBytes",
        "TextureBytes",
        "AtfTextures",
        "AtfLegacy",
        "VertexFormats",
        "ShaderMath",
        "ScalarMath",
        "PowerSigns",
        "ContextRequests",
        "ContextStartup",
        "AGALValidation",
        "ByteBudgets",
        "ResourceObjects",
        "ResourceLimits",
        "IgnoreResourceLimits",
        "FrameValidation",
        "FrameValidationFlat",
        "Reconfigure",
        "BackBuffer",
        "BackBufferLegacy",
        "Scissor",
        "Mipmaps",
        "BitmapUploads",
        "SamplerStates",
        "LodBias",
        "RectangleTextures",
        "Multisampling",
        "TargetMultisampling",
        "RenderTargets",
        "CubeTargets",
        "CubeBitmapUploads",
        "CubeTextures",
        "TemporaryMatrices",
        "IndirectConstants",
        "IndirectRange",
        "Readback",
        "BestResolution",
        "ContextArguments",
        "Profiles",
        "AGALProfiles",
        "AGALStandard",
        "BranchTextures",
        "TextureFormats",
        "MultipleTargets",
        "Refusals",
      ]) {
        const result = await evaluate<{ trace: string[] }>(
          `import("/repo/tests/context3d/page.ts").then(m => m.shaderFixture(${JSON.stringify(fixture)}))`,
        );
        assert.equal(result.exception, null, JSON.stringify(result));
        assert.deepEqual(
          result.value?.trace,
          JSON.parse(readFileSync(`${here}${fixture.toLowerCase()}-reference.json`, "utf8")),
        );
        console.log(`context3d: ${fixture} matches AIR`);
      }
      const flashLimits = await evaluate<{ trace: string[] }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.shaderFixture("IgnoreResourceLimits", true, false))',
      );
      assert.equal(flashLimits.exception, null, JSON.stringify(flashLimits));
      assert.deepEqual(flashLimits.value?.trace, [
        "ignoreresourcelimits present false",
        "ignoreresourcelimits complete",
      ]);

      // Not AIR's: it draws no back buffer larger than the stage in baselineConstrained.
      const constrained = await evaluate<{ trace: string[] }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.shaderFixture("BackBufferConstrained"))',
      );
      assert.equal(constrained.exception, null, JSON.stringify(constrained));
      const screens = (constrained.value?.trace ?? []).filter((line) => / aa\d /.test(line));
      assert.deepEqual(
        screens,
        ["2560x1440 aa0", "3840x2160 aa0", "2560x1440 aa4", "3840x2160 aa2", "64x64 aa0"].map(
          (frame) => {
            const size = frame.split(" ")[0];
            return `backbufferconstrained baselineConstrained ${frame} ff3366ff ${size} most 16384x16384`;
          },
        ),
      );
      console.log("context3d: baselineConstrained takes back buffers larger than the stage");
      const decoded = await evaluate<{ trace: string[] }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.shaderFixture("AtfTextures", false))',
      );
      assert.equal(decoded.exception, null, JSON.stringify(decoded));
      assert.deepEqual(
        decoded.value?.trace,
        JSON.parse(readFileSync(`${here}atftextures-reference.json`, "utf8")),
      );
      console.log("context3d: AtfTextures matches AIR with S3TC decoded on the CPU");
      const comparisons = await evaluate<{ trace: string[] }>(
        'import("/repo/tests/context3d/page.ts").then(m => m.shaderFixture("Comparisons"))',
      );
      assert.equal(comparisons.exception, null, JSON.stringify(comparisons));
      assert.deepEqual(comparisons.value?.trace, [
        "comparisons checks 1452",
        "comparisons complete",
      ]);
      console.log("context3d: vertex/fragment comparisons pass 1452 independent pixel checks");
      const composition: { points: number[][]; samples: string[][] } = JSON.parse(
        readFileSync(`${here}composition-reference.json`, "utf8"),
      );
      try {
        const started = await evaluate(
          'import("/repo/tests/context3d/page.ts").then(m => m.composition())',
        );
        assert.equal(started.exception, null, JSON.stringify(started));
        for (let step = 0; step < composition.samples.length; step++) {
          const advanced = await evaluate(
            `import("/repo/tests/context3d/page.ts").then(m => m.compositionStep(${step}))`,
          );
          assert.equal(advanced.exception, null, JSON.stringify(advanced));
          const capture = (await send("Page.captureScreenshot", {
            format: "png",
            clip: { x: 0, y: 0, width: 96, height: 96, scale: 1 },
          })) as { data: string };
          const png = Buffer.from(capture.data, "base64");
          writeFileSync(`${out}composition-${step}.png`, png);
          const image = decodePng(png);
          assert.equal(image.width, 96);
          assert.equal(image.height, 96);
          for (let point = 0; point < composition.points.length; point++) {
            const [x, y] = composition.points[point];
            const expected = Buffer.from(composition.samples[step][point], "hex");
            const actual = image.data.subarray((y * 96 + x) * 4, (y * 96 + x) * 4 + 4);
            for (let channel = 0; channel < 4; channel++) {
              assert.ok(
                Math.abs(actual[channel] - expected[channel]) <= 1,
                `composition step ${step}, (${x}, ${y}): ${actual} != ${expected}`,
              );
            }
          }
        }

        console.log("context3d: Stage3D composition matches AIR (9 states, 8 points each)");
      } finally {
        const closed = await evaluate(
          'import("/repo/tests/context3d/page.ts").then(m => m.closeComposition())',
        );
        assert.equal(closed.exception, null, JSON.stringify(closed));
      }
    },
    // --gpu: the machine's GPU, as SWF2ES_GPU_FLAGS and VK_DRIVER_FILES choose it, for new
    // shaders' first run on each driver; the references are SwiftShader's.
    process.argv.includes("--gpu"),
    {
      mounts: [
        ["/repo/", root],
        ["/context3d/", out],
      ],
    },
  );
}
