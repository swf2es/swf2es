// Where a frame's time goes that shows much for the first time, as a hard
// cut of a long animation does: each part of preparing and drawing it timed
// apart from what it calls, by wrapping what the page's player and view have,
// with nothing added to their own code. The page's clock tells 5 µs apart
// (serve.ts isolates it), and the wraps cost a busy frame some tenths of a
// ms, most of them in `walk`: compare the parts, and time without them.
import type { Player } from "@swf2es/player";
import type { RenderView } from "@swf2es/player/scene";

/** What a part's ms are spent on, in the order bench.ts prints them. */
export const FIRST_SHOWN_PARTS: Record<string, string> = {
  tags: "shapes' tags read into paths",
  morphs: "morphs blended at a new ratio",
  parts: "fills gathered into parts, in JavaScript",
  fills: "fills tessellated, in the module",
  strokes: "lines found or packed, in JavaScript",
  lines: "lines built, in the module",
  geometries: "geometries added and measured",
  glyphs: "glyphs' fills, tessellated and added",
  place: "the atlas: vertices and indices staged",
  upload: "the atlas: its stagings uploaded",
  grow: "the atlas: made larger as it lies",
  repack: "the atlas: packed again, uploads and all",
  merge: "small geometries copied into the runs' stream",
  stream: "the runs' stream uploaded",
  paints: "bitmaps decoded, and paints' textures asked for",
  texels: "textures uploaded",
  programs: "programs compiled and linked",
  advance: "the rest of the timeline and its scripts",
  walk: "the rest of the walk and the plan",
  execute: "the rest of the draws",
  gl: "the wait for the GPU",
};

type Method = (...args: unknown[]) => unknown;

export interface FirstShown {
  /** What is not within a wrapped part is `part`'s from now on, null for nobody's. */
  enter(part: string | null): void;
  /** Each part's ms since the last read, and the counts of what was made. */
  read(): Record<string, number>;
}

export function firstShown(player: Player, view: RenderView): FirstShown {
  let times: Record<string, number> = {};
  /** The parts open, each within the one before; what is spent is the last one's alone. */
  const open: (string | null)[] = [null];
  let since = performance.now();
  const charge = () => {
    const now = performance.now();
    const part = open[open.length - 1];
    if (part !== null) {
      times[part] = (times[part] ?? 0) + now - since;
    }

    since = now;
  };
  const count = (name: string, by = 1) => {
    times[name] = (times[name] ?? 0) + by;
  };
  const push = (part: string | null) => {
    charge();
    open.push(part);
  };
  const pop = () => {
    charge();
    open.pop();
  };
  /** Parts that keep what they call as their own. */
  const whole = new Set(["glyphs", "grow", "repack", "programs"]);
  const wrap = (
    object: unknown,
    method: string,
    part: string,
    each?: (args: unknown[]) => void,
  ) => {
    const target = object as Record<string, unknown>;
    const original = target[method] as Method | undefined;
    if (typeof original !== "function") {
      throw new Error(`no ${method} to time`);
    }

    target[method] = function (this: unknown, ...args: unknown[]) {
      each?.(args);
      if (whole.has(open[open.length - 1] ?? "")) {
        return original.apply(this, args);
      }

      push(part);
      try {
        return original.apply(this, args);
      } finally {
        pop();
      }
    };
  };

  const characters = [...player.library.characters.values()];
  const shape = characters.find((c) => c.type === "shape");
  if (shape) {
    const kind = Object.getPrototypeOf(shape) as object;
    const layers = Object.getOwnPropertyDescriptor(kind, "layers")?.get as Method;
    const timed = { layers };
    wrap(timed, "layers", "tags");
    Object.defineProperty(kind, "layers", {
      configurable: true,
      get(this: { layered: unknown }) {
        // Nothing but a field once they are made.
        if (this.layered) {
          return this.layered;
        }

        count("shapesRead");
        return timed.layers.call(this);
      },
    });
    const { pathsAt } = kind as { pathsAt: Method };
    const again = { pathsAt };
    wrap(again, "pathsAt", "tags", () => count("shapesReadAgain"));
    (kind as { pathsAt: Method }).pathsAt = function (this: { paths: unknown }, slot) {
      return (this.paths ? pathsAt : again.pathsAt).call(this, slot);
    };
  }

  for (const character of characters) {
    if (character.type !== "morph") {
      continue;
    }

    // A miss blends, which ends as the blend is kept (display/morph.ts).
    const { blends } = character;
    const get = blends.get.bind(blends);
    const set = blends.set.bind(blends);
    blends.get = (ratio) => {
      const found = get(ratio);
      if (!found) {
        count("morphsBlended");
        push("morphs");
      }

      return found;
    };
    blends.set = (ratio, blended) => {
      if (open[open.length - 1] === "morphs") {
        pop();
      }

      return set(ratio, blended);
    };
  }

  const inner = view as unknown as {
    parts: object;
    lineCache: object;
    tessellator: { lines: object };
    geometries: object;
    paints: object;
    backend: { atlas: object; draws: { batches: object } };
    gl: object;
  };
  wrap(inner.parts, "partsOf", "parts");
  wrap(inner.parts, "glyphGeometry", "glyphs");
  wrap(inner.tessellator, "layer", "fills", () => count("layersFilled"));
  wrap(inner.lineCache, "take", "strokes");
  wrap(inner.tessellator.lines, "build", "lines", () => count("linesBuilt"));
  wrap(inner.geometries, "add", "geometries", () => count("geometriesAdded"));
  wrap(inner.paints, "paintTexture", "paints");
  wrap(inner.backend, "execute", "execute");
  const { atlas } = inner.backend;
  const { batches } = inner.backend.draws;
  wrap(atlas, "place", "place");
  if ("grow" in atlas) {
    // Not in a build before it grew (--checkout).
    wrap(atlas, "grow", "grow", () => count("grows"));
  }

  wrap(atlas, "repack", "repack", () => count("repacks"));
  wrap(atlas, "flushVertices", "upload");
  wrap(atlas, "flushIndices", "upload");
  wrap(batches, "add", "merge");
  wrap(batches, "upload", "stream");
  for (const method of ["texImage2D", "texSubImage2D", "compressedTexImage2D"]) {
    wrap(inner.gl, method, "texels");
  }

  const gl = inner.gl as { bufferSubData: Method };
  const { bufferSubData } = gl;
  gl.bufferSubData = (...args) => {
    const [, , data, , length] = args as [number, number, Uint32Array, number?, number?];
    const from = open[open.length - 1];
    count(from === "stream" ? "streamKB" : "atlasKB", ((length ?? data.length) * 4) / 1000);
    return bufferSubData.apply(gl, args);
  };

  for (const method of [
    "compileShader",
    "getShaderParameter",
    "linkProgram",
    "getProgramParameter",
    "getActiveUniform",
    "getUniformLocation",
  ]) {
    wrap(inner.gl, method, "programs");
  }

  return {
    enter(part) {
      charge();
      open.length = 1;
      open[0] = part;
    },
    read() {
      charge();
      const out = times;
      times = {};
      return out;
    },
  };
}
