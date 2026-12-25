import {
  type Context3DErrorReason,
  context3DErrorKind,
  isContext3DError,
  isScissorBoundsError,
  isTextureBindingError,
  isVertexOffsetError,
  type TextureBindingError,
} from "@swf2es/context3d";
import { avm2 } from "@swf2es/runtime";
import type { Scripting } from "../../scripting.js";

const ERROR_IDS: Record<Context3DErrorReason, number> = {
  disposed: 3694,
  backBuffer: 3698,
  limit: 3691,
  bufferAllocation: 3672,
  textureAllocation: 3684,
  nativeShader: 3613,
  program: 3600,
  indexBuffer: 3601,
  indexData: 3601,
  vertexBinding: 3611,
  vertexStream: 3608,
  vertexData: 3609,
  drawRange: 3603,
  triangleCount: 3602,
  textureSize: 3683,
  compressedSize: 3745,
  textureShape: 3678,
  texturePowerOfTwo: 3682,
  textureUpload: 3679,
  range: 3669,
  operation: 3699,
  unsupported: 3708,
  agalLength: 3615,
  agalMagic: 3616,
  agalVersion: 3617,
  agalStageMarker: 3618,
  agalVertexStage: 3631,
  agalFragmentStage: 3630,
  agalStage: 3619,
  agalTokens: 3629,
  agalOpcode: 3621,
  agalUnusedSource: 3636,
  agalAttributeStage: 3645,
  agalAttributeWrite: 3651,
  agalAttributeIndex: 3658,
  agalConstantWrite: 3652,
  agalConstantIndex: 3659,
  agalTemporaryIndex: 3661,
  agalTemporaryRead: 3647,
  agalTemporaryComponent: 3648,
  agalOutputRead: 3646,
  agalOutputIndex: 3660,
  agalVertexOutput: 3635,
  agalFragmentOutput: 3634,
  agalColorMask: 3701,
  agalVaryingIndex: 3657,
  agalVaryingRead: 3644,
  agalVaryingWrite: 3650,
  agalVaryingMissing: 3632,
  agalVaryingPartial: 3633,
  agalRegister: 3655,
  agalIndirect: 3639,
  agalIndirectRegister: 3640,
  agalIndirectSource: 3642,
  agalSourceEncoding: 3643,
  agalDiscard: 3703,
  agalMask: 3653,
  agalReserved: 3654,
  agalSampler: 3668,
  agalProfileVersion: 3725,
  agalOpcodeRange: 3620,
  agalOpcodeVersion: 3726,
  agalFragmentOnly: 3622,
  agalSamplerStage: 3637,
  agalSamplerRead: 3638,
  agalSamplerWrite: 3649,
  agalSamplerOperand: 3693,
  agalSamplerReuse: 3696,
  agalVectorMask: 3628,
  agalMatrixSwizzle: 3689,
  agalElse: 3752,
  agalEndIf: 3623,
  agalEmptyBranch: 3748,
  agalConditionDestination: 3627,
  agalConstantCondition: 3758,
  agalOpenBlock: 3739,
  agalScalar: 3703,
  agalNesting: 3624,
  agalConditionOutput: 3751,
  agalConditionTexture: 3741,
  agalDepthStage: 3750,
  agalDepthIndex: 3749,
  agalDepthMask: 3756,
  agalInstanceStage: 3788,
  agalInstanceWrite: 3786,
  agalOutputTwice: 3744,
  agalOutputSlots: 3775,
  agalConditionDerivative: 3742,
  agalConstants: 3625,
  agalNativeLength: 3715,
  agalSamplerIndex: 3656,
  agalSamplerDimension: 3664,
  agalSamplerMip: 3666,
  agalSamplerFilter: 3665,
  agalSamplerWrap: 3667,
};

/** The class of each error that is not an Error. */
const ERROR_CLASSES: Partial<Record<Context3DErrorReason, string>> = {
  range: "RangeError",
  drawRange: "RangeError",
  vertexData: "RangeError",
  texturePowerOfTwo: "ArgumentError",
  compressedSize: "ArgumentError",
};

