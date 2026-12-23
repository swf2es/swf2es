// Stage3D for the test page's jobs that ask for it (chrome.ts's PlayerJob):
// each context @swf2es/context3d's WebGL 2 one on a canvas of its own, made
// with the options the web element makes its own with (`stage3D: true`,
// packages/web/src/stage3d-webgl.ts). The canvases are never put on the
// page: a job's captures are the stage's canvas, and a trace needs no more
// than the context.
import { WebGLContext3D } from "@swf2es/context3d/webgl";
import type { Scripting } from "@swf2es/player";
import { installContext3D } from "@swf2es/player/context3d";
import { stage3DCanvasHost } from "@swf2es/player-hosts/stage3d";

/**
 * Give `scripting` Stage3D, before it loads its libraries. The function
 * returned ends it, its WebGL contexts lost at once: a document keeps 16,
 * and plays a hundred jobs.
 */
export function installStage3D(scripting: Scripting): () => void {
  const layer = document.createElement("div");
  return installContext3D(
    scripting,
    stage3DCanvasHost(layer, () => {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
      });
      if (!gl) {
        throw new Error("WebGL 2 is unavailable");
      }

      return {
        canvas,
        context: new WebGLContext3D(gl),
        destroy: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
      };
    }),
  );
}
