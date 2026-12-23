// Stable entry for the browser runners and external diagnostics.

export { backBufferLimit } from "./checks/back-buffer.ts";
export { bitmapUploads } from "./checks/bitmap-uploads.ts";
export { branchReads } from "./checks/branch-reads.ts";
export { bufferBytes, vertexFormats } from "./checks/buffers.ts";
export { byteBudgets } from "./checks/byte-budgets.ts";
export { closeComposition, composition, compositionStep } from "./checks/composition.ts";
export { create } from "./checks/context.ts";
export { contextAttributes } from "./checks/context-attributes.ts";
export { drawState } from "./checks/draw-state.ts";
export { dxtUploads } from "./checks/dxt.ts";
export { canvasHost } from "./checks/host.ts";
export { indexBindings } from "./checks/indices.ts";
export { lifetime } from "./checks/lifetime.ts";
export { resourceLimits } from "./checks/limits.ts";
export { multisampling, targetMultisampling } from "./checks/multisampling.ts";
export { pipelineState } from "./checks/pipeline-state.ts";
export { lifecycle, recovery, shaderFixture, triangle } from "./checks/playback.ts";
export { indirectConstants, uniformUploads } from "./checks/shaders.ts";
export { colorMasks, reconfiguration, stencil } from "./checks/state.ts";
export { cubeTargets, renderTargets, targetLevels } from "./checks/targets.ts";
export { textureBindings } from "./checks/texture-bindings.ts";
export { rectangleTextures, samplerStates, textureBytes } from "./checks/textures.ts";
export { drawValidation } from "./checks/validation.ts";
export { vertexBindings } from "./checks/vertices.ts";