/** What a draw refuses a sampler's texture for. */
const TEXTURE_IDS: Record<TextureBindingError["reason"], number> = {
  feedback: 3604,
  unuploaded: 3605,
  format: 3763,
  missing: 3663,
  conflicting: 3695,
  unused: 3697,
  mipmaps: 3700,
  streaming: 3713,
  wrap: 3753,
  dimension: 3754,
  rectangleMip: 3755,
};

/** The natives that fail silently, doing nothing, unless enableErrorChecking is on. */
const UNCHECKED = new Set([
  "flash.display3D::Context3D#clear",
  "flash.display3D::Context3D#drawTriangles",
  "flash.display3D::Context3D#present",
]);

interface FlashError {
  readonly id: number;
  /** Its class. */
  readonly kind: string;
  /** What its message names. */
  readonly values: readonly (string | number | undefined)[];
}

/**
 * A backend failure's Flash error. Null for what is no such failure, and for a reason this
 * player does not know, which a newer copy of the backend's package may give.
 */
export function flashError(error: unknown, swfVersion: number): FlashError | null {
  if (isContext3DError(error)) {
    if (!Object.hasOwn(ERROR_IDS, error.reason)) {
      return null;
    }

    return {
      id: ERROR_IDS[error.reason],
      kind: ERROR_CLASSES[error.reason] ?? "Error",
      values: error.values ?? [],
    };
  }
  if (isVertexOffsetError(error)) {
    return { id: 3610, kind: "RangeError", values: [error.stream] };
  }
  if (isScissorBoundsError(error)) {
    return { id: 3706, kind: "Error", values: [] };
  }
  if (isTextureBindingError(error) && Object.hasOwn(TEXTURE_IDS, error.reason)) {
    // AIR's message for a format changed at SWF 19.
    const id = error.reason === "format" && swfVersion < 19 ? 3606 : TEXTURE_IDS[error.reason];

    return { id, kind: "Error", values: [error.sampler, error.other] };
  }
  if (context3DErrorKind(error) === "samplerBias") {
    return { id: ERROR_IDS.agalSamplerReuse, kind: "Error", values: [] };
  }

  return null;
}

/** Names on the console what a Context3D call refused: `call`, its native's name, and why. */
export type TellRefusal = (call: string, why: string, id: number) => void;

/**
 * The SWF sees only Flash's error, its number and no more, or none with error checking off. The
 * console names the call and what it refused, once each, so a report says what to fix.
 */
export function refusalTeller(s: Scripting): TellRefusal {
  const told = new Set<string>();
  return (call, why, id) => {
    const said = `${call}: ${why} (Error #${id})`;
    if (!told.has(said)) {
      told.add(said);
      s.warn(`swf2es: ${said}`);
    }
  };
}

/** Only known backend failures become Flash errors; programming errors still surface. */
export function translateErrors(
  natives: avm2.Natives,
  s: Scripting,
  tell: TellRefusal = refusalTeller(s),
): void {
  const keys = Object.keys(natives);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const native = natives[key](s.rt);
    const unchecked = UNCHECKED.has(key);
    // Fixed arguments avoid an array allocation in native draw/state calls.
    natives[key] = avm2.plain(function (
      this: avm2.Value,
      a: avm2.Value,
      b: avm2.Value,
      c: avm2.Value,
      d: avm2.Value,
      e: avm2.Value,
      f: avm2.Value,
      g: avm2.Value,
      h: avm2.Value,
    ): avm2.Value {
      try {
        return native.call(this, a, b, c, d, e, f, g, h);
      } catch (error) {
        const flash = flashError(error, s.rt.swfVersion);
        if (flash) {
          const { id, kind, values } = flash;
          tell(key, (error as Error).message, id);
          if (unchecked && !(this as { $checking?: boolean }).$checking) {
            return undefined;
          }

          throw s.rt.error(kind, id, ...values);
        }

        throw error;
      }
    });
  }
}
