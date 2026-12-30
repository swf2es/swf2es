// AGAL 1, 2 and 3 to GLSL ES 3.00, with AIR's validation.
// Format: https://github.com/adobe/glsl2agal/blob/master/agalassembler/agal.h
// Each version's registers and rules are as AIR 51 enforces them (tests/context3d/AGALProfiles.as).
import { type Profile, profileLimits, VERTEX_CONSTANTS } from "./backend.js";
import { Context3DError, type Context3DErrorReason } from "./errors.js";

export type ProgramType = "vertex" | "fragment";

export interface SamplerSource {
  index: number;
  /** What the sampler reads: 0 RGBA, 1 DXT1 ("compressed"), 2 DXT5 ("compressedAlpha"). */
  format: number;
  filter: number;
  /** AGAL's wrap: 0 clamp, 1 repeat, 2 clamp_u_repeat_v, 3 repeat_u_clamp_v. */
  wrap: number;
  mip: number;
  cube: boolean;
  ignore: boolean;
  bias: number;
}

export interface ShaderSource {
  source: string;
  /** Written lanes for vertex programs, read lanes for fragment programs. */
  varyings: Uint8Array;
  attributes: number[];
  constants: number[];
  indirect: boolean;
  samplers: SamplerSource[];
  /** Colour outputs a fragment program writes, oc0 up: 1 to 4. */
  outputs: number;
  /**
   * The samplers a conditional reads inside its branch, at level 0 alone: right while their
   * state filters between no mip levels and is not anisotropic, as their flags say. A draw
   * that finds another state there (setSamplerStateAt after setProgram) needs the program
   * translated again with them in `derivatives`.
   */
  level: number;
}

/** The registers each AGAL version has, and how long its programs may be. */
interface Registers {
  attributes: number;
  vertexConstants: number;
  fragmentConstants: number;
  temporaries: number;
  varyings: number;
  samplers: number;
  outputs: number;
  depth: boolean;
  tokens: number;
}

function registers(version: number, profile: Profile): Registers {
  if (version === 1) {
    return {
      attributes: 8,
      vertexConstants: 128,
      fragmentConstants: 28,
      temporaries: profile === "baselineConstrained" ? 7 : 8,
      varyings: 8,
      samplers: 8,
      outputs: 1,
      depth: false,
      tokens: 200,
    };
  }

  const constrained = profile === "standardConstrained";
  return {
    attributes: version === 2 ? 8 : 16,
    vertexConstants: VERTEX_CONSTANTS,
    fragmentConstants: version === 2 ? 64 : 200,
    temporaries: 26,
    varyings: constrained ? 8 : 10,
    samplers: constrained ? 8 : 16,
    outputs: constrained ? 1 : 4,
    depth: !constrained,
    tokens: version === 2 ? 1024 : 2048,
  };
}

const SUPPORTED = new Set([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x12, 0x13, 0x14,
  0x15, 0x16, 0x17, 0x18, 0x19, 0x27, 0x28, 0x29, 0x2a, 0x2c, 0x2d,
]);
/** ddx, ddy and the conditionals: ife, ine, ifg, ifl, els and eif. */
const VERSION2 = new Set([0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x21]);
const UNARY = new Set([
  0, 5, 8, 9, 0x0a, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x14, 0x15, 0x16, 0x1a, 0x1b, 0x27,
]);
/** ddx, ddy, kil and tex. */
const FRAGMENT_ONLY = new Set([0x1a, 0x1b, 0x27, 0x28]);
/** Those that make a vector of three, and may write only the whole of it: nrm, crs, m33, m43. */
const THREE_COMPONENTS = new Set([0x0e, 0x11, 0x17, 0x19]);
const COMPARISONS = ["==", "!=", ">", "<"];
/** The opcodes as AIR's errors name them, from mov; it has no name for "___". */
const NAMES = (
  "mov add sub mul div rcp min max frc sqt rsq pow log exp nrm sin cos crs dp3 dp4 abs neg sat " +
  "m33 m44 m43 ddx ddy ife ine ifg ifl els eif ___ ___ ___ ___ ted kil tex sge slt sgn seq sne tld"
).split(" ");
/** The newest AGAL version AIR knows, though no profile here takes it: a later one is none. */
const NEWEST = 4;
/** The bits of a source operand's second word that are to be 0 in every operand. */
const RESERVED = 0x7ffcf0f0;
const DESTINATION = "destination operand";
/** The source operand that is `offset` bytes into a program: each instruction's are at 8 and 16. */
const sourceName = (offset: number): string => `source operand ${((offset - 7) % 24) / 8}`;
/** The offsets an indirect read may add to its address: AIR reads 0 for one past them. */
const INDIRECT_OFFSETS = 128;
/** The constants of a program that reads some indirectly, which reach them all in every version. */
const BANK = `uniform vec4 vc[${VERTEX_CONSTANTS}];`;
/** The instructions a baselineConstrained fragment program may have. */
const CONSTRAINED_FRAGMENT = 96;
/** The deepest AIR nests conditionals. */
const NESTING = 4;

