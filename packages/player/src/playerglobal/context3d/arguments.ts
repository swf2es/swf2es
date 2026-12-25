// What Context3D's natives check of their arguments that needs no context: AIR's errors for
// a value it refuses.

import {
  compressedFormat,
  FRAGMENT_CONSTANTS,
  type ProgramType,
  profileLimits,
  TEXTURE_FORMATS,
  type TextureFormat,
  VERTEX_CONSTANTS,
} from "@swf2es/context3d";
import type { Scripting } from "../../scripting.js";

import type { ContextState } from "./lifecycle.js";

const BUFFER_USAGES = ["staticDraw", "dynamicDraw"] as const;
const PROGRAM_TYPES: readonly ProgramType[] = ["vertex", "fragment"];
/** The SWF version from which a compressed texture has a side of 4 at least, in Flash Player 32. */
const COMPRESSED_SIZE_FROM = 17;

/**
 * A maxBackBufferWidth or maxBackBufferHeight set: AIR takes it between the back buffer's
 * size (at least 32), in stage pixels even where it is drawn at the screen's, and the GPU's
 * limit.
 */
export function most(value: number, size: number, limit: number): number {
  return Math.min(limit, Math.max(32, size, value | 0));
}

/** The checks, throwing AIR's errors in `s`'s runtime. */
export function argumentChecks(s: Scripting) {
  /** One of the strings a parameter takes: AIR names the parameter, for null (#2007) or another. */
  const oneOf = <T extends string>(values: readonly T[], value: string | null, name: string): T => {
    if (!values.includes(value as T)) {
      throw value === null
        ? s.rt.error("TypeError", 2007, name)
        : s.rt.error("ArgumentError", 2008, name);
    }

    return value as T;
  };
  /** Whether a buffer's usage is dynamicDraw. */
  const dynamicUsage = (usage: string | null): boolean =>
    oneOf(BUFFER_USAGES, usage, "bufferUsage") === "dynamicDraw";
  /** AIR 51 refuses a negative streamingLevels (#2004) and one past the smallest level (#3711). */
  const streamingLevels = (levels: number, side: number): void => {
    if (levels < 0) {
      throw s.rt.error("Error", 2004);
    }
    if (levels > Math.floor(Math.log2(side))) {
      throw s.rt.error("ArgumentError", 3711);
    }
  };
  /**
   * The constant registers a setter writes: `count` from `first`. Every profile takes 250
   * vertex and 200 fragment registers, whatever its AGAL reads, and refuses a run that starts
   * or ends past them (#2006), a matrix's four too (Profiles.as).
   */
  const within = (stage: ProgramType, first: number, count: number): number => {
    if (
      first < 0 ||
      first + Math.max(count, 0) > (stage === "vertex" ? VERTEX_CONSTANTS : FRAGMENT_CONSTANTS)
    ) {
      throw s.rt.error("RangeError", 2006);
    }

    return count;
  };
  /** Asked for each draw's constants: a match is told without a search. */
  const programType = (type: string | null): ProgramType => {
    if (type === "vertex" || type === "fragment") {
      return type;
    }

    return oneOf(PROGRAM_TYPES, type, "programType");
  };

  const textureFormat = (format: string | null): TextureFormat =>
    oneOf(TEXTURE_FORMATS, format, "textureFormat");
  /** Refuses a format the context's profile does not have. */
  const profileFormat = (entry: ContextState, format: TextureFormat): void => {
    if (format === "rgbaHalfFloat" && !profileLimits(entry.profile).halfFloat) {
      throw s.rt.error("ArgumentError", 3759);
    }
  };
  const positiveSize = (width: number, height: number): void => {
    if (width <= 0 || height <= 0) {
      throw s.rt.error("ArgumentError", 3681);
    }
  };
  /**
   * The format of a texture or a cube, once its sides, levels and format are ones AIR takes,
   * asked in its order. `most` is the longest side, past which it is error `tooBig`.
   */
  const levelledTexture = (
    entry: ContextState,
    name: string | null,
    width: number,
    height: number,
    levels: number,
    most: number,
    tooBig: number,
  ): TextureFormat => {
    const format = textureFormat(name);
    positiveSize(width, height);
    if (width & (width - 1) || height & (height - 1)) {
      throw s.rt.error("ArgumentError", 3682);
    }
    if (width > most || height > most) {
      throw s.rt.error("ArgumentError", tooBig, most);
    }
    if (
      s.rt.swfVersion >= COMPRESSED_SIZE_FROM &&
      compressedFormat(format) &&
      (width < 4 || height < 4)
    ) {
      throw s.rt.error("ArgumentError", 3745);
    }
    profileFormat(entry, format);
    streamingLevels(levels, Math.max(width, height));

    return format;
  };

  return {
    oneOf,
    dynamicUsage,
    within,
    programType,
    textureFormat,
    profileFormat,
    positiveSize,
    levelledTexture,
  };
}
