/**
 * Backend failures stay independent of the API that exposes them to content. "compressedSize" is
 * an older copy's of this package, whose compressed textures were 4x4 at least.
 */
export type Context3DErrorReason =
  | "disposed"
  | "backBuffer"
  | "limit"
  | "bufferAllocation"
  | "textureAllocation"
  | "nativeShader"
  | "program"
  | "indexBuffer"
  | "indexData"
  | "vertexBinding"
  | "vertexStream"
  | "vertexData"
  | "drawRange"
  | "triangleCount"
  | "textureSize"
  | "compressedSize"
  | "textureShape"
  | "texturePowerOfTwo"
  | "textureUpload"
  | "range"
  | "operation"
  | "unsupported"
  | "agalLength"
  | "agalMagic"
  | "agalVersion"
  | "agalStageMarker"
  | "agalVertexStage"
  | "agalFragmentStage"
  | "agalStage"
  | "agalTokens"
  | "agalOpcode"
  | "agalUnusedSource"
  | "agalAttributeStage"
  | "agalAttributeWrite"
  | "agalAttributeIndex"
  | "agalConstantWrite"
  | "agalConstantIndex"
  | "agalTemporaryIndex"
  | "agalTemporaryRead"
  | "agalTemporaryComponent"
  | "agalOutputRead"
  | "agalOutputIndex"
  | "agalVertexOutput"
  | "agalFragmentOutput"
  | "agalColorMask"
  | "agalVaryingIndex"
  | "agalVaryingRead"
  | "agalVaryingWrite"
  | "agalVaryingMissing"
  | "agalVaryingPartial"
  | "agalRegister"
  | "agalIndirect"
  | "agalIndirectRegister"
  | "agalIndirectSource"
  | "agalSourceEncoding"
  | "agalDiscard"
  | "agalMask"
  | "agalReserved"
  | "agalSampler"
  | "agalProfileVersion"
  | "agalOpcodeRange"
  | "agalOpcodeVersion"
  | "agalFragmentOnly"
  | "agalSamplerStage"
  | "agalSamplerRead"
  | "agalSamplerWrite"
  | "agalSamplerOperand"
  | "agalSamplerReuse"
  | "agalVectorMask"
  | "agalMatrixSwizzle"
  | "agalElse"
  | "agalEndIf"
  | "agalEmptyBranch"
  | "agalConditionDestination"
  | "agalConstantCondition"
  | "agalOpenBlock"
  | "agalScalar"
  | "agalNesting"
  | "agalConditionOutput"
  | "agalConditionTexture"
  | "agalDepthStage"
  | "agalDepthIndex"
  | "agalDepthMask"
  | "agalInstanceStage"
  | "agalInstanceWrite"
  | "agalOutputTwice"
  | "agalOutputSlots"
  | "agalConditionDerivative"
  | "agalConstants"
  | "agalNativeLength"
  | "agalSamplerIndex"
  | "agalSamplerDimension"
  | "agalSamplerMip"
  | "agalSamplerFilter"
  | "agalSamplerWrap";

/**
 * Which of the backend's errors an error is, under its brand. "samplerBias" is an older copy's
 * of this package, which had an error of its own for agalSamplerReuse.
 */
export type Context3DErrorKind =
  | "context3d"
  | "vertexOffset"
  | "scissorBounds"
  | "textureBinding"
  | "samplerBias";

/**
 * The backend's errors are told by a brand under a symbol of the global
 * registry, not by instanceof: a page may give the player a backend from
 * its own copy of this package, as the site's bundle and a page beside the
 * browser build do, whose classes are not the player's.
 */
const BRAND = Symbol.for("swf2es.context3d.error");

/** Mark `type`'s errors as `kind`'s, on its prototype. */
export function brand(type: abstract new (...args: never[]) => Error, kind: Context3DErrorKind) {
  Object.defineProperty(type.prototype, BRAND, { value: kind });
}

/** The kind of the backend's error `error` is, of any copy of this package, or null. */
export function context3DErrorKind(error: unknown): Context3DErrorKind | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  return (error as { [BRAND]?: Context3DErrorKind })[BRAND] ?? null;
}

export class Context3DError extends Error {
  readonly reason: Context3DErrorReason;
  /** What Flash's message for it names, in the places its text has them. */
  readonly values: readonly (string | number | undefined)[];

  constructor(
    reason: Context3DErrorReason,
    message: string,
    values: readonly (string | number | undefined)[] = [],
  ) {
    super(message);
    this.reason = reason;
    this.values = values;
  }
}

brand(Context3DError, "context3d");

export const isContext3DError = (error: unknown): error is Context3DError =>
  context3DErrorKind(error) === "context3d";