/** A conditional being translated: its predicate, and what was written before and in it. */
interface Block {
  predicate: string;
  condition: string;
  parent: string;
  otherwise: boolean;
  instructions: number;
  temporaries: Uint8Array;
  varyings: Uint8Array;
}

export function translate(
  bytes: Uint8Array,
  stage: ProgramType,
  profile: Profile = "baseline",
  /** The samplers whose reads in conditionals take derivatives whatever their flags say. */
  derivatives = 0,
): ShaderSource {
  return translateShader(bytes, stage, profile, derivatives, false);
}

/** WebGL packs direct constants for bulk uploads. Standalone translation keeps named uniforms. */
export function translateShader(
  bytes: Uint8Array,
  stage: ProgramType,
  profile: Profile,
  derivatives: number,
  pack: boolean,
): ShaderSource {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The instruction translated, from 1, and which of its operands: what an error names.
  let token = 0;
  let operand = "";
  /**
   * An error with what AIR's message of it names: the program, the operand (or `what`), the
   * instruction and `value`. The checks are in AIR's order, so that a program with several
   * faults is refused for the same one.
   */
  const refusal = (
    reason: Context3DErrorReason,
    message: string,
    what: string | number = operand,
    value?: number,
  ): Context3DError =>
    new Context3DError(
      reason,
      token ? `${message}, instruction ${token} of the ${stage} program` : message,
      [stage, what, token, value],
    );
  if (bytes.length < 31) {
    throw refusal("agalLength", "AGAL program too short");
  }
  if (bytes[0] !== 0xa0) {
    throw refusal("agalMagic", "Invalid AGAL magic byte");
  }

  // AIR takes version 0 as 1.
  const version = data.getUint32(1, true) || 1;
  if (version > NEWEST) {
    throw refusal("agalVersion", `Unknown AGAL version ${version}`, NEWEST);
  }
  if (version > profileLimits(profile).agal) {
    throw refusal(
      "agalProfileVersion",
      `AGAL version ${version} is not valid in the ${profile} profile`,
      version,
    );
  }
  if (bytes[5] !== 0xa1) {
    throw refusal("agalStageMarker", "Invalid AGAL stage marker");
  }
  if (bytes[6] > 1) {
    throw refusal("agalStage", "Invalid AGAL shader type");
  }

  const limits = registers(version, profile);
  // Bytes past the last whole instruction are not read.
  const tokens = Math.floor((bytes.length - 7) / 24);
  const end = 7 + tokens * 24;
  if (tokens > limits.tokens) {
    throw refusal("agalTokens", "Too many AGAL instructions", limits.tokens + 1);
  }
  if (bytes[6] !== (stage === "vertex" ? 0 : 1)) {
    throw refusal(
      stage === "vertex" ? "agalVertexStage" : "agalFragmentStage",
      "Invalid AGAL shader type",
    );
  }

  // Direct-only shaders keep their sparse uniform uploads. An indirect shader
  // shares one bank for direct and indexed reads, without duplicate uniforms.
  let indirect = false;
  for (let offset = 7; offset < end; offset += 24) {
    const opcode = data.getUint32(offset, true);
    if (
      data.getUint32(offset + 12, true) >>> 31 ||
      (!UNARY.has(opcode) && opcode !== 0x28 && data.getUint32(offset + 20, true) >>> 31)
    ) {
      indirect = true;
    }
  }

  const names = new Map<string, string>();
  const attributes = new Set<number>();
  const constants = new Set<number>();
  const samplers = new Map<number, SamplerSource>();
  const lines: string[] = [];
  const components = "xyzw";
  let output = 0;
  let outputs = 0;
  let temporaries: Uint8Array = new Uint8Array(limits.temporaries);
  let varyings: Uint8Array = new Uint8Array(limits.varyings);
  const blocks: Block[] = [];
  let hoisted = 0;
  let level = 0;
  const readTemporary = (index: number, mask: number): void => {
    if (!temporaries[index]) {
      throw refusal("agalTemporaryRead", "AGAL temporary read before writing");
    }
    if ((temporaries[index] & mask) !== mask) {
      throw refusal("agalTemporaryComponent", "AGAL temporary component read before writing");
    }
  };
  const register = (type: number, index: number, write: boolean): string => {
    let name: string;
    let declaration: string;
    switch (type) {
      case 0:
        if (index >= limits.attributes) {
          throw refusal("agalAttributeIndex", "AGAL attribute index out of bounds");
        }
        if (write) {
          throw refusal("agalAttributeWrite", "AGAL attribute written");
        }
        if (stage !== "vertex") {
          throw refusal("agalAttributeStage", "AGAL attribute in a fragment program");
        }
        name = `va${index}`;
        declaration = `layout(location = ${index}) in vec4 ${name};`;
        attributes.add(index);
        break;
      case 1:
        if (index >= (stage === "vertex" ? limits.vertexConstants : limits.fragmentConstants)) {
          throw refusal("agalConstantIndex", "AGAL constant index out of bounds");
        }
        if (write) {
          throw refusal("agalConstantWrite", "AGAL constant written");
        }

        if (indirect && stage === "vertex") {
          names.set("vc", BANK);
          return `vc[${index}]`;
        }

        name = `${stage === "vertex" ? "vc" : "fc"}${index}`;
        declaration = `uniform vec4 ${name};`;
        constants.add(index);
        break;
      case 2:
        if (index >= limits.temporaries) {
          throw refusal("agalTemporaryIndex", "AGAL temporary index out of bounds");
        }
        name = `t${index}`;
        declaration = `vec4 ${name};`;
        break;
      case 3:
        if (index >= (stage === "vertex" ? 1 : limits.outputs)) {
          throw refusal("agalOutputIndex", "AGAL output index out of bounds");
        }
        if (!write) {
          throw refusal("agalOutputRead", "AGAL output read");
        }
        if (index === 0) {
          return "result";
        }

        name = `result${index}`;
        declaration = `vec4 ${name} = vec4(0.0);`;
        break;
      case 4:
        if (index >= limits.varyings) {
          throw refusal("agalVaryingIndex", "AGAL varying index out of bounds");
        }
        if (write !== (stage === "vertex")) {
          throw write
            ? refusal("agalVaryingWrite", "AGAL varying written in a fragment program")
            : refusal("agalVaryingRead", "AGAL varying read in a vertex program");
        }
        name = `v${index}`;
        declaration = `${stage === "vertex" ? "out" : "in"} vec4 ${name};`;
        break;
      case 5:
        // A texture read's own sampler never comes here.
        if (stage === "fragment" && index >= limits.samplers) {
          throw refusal("agalSamplerIndex", "AGAL sampler index out of bounds");
        }
        if (write) {
          throw refusal("agalSamplerWrite", "AGAL sampler written");
        }

        throw stage === "vertex"
          ? refusal("agalSamplerStage", "AGAL sampler in a vertex program")
          : refusal("agalSamplerRead", "AGAL sampler read as a value");
      case 6:
        if (stage === "vertex") {
          throw refusal("agalDepthStage", "AGAL depth output in a vertex program");
        }
        if (!limits.depth || index !== 0) {
          throw refusal("agalDepthIndex", "AGAL depth output index out of bounds");
        }
        if (!write) {
          throw refusal("agalRegister", "AGAL depth output read");
        }
        name = "depth";
        declaration = "vec4 depth = vec4(0.0);";
        break;
      case 7:
        if (write) {
          throw refusal("agalInstanceWrite", "AGAL instance id written");
        }
        if (stage !== "vertex") {
          throw refusal("agalInstanceStage", "AGAL instance id in a fragment program");
        }
        // AIR reads the instance id from vertex stream 15, which a draw must bind (#3611).
        name = "va15";
        declaration = "layout(location = 15) in vec4 va15;";
        attributes.add(15);
        break;
      default:
        throw refusal("agalRegister", "Unknown AGAL register");
    }

    names.set(name, declaration);
    return name;
  };

  const source = (offset: number, row = 0): string => {
    const low = data.getUint32(offset, true);
    const high = data.getUint32(offset + 4, true);
    operand = sourceName(offset);
    if (high & RESERVED) {
      throw refusal("agalReserved", "AGAL operand's reserved bits set");
    }

    let name: string;
    if (high >>> 31) {
      const type = (high >>> 8) & 15;
      const component = (high >>> 16) & 3;
      const add = (low >>> 16) & 255;
      if (stage !== "vertex") {
        throw refusal("agalIndirect", "AGAL indirect read in a fragment program");
      }
      if ((high & 15) !== 1) {
        // A register that may not be read here at all is refused as such.
        register(high & 15, low & 65535, false);
        throw refusal("agalIndirectRegister", "AGAL indirect read of no constant");
      }
      if (type > 2 && type !== 6) {
        throw refusal("agalIndirectSource", "AGAL indirect read by an unsupported register");
      }

      const index = register(type, low & 65535, false);
      if (type === 2) {
        readTemporary(low & 65535, 1 << component);
      }
      names.set("vc", BANK);
      name =
        add < INDIRECT_OFFSETS
          ? `readConstant(${index}.${components[component]}, ${add + row}.0)`
          : "vec4(0.0)";
    } else {
      if (high >>> 8 || ((low >>> 16) & 255) !== 0) {
        throw refusal("agalSourceEncoding", "AGAL indirect fields in a direct read");
      }

      name = register(high & 15, (low & 65535) + row, false);
    }

    const swizzle = low >>> 24;
    let lanes = "";
    let readMask = 0;
    for (let c = 0; c < 4; c++) {
      const lane = (swizzle >>> (c * 2)) & 3;
      lanes += components[lane];
      readMask |= 1 << lane;
    }
    if (!(high >>> 31)) {
      const type = high & 255;
      const index = (low & 65535) + row;
      if (type === 2) {
        // Of a matrix AIR looks at the first row alone.
        if (row === 0) {
          readTemporary(index, readMask);
        }
      } else if (type === 4) {
        varyings[index] |= readMask;
      }
    }

    return `${name}.${lanes}`;
  };

  /** The operand at `offset`, which a kil or a conditional takes one component of. */
  const scalarSource = (offset: number): string => {
    if (!scalar(offset)) {
      throw refusal("agalScalar", "AGAL operand must be scalar", sourceName(offset));
    }

    return source(offset);
  };

  /** Refuses the operand at `offset` of an instruction that takes none there, unless it is 0. */
  const unusedSource = (offset: number): void => {
    if (data.getUint32(offset, true) || data.getUint32(offset + 4, true)) {
      throw refusal("agalUnusedSource", "Unused AGAL operand not 0", sourceName(offset));
    }
  };

  /** The sampler a texture read names at `offset`, with the properties its other reads gave it. */
  const samplerOperand = (offset: number): SamplerSource => {
    const low = data.getUint32(offset, true);
    const high = data.getUint32(offset + 4, true);
    operand = sourceName(offset);
    if ((high & 255) !== 5) {
      throw refusal("agalSamplerOperand", "AGAL texture read of no sampler");
    }

    const index = low & 65535;
    const bias = data.getInt8(offset + 2) / 8;
    const format = (high >>> 8) & 15;
    const dimension = (high >>> 12) & 15;
    const special = (high >>> 16) & 15;
    const wrap = (high >>> 20) & 15;
    const mip = (high >>> 24) & 15;
    const filter = high >>> 28;
    if (index >= limits.samplers) {
      throw refusal("agalSamplerIndex", "AGAL sampler index out of bounds");
    }
    if (dimension > 1) {
      throw refusal("agalSamplerDimension", "Unknown AGAL sampler dimension", operand, dimension);
    }
    if (filter > 5) {
      throw refusal("agalSamplerFilter", "Unknown AGAL sampler filter", operand, filter);
    }
    if (mip > 2) {
      throw refusal("agalSamplerMip", "Unknown AGAL sampler mipmap mode", operand, mip);
    }
    if (wrap > 3) {
      throw refusal("agalSamplerWrap", "Unknown AGAL sampler wrapping", operand, wrap);
    }
    // Of the special flags only ignoresampler: AIR refuses centroid and single.
    if (special & ~4) {
      throw refusal("agalSampler", "Unsupported AGAL sampler flag", operand, special);
    }

    const cube = dimension === 1;
    const previous = samplers.get(index);
    // The one property that reads of a sampler may differ in.
    const ignore = (special & 4) !== 0 || (previous?.ignore ?? false);
    if (
      previous &&
      (previous.format !== format ||
        previous.filter !== filter ||
        previous.wrap !== wrap ||
        previous.mip !== mip ||
        previous.cube !== cube ||
        previous.bias !== bias)
    ) {
      throw refusal("agalSamplerReuse", "AGAL sampler read again with other properties");
    }

    const read = { index, format, filter, wrap, mip, cube, ignore, bias };
    samplers.set(index, read);
    names.set(`fs${index}`, `uniform ${cube ? "samplerCube" : "sampler2D"} fs${index};`);

    return read;
  };

  const noDestination = (dest: number, opcode: number): void => {
    if (dest !== 0) {
      throw refusal(
        "agalConditionDestination",
        `AGAL ${NAMES[opcode]} with a destination`,
        NAMES[opcode],
      );
    }
  };

  const constantOperands = (): Context3DError =>
    refusal("agalConstants", "AGAL operands are both constants", token);

  const scalar = (offset: number): boolean => {
    const swizzle = data.getUint32(offset, true) >>> 24;
    return swizzle === (swizzle & 3) * 0x55;
  };

  for (let offset = 7; offset < end; offset += 24) {
    const opcode = data.getUint32(offset, true);
    token++;
    if (opcode > 0x2e) {
      throw refusal("agalOpcodeRange", "AGAL opcode out of range", opcode);
    }

    const opcodeName = NAMES[opcode];
    // tld, a vertex texture read AIR names but does not do: its sampler is refused first.
    if (opcode === 0x2e && stage === "vertex") {
      throw refusal(
        "agalSamplerStage",
        "AGAL sampler in a vertex program",
        sourceName(offset + 16),
      );
    }
    // Unsupported instructions may have no destination or a sampler operand;
    // do not misreport those layouts as malformed arithmetic registers.
    if (!SUPPORTED.has(opcode) && !VERSION2.has(opcode)) {
      throw refusal("agalOpcode", `Unsupported AGAL opcode ${opcodeName}`, opcodeName);
    }
    if (FRAGMENT_ONLY.has(opcode) && stage !== "fragment") {
      throw refusal("agalFragmentOnly", `AGAL ${opcodeName} in a vertex program`, opcodeName);
    }
    if (VERSION2.has(opcode) && version < 2) {
      throw refusal("agalOpcodeVersion", `AGAL ${opcodeName} needs version 2`, opcodeName);
    }

    const dest = data.getUint32(offset + 4, true);
    const block = blocks[blocks.length - 1];
    if (opcode === 0x20 || opcode === 0x21) {
      unusedSource(offset + 8);
      unusedSource(offset + 16);
      noDestination(dest, opcode);
      if (!block) {
        throw refusal(opcode === 0x20 ? "agalElse" : "agalEndIf", "AGAL else or eif without if");
      }
      if (opcode === 0x20 && block.otherwise) {
        throw refusal("agalElse", "AGAL else chain broken");
      }
      if (!block.instructions) {
        throw refusal("agalEmptyBranch", "Empty AGAL conditional branch");
      }

      if (opcode === 0x20) {
        // The else branch starts from what was written before the if.
        block.otherwise = true;
        temporaries = block.temporaries.slice();
        varyings = block.varyings.slice();
        block.instructions = 0;
        block.predicate = `p${offset}`;
        lines.push(`bool ${block.predicate} = ${block.parent}!${block.condition};`);
        continue;
      }

      // After the eif AIR counts what the else branch wrote, or, with none, what was written
      // before the if: an if branch's writes alone are not.
      if (!block.otherwise) {
        temporaries = block.temporaries;
        varyings = block.varyings;
      }
      blocks.pop();
      continue;
    }

    if (opcode >= 0x1c && opcode <= 0x1f) {
      const a = scalarSource(offset + 8);
      const b = scalarSource(offset + 16);
      if (
        data.getUint32(offset + 8, true) === data.getUint32(offset + 16, true) &&
        data.getUint32(offset + 12, true) === data.getUint32(offset + 20, true)
      ) {
        throw refusal("agalConstantCondition", "AGAL conditional of an operand and itself");
      }
      noDestination(dest, opcode);
      if (blocks.length === NESTING) {
        throw refusal("agalNesting", "AGAL conditionals nested too deep");
      }

      if (block) {
        block.instructions++;
      }
      // Both branches run for every pixel and only their writes are predicated, as
      // Direct3D's predication runs them: derivatives stay defined.
      const parent = block ? `${block.predicate} && ` : "";
      const condition = `c${offset}`;
      const name = `p${offset}`;
      lines.push(`bool ${condition} = ${a}.x ${COMPARISONS[opcode - 0x1c]} ${b}.x;`);
      lines.push(`bool ${name} = ${parent}${condition};`);
      blocks.push({
        predicate: name,
        condition,
        parent,
        otherwise: false,
        instructions: 0,
        temporaries: temporaries.slice(),
        varyings: varyings.slice(),
      });
      continue;
    }

    const unary = UNARY.has(opcode);
    if (block) {
      block.instructions++;
    }

    if (opcode === 0x27) {
      const a = scalarSource(offset + 8);
      unusedSource(offset + 16);
      if ((data.getUint32(offset + 12, true) & 15) === 1) {
        throw constantOperands();
      }
      noDestination(dest, opcode);

      const p = block ? `${block.predicate} && ` : "";
      lines.push(`if (${p}${a}.x < 0.0) { discard; }`);
      continue;
    }

    const a = source(offset + 8);
    let b = "";
    let sampler: SamplerSource | null = null;
    if (unary) {
      unusedSource(offset + 16);
    } else if (opcode === 0x28) {
      sampler = samplerOperand(offset + 16);
    } else {
      b = source(offset + 16);
    }

    // Two constants, or the one of an instruction that takes one, AIR wants precomputed.
    if (
      opcode !== 0 &&
      opcode !== 0x28 &&
      (data.getUint32(offset + 12, true) & 15) === 1 &&
      (unary || (data.getUint32(offset + 20, true) & 15) === 1)
    ) {
      throw constantOperands();
    }

    operand = DESTINATION;
    if ((dest >>> 20) & 15) {
      throw refusal("agalReserved", "AGAL destination's reserved bits set");
    }

    const mask = (dest >>> 16) & 15;
    const targetType = dest >>> 24;
    const targetIndex = dest & 65535;
    const target = register(targetType, targetIndex, true);
    if (targetType === 3 && stage === "fragment") {
      if (mask !== 15) {
        throw refusal("agalColorMask", "AGAL color output must write all components");
      }
      if (outputs & (1 << targetIndex)) {
        throw refusal("agalOutputTwice", "AGAL color output written twice");
      }
    }
    if (targetType === 6 && mask !== 1) {
      throw refusal("agalDepthMask", "AGAL depth output must write only x");
    }
    if (mask === 0) {
      throw refusal("agalMask", "AGAL write mask is zero");
    }
    if ((targetType === 3 || targetType === 6) && blocks.length) {
      throw refusal("agalConditionOutput", "AGAL outputs cannot be written in conditionals");
    }
    if (opcode >= 0x17 && opcode <= 0x19 && data.getUint32(offset + 16, true) >>> 24 !== 0xe4) {
      throw refusal("agalMatrixSwizzle", `AGAL ${opcodeName} with a swizzled matrix`, opcodeName);
    }
    if (THREE_COMPONENTS.has(opcode) && mask !== 7) {
      throw refusal("agalVectorMask", `AGAL ${opcodeName} must write xyz`, opcodeName);
    }
    if (opcode === 0x28 && block && (data.getUint32(offset + 12, true) & 15) !== 4) {
      throw refusal(
        "agalConditionTexture",
        "AGAL texture reads in conditionals take only varyings",
      );
    }
    if ((opcode === 0x1a || opcode === 0x1b) && block) {
      throw refusal("agalConditionDerivative", "AGAL ddx and ddy in a conditional");
    }

    // AIR differs for overlaps that shuffle written lanes. Replicating the
    // destination lane for a scalar write is safe; unused lanes do not matter.
    if (opcode === 5 || opcode === 9 || opcode === 0x0b || opcode === 0x0c || opcode === 0x0d) {
      for (let operand = offset + 8; operand <= offset + (unary ? 8 : 16); operand += 8) {
        const low = data.getUint32(operand, true);
        if (data.getUint32(operand + 4, true) === dest >>> 24 && (low & 65535) === (dest & 65535)) {
          for (let lane = 0; lane < 4; lane++) {
            if (mask & (1 << lane) && ((low >>> (24 + lane * 2)) & 3) !== lane) {
              throw refusal("unsupported", "Unsupported AGAL swizzled scalar-math overlap");
            }
          }
        }
      }
    }

    let expression: string;
    // A texture read that takes derivatives: made before its branch, not in it.
    let derived = false;
    switch (opcode) {
      case 0:
        expression = a;
        break;
      case 1:
        expression = `(${a} + ${b})`;
        break;
      case 2:
        expression = `(${a} - ${b})`;
        break;
      case 3:
        expression = `(${a} * ${b})`;
        break;
      case 4:
        expression = `(${a} / ${b})`;
        break;
      case 5:
        expression = `(vec4(1.0) / ${a})`;
        break;
      case 6:
        expression = `min(${a}, ${b})`;
        break;
      case 7:
        expression = `max(${a}, ${b})`;
        break;
      case 8:
        expression = `fract(${a})`;
        break;
      case 9:
        expression = `sqrt(${a})`;
        break;
      case 0x0a:
        expression = `inversesqrt(${a})`;
        break;
      case 0x0b:
        // As Direct3D's pow, which AIR draws with: |a|^b. GLSL leaves a
        // negative base undefined, where GPUs give NaN, which draws black.
        expression = `pow(abs(${a}), ${b})`;
        break;
      case 0x0c:
        expression = `log2(${a})`;
        break;
      case 0x0d:
        expression = `exp2(${a})`;
        break;
      case 0x0f:
        expression = `sin(${a})`;
        break;
      case 0x10:
        expression = `cos(${a})`;
        break;
      case 0x0e:
      case 0x11:
        expression = opcode === 0x0e ? `normalize(${a}.xyz)` : `cross(${a}.xyz, ${b}.xyz)`;
        break;
      case 0x12:
        expression = `vec4(dot(${a}.xyz, ${b}.xyz))`;
        break;
      case 0x13:
        expression = `vec4(dot(${a}, ${b}))`;
        break;
      case 0x14:
        expression = `abs(${a})`;
        break;
      case 0x15:
        expression = `(-${a})`;
        break;
      case 0x16:
        expression = `clamp(${a}, 0.0, 1.0)`;
        break;
      case 0x17:
      case 0x18:
      case 0x19: {
        const rows = opcode === 0x18 ? 4 : 3;
        const dimensions = opcode === 0x17 ? ".xyz" : "";
        const matrixType = data.getUint32(offset + 20, true) & 255;
        if (matrixType !== 1 && matrixType !== 2) {
          throw refusal("unsupported", "Unsupported AGAL matrix operand");
        }

        const dots: string[] = [];
        for (let row = 0; row < rows; row++) {
          dots.push(`dot(${a}${dimensions}, ${source(offset + 16, row)}${dimensions})`);
        }
        expression = `vec${rows}(${dots.join(", ")})`;
        break;
      }
      case 0x1a:
        expression = `dFdx(${a})`;
        break;
      case 0x1b:
        // AIR's y grows down its target; GL's up the back buffer, and down a texture, which
        // targetY flips.
        names.set("targetY", "uniform float targetY;");
        expression = `(-targetY * dFdy(${a}))`;
        break;
      case 0x28: {
        const { index, filter, mip, cube, ignore, bias } = sampler as SamplerSource;
        const coordinate = `${a}.${cube ? "xyz" : "xy"}`;
        // With no mip level to choose and one filter whether it magnifies or minifies, a
        // read takes no derivatives, and neither bias nor footprint matters: level 0 gives
        // the same texels. Anisotropic filtering spreads its samples by the derivatives
        // even at one level, and ignoresampler leaves the state to setSamplerStateAt.
        if (block && mip === 0 && filter <= 1 && !ignore && !(derivatives & (1 << index))) {
          level |= 1 << index;
          expression = `textureLod(fs${index}, ${coordinate}, 0.0)`;
          break;
        }

        // Bias stays in the shader even when ignoresampler preserves runtime state.
        derived = true;
        expression = `texture(fs${index}, ${coordinate}${bias === 0 ? "" : `, ${bias.toFixed(3)}`})`;
        break;
      }
      case 0x29:
        expression = `vec4(greaterThanEqual(${a}, ${b}))`;
        break;
      case 0x2a:
        expression = `vec4(lessThan(${a}, ${b}))`;
        break;
      case 0x2c:
        expression = `vec4(equal(${a}, ${b}))`;
        break;
      case 0x2d:
        expression = `vec4(notEqual(${a}, ${b}))`;
        break;
      default:
        throw refusal("agalOpcode", `Unsupported AGAL opcode ${opcodeName}`, opcodeName);
    }

    let lanes = "";
    for (let c = 0; c < 4; c++) {
      if (mask & (1 << c)) {
        lanes += components[c];
      }
    }

    // One vector assignment evaluates every source before changing any lane,
    // including overlapping temporary registers in matrix operations.
    if (!block) {
      lines.push(`${target}.${lanes} = ${expression}.${lanes};`);
    } else if (derived) {
      // A texture read's derivatives are taken outside the branch, where every pixel of a
      // quad computes them: every branch's texture is read for every pixel. textureGrad
      // with dFdx and dFdy from out here would read one, but not the same texels on every
      // GPU, nor a cube's on any.
      const value = `h${hoisted++}`;
      lines.push(`vec4 ${value} = ${expression};`);
      lines.push(`if (${block.predicate}) { ${target}.${lanes} = ${value}.${lanes}; }`);
    } else {
      lines.push(`if (${block.predicate}) { ${target}.${lanes} = ${expression}.${lanes}; }`);
    }
    switch (targetType) {
      case 2:
        temporaries[targetIndex] |= mask;
        break;
      case 3:
        if (stage === "fragment") {
          outputs |= 1 << targetIndex;
        }
        if (targetIndex === 0) {
          output |= mask;
        }
        break;
      case 4:
        varyings[targetIndex] |= mask;
        break;
    }
  }

  // Of the whole program: no one instruction of it.
  token = 0;
  if (blocks.length) {
    throw refusal("agalOpenBlock", "AGAL conditional not ended");
  }
  if (output !== 15) {
    throw refusal(
      stage === "vertex" ? "agalVertexOutput" : "agalFragmentOutput",
      "AGAL program does not write its complete output",
    );
  }
  if (outputs & (outputs + 1)) {
    throw refusal("agalOutputSlots", "AGAL color outputs are not consecutive");
  }
  // ps_2_0's 64 arithmetic and 32 texture instructions, which AIR counts once the program
  // is valid; an instruction here is taken as one there.
  if (profile === "baselineConstrained" && stage === "fragment" && tokens > CONSTRAINED_FRAGMENT) {
    throw new Context3DError("agalNativeLength", "Too many instructions for the native shader", [
      stage,
      CONSTRAINED_FRAGMENT,
      tokens,
    ]);
  }

  const count = stage === "fragment" ? 32 - Math.clz32(outputs) : 1;
  let results: string;
  let finish: string;
  if (stage === "vertex") {
    results = "uniform float targetY;";
    finish =
      "gl_Position = vec4(result.x, result.y * targetY, result.z * 2.0 - result.w, result.w);";
  } else if (count === 1) {
    results = "out vec4 color;";
    finish = "color = result;";
  } else {
    const outs: string[] = [];
    const sets: string[] = [];
    for (let i = 0; i < count; i++) {
      outs.push(`layout(location = ${i}) out vec4 color${i || ""};`);
      sets.push(`color${i || ""} = result${i || ""};`);
    }
    results = outs.join("\n");
    finish = sets.join("\n  ");
  }
  if (names.has("depth")) {
    finish += "\n  gl_FragDepth = depth.x;";
  }

  const direct = [...constants];
  if (pack && direct.length) {
    // Keep holes out of the uniform array, but put adjacent registers in consecutive
    // elements even when the shader reads them out of order.
    direct.sort((a, b) => a - b);
    const prefix = stage === "vertex" ? "vc" : "fc";
    names.set(`${prefix}Direct`, `uniform vec4 ${prefix}Direct[${direct.length}];`);
    for (let i = 0; i < direct.length; i++) {
      const name = `${prefix}${direct[i]}`;
      names.set(name, `#define ${name} ${prefix}Direct[${i}]`);
    }
  }

  return {
    source: `#version 300 es
precision highp float;
${[...names.values()].join("\n")}
${
  indirect
    ? `vec4 readConstant(float address, float offset) {
  float index = roundEven(address) + offset;
  if (!(index >= 0.0 && index < ${VERTEX_CONSTANTS}.0)) { return vec4(0.0); }
  return vc[int(index)];
}`
    : ""
}
${results}
void main() {
  vec4 result = vec4(0.0);
  ${lines.join("\n  ")}
  ${finish}
}`,
    varyings,
    attributes: [...attributes],
    constants: direct,
    indirect,
    samplers: [...samplers.values()],
    outputs: count,
    level,
  };
}
