import {
  BLEND_FACTORS,
  COMPARE_MODES,
  CULL_FACES,
  compressedFormat,
  isContext3DError,
  MOST_BACK_BUFFER,
  profileLimits,
  SAMPLER_FILTERS,
  SAMPLER_MIPS,
  SAMPLER_SLOTS,
  SAMPLER_WRAPS,
  STENCIL_ACTIONS,
  screenPixels,
  VERTEX_FORMATS,
  VERTEX_SLOTS,
  type VertexFormat,
} from "@swf2es/context3d";
import { avm2 } from "@swf2es/runtime";
import type { As3 } from "../../as3/types.js";
import { LITTLE_ENDIAN } from "../../bitmap/pixel-format.js";
import type { Scripting } from "../../scripting.js";
import { storeOf } from "../flash/display/bitmap-stores.js";

import { argumentChecks, most } from "./arguments.js";
import type { TellRefusal } from "./errors.js";
import type { AsObject, Bindings, ContextState } from "./lifecycle.js";
import { writeReadback } from "./readback.js";

/** maxBackBufferWidth and maxBackBufferHeight of a disposed context, as AIR reads them. */
const DISPOSED_MOST = 2048;

/** Why a draw, clear or present did nothing (refuse), where more than one says so. */
const NO_BACK_BUFFER = "no back buffer is configured";
const COMPRESSED_TARGET = "the render target is a compressed texture";

/** The SWF version from which a refused size is #3780 or #3781, not #3669. */
const SIZE_ERRORS_FROM = 30;

export function registerContext(
  natives: avm2.Natives,
  s: Scripting,
  bindings: Bindings,
  tell: TellRefusal,
): void {
  const { oneOf, within, programType } = argumentChecks(s);
  const { contexts, buffers, programs, textures, state, requireClear, texture, request, dispose } =
    bindings;
  const matrixConstants = new Float32Array(16);
  // setProgramConstantsFromByteArray's floats, and the view of a ByteArray's buffer it reads.
  let constantScratch = new Float32Array(16);
  let constantFloats: Float32Array = new Float32Array(0);
  // Drawn at the screen's pixels as they change, between frames: cleared again before drawing.
  bindings.followScale((entry) => {
    const scale = s.contentsScaleFactor;
    const width = screenPixels(entry.width, scale);
    const height = screenPixels(entry.height, scale);
    if (width < 32 || height < 32 || width > entry.maxWidth || height > entry.maxHeight) {
      return;
    }

    const resized =
      entry.pendingBackBuffer || width !== entry.backend.width || height !== entry.backend.height;
    try {
      entry.backend.configure(width, height, entry.depth, entry.aa, scale, 0);
    } catch (error) {
      // What the GPU cannot give at the new size, it keeps at the old.
      if (!isContext3DError(error)) {
        throw error;
      }

      return;
    }

    entry.backWidth = width;
    entry.backHeight = height;
    entry.scale = scale;
    entry.pendingBackBuffer = false;
    if (resized) {
      entry.hasBackBufferImage = false;
    }
    entry.cleared = 0;
  });

  /** The back buffer alone again: what setRenderToBackBuffer and present leave. */
  const resetOutputs = (entry: ContextState): void => {
    for (let i = 0; i < entry.outputs.length; i++) {
      if (entry.outputs[i]) {
        entry.backend.setColorOutput(i + 1, null);
        entry.outputs[i] = null;
      }
    }
  };

  /**
   * A draw, clear or present, `call`, cannot be done: error #`id` with enableErrorChecking on. Off,
   * as by default, Flash does nothing and tells nobody; here the console says `why`, once.
   */
  const refuse = (
    object: AsObject,
    call: "clear" | "drawTriangles" | "present",
    id: number,
    why: string,
    ...values: number[]
  ): void => {
    if (object.$checking) {
      throw s.rt.error("Error", id, ...values);
    }

    tell(`flash.display3D::Context3D#${call}`, why, id);
  };
  /** The context of a draw, clear or present, or null, `call` refused, where it was disposed. */
  const checkedState = (
    object: AsObject,
    call: "clear" | "drawTriangles" | "present",
  ): ContextState | null => {
    const entry = contexts.get(object);
    if (entry && !entry.backend.disposed) {
      return entry;
    }

    refuse(object, call, 3694, "the context is disposed");
    return null;
  };
  /**
   * How many colour outputs a clear or draw writes, checked as AIR checks them: the others
   * only beside a texture target (#3728), each of its size, format, depth and antialiasing
   * (#3729). 0 where `call` is refused for them and error checking is off.
   */
  const colorOutputs = (
    object: AsObject,
    call: "clear" | "drawTriangles",
    entry: ContextState,
  ): number => {
    let count = 1;
    for (let i = 0; i < entry.outputs.length; i++) {
      const output = entry.outputs[i];
      if (!output) {
        continue;
      }

      const target = entry.target?.value;
      if (!target) {
        refuse(object, call, 3728, "a color output is set but no texture is the first");
        return 0;
      }
      if (
        output.value.width !== target.width ||
        output.value.height !== target.height ||
        output.value.format !== target.format ||
        output.depth !== entry.targetDepth ||
        output.antiAlias !== entry.targetAntiAlias
      ) {
        refuse(
          object,
          call,
          3729,
          "the color outputs differ in size, format, depth or antialiasing",
        );
        return 0;
      }
      count = i + 2;
    }

    return count;
  };

  class ContextNatives {
    get driverInfo(): string {
      return contexts.has(this as unknown as AsObject) ? "swf2es experimental WebGL2" : "Disposed";
    }

    get profile(): string | null {
      return contexts.get(this as unknown as AsObject)?.profile ?? null;
    }

    declare $checking: boolean;

    get enableErrorChecking(): boolean {
      return this.$checking ?? false;
    }

    set enableErrorChecking(value: boolean) {
      this.$checking = value;
    }

    declare $ignoreResourceLimits: boolean;

    get ignoreResourceLimits(): boolean {
      return this.$ignoreResourceLimits ?? false;
    }

    set ignoreResourceLimits(value: boolean) {
      contexts.get(this as unknown as AsObject)?.backend.setIgnoreResourceLimits?.(value);
      // AIR keeps this property writable even after the context is disposed.
      this.$ignoreResourceLimits = value;
    }

    get backBufferWidth(): number {
      return contexts.get(this as unknown as AsObject)?.backWidth ?? 0;
    }

    get backBufferHeight(): number {
      return contexts.get(this as unknown as AsObject)?.backHeight ?? 0;
    }

    declare $maxWidth: number | undefined;
    declare $maxHeight: number | undefined;

    get maxBackBufferWidth(): number {
      return contexts.get(this as unknown as AsObject)?.maxWidth ?? this.$maxWidth ?? DISPOSED_MOST;
    }

    set maxBackBufferWidth(value: number) {
      const entry = contexts.get(this as unknown as AsObject);
      if (entry) {
        entry.maxWidth = most(value, entry.width, MOST_BACK_BUFFER);
      } else {
        this.$maxWidth = most(value, 0, DISPOSED_MOST);
      }
    }

    get maxBackBufferHeight(): number {
      return (
        contexts.get(this as unknown as AsObject)?.maxHeight ?? this.$maxHeight ?? DISPOSED_MOST
      );
    }

    set maxBackBufferHeight(value: number) {
      const entry = contexts.get(this as unknown as AsObject);
      if (entry) {
        entry.maxHeight = most(value, entry.height, MOST_BACK_BUFFER);
      } else {
        this.$maxHeight = most(value, 0, DISPOSED_MOST);
      }
    }

    configureBackBuffer(
      width: number,
      height: number,
      aa: number,
      depth = true,
      best = false,
      zoom = false,
    ): void {
      const entry = state(this as unknown as AsObject);
      const backend = entry.backend;
      // Older content may ask for none while there is none: Flash compares before it checks.
      if (
        s.rt.swfVersion < SIZE_ERRORS_FROM &&
        entry.width === 0 &&
        width === 0 &&
        height === 0 &&
        aa <= 0 &&
        !depth &&
        !zoom
      ) {
        return;
      }

      // With best resolution AIR draws at the screen's pixels, and holds those to 32 and to
      // maxBackBufferWidth and maxBackBufferHeight: 16 by 16 is 32 by 32 at a scale of 2.
      // The browser's zoom is in contentsScaleFactor already, so the zoom flag adds nothing,
      // as it adds nothing in AIR, whose browserZoomFactor is 1.
      const scale = best ? s.contentsScaleFactor : 1;
      const drawnWidth = screenPixels(width, scale);
      const drawnHeight = screenPixels(height, scale);
      // AIR's limits are the GPU's, 16384 on a desktop one in every profile (Flash Player 32
      // and AIR 51 alike); a GPU that allows less draws the back buffer smaller and stretches
      // it (WebGLContext3D), where AIR would refuse.
      const wide = !(drawnWidth >= 32 && drawnWidth <= entry.maxWidth);
      if (wide || !(drawnHeight >= 32 && drawnHeight <= entry.maxHeight)) {
        // Clear refuses until another configure. Recovery can still read the previous image.
        if (!entry.hasBackBufferImage) {
          backend.unconfigure();
        }
        entry.backWidth = 0;
        entry.backHeight = 0;
        entry.width = 0;
        entry.height = 0;
        entry.best = false;
        if (s.rt.swfVersion < SIZE_ERRORS_FROM) {
          throw s.rt.error("Error", 3669);
        }

        throw wide
          ? s.rt.error("Error", 3780, 32, entry.maxWidth)
          : s.rt.error("Error", 3781, 32, entry.maxHeight);
      }

      // AIR exposes a new size immediately. Once drawn into, the GPU back buffer and its
      // readback dimensions survive until the first nonempty clear of the back buffer itself.
      const changed =
        drawnWidth !== entry.backWidth ||
        drawnHeight !== entry.backHeight ||
        depth !== entry.depth ||
        aa !== entry.aa;
      if (changed && entry.hasBackBufferImage) {
        entry.pendingBackBuffer = true;
      } else if (!entry.pendingBackBuffer && (changed || scale !== entry.scale)) {
        backend.configure(drawnWidth, drawnHeight, depth, aa, scale, 0);
      }
      if (changed) {
        entry.cleared = 0;
      }

      entry.backWidth = drawnWidth;
      entry.backHeight = drawnHeight;
      entry.scale = scale;
      entry.depth = depth;
      entry.aa = aa;
      entry.width = width;
      entry.height = height;
      entry.best = best;
    }

    clear(r = 0, g = 0, b = 0, a = 1, depth = 1, stencil = 0, mask = 0xffffffff): void {
      const context = this as unknown as AsObject;
      const entry = checkedState(context, "clear");
      if (!entry) {
        return;
      }
      if (entry.compressedTarget) {
        refuse(context, "clear", 3746, COMPRESSED_TARGET);
        return;
      }

      const backend = entry.backend;
      if (entry.backWidth === 0) {
        refuse(context, "clear", 3698, NO_BACK_BUFFER);
        return;
      }
      if (!colorOutputs(context, "clear", entry)) {
        return;
      }

      // AIR reads the mask's three low bits alone: 8 clears nothing, 15 clears all.
      const bits = mask & 7;
      if (entry.pendingBackBuffer && !entry.target && bits) {
        backend.configure(entry.backWidth, entry.backHeight, entry.depth, entry.aa, entry.scale, 0);
        entry.pendingBackBuffer = false;
      }
      backend.clear(r, g, b, a, depth, bits, stencil);
      // Only successful AS3 clears count, not the backend's allocation-time clear.
      if (entry.target) {
        entry.target.initialized = true;
        for (let i = 0; i < entry.outputs.length; i++) {
          const output = entry.outputs[i];
          const resource = output && textures.get(output.object);
          if (resource) {
            resource.initialized = true;
          }
        }
      } else if (bits) {
        entry.hasBackBufferImage = true;
        entry.cleared |= bits & (entry.depth ? 7 : 1);
      }
    }

    setSamplerStateAt(
      index: number,
      wrap: string | null,
      filter: string | null,
      mip: string | null,
    ): void {
      const wrapping = oneOf(SAMPLER_WRAPS, wrap, "wrap");
      const filtering = oneOf(SAMPLER_FILTERS, filter, "filter");
      const mipping = oneOf(SAMPLER_MIPS, mip, "mipfilter");
      if (index < 0 || index >= 16) {
        throw s.rt.error("RangeError", 2006);
      }

      contexts
        .get(this as unknown as AsObject)
        ?.backend.setSampler(index, wrapping, filtering, mipping);
    }

    setTextureAt(index: number, object: AsObject | null): void {
      if (index < 0 || index >= SAMPLER_SLOTS) {
        throw s.rt.error("RangeError", 2006);
      }

      // Like every call that only sets what is drawn, it does nothing once disposed.
      const entry = contexts.get(this as unknown as AsObject);
      if (!entry) {
        return;
      }
      if (object && !textures.has(object)) {
        // An AS3-created TextureBase has no native resource and leaves this slot intact.
        const previous = entry.textures[index];
        entry.backend.setTexture(index, previous ? texture(previous) : null);
        return;
      }

      entry.backend.setTexture(index, object && texture(object));
      entry.textures[index] = object;
    }

    setRenderToTexture(
      object: AsObject | null,
      depth = false,
      aa = 0,
      surface = 0,
      output = 0,
    ): void {
      if (output < 0 || output > 3) {
        throw s.rt.error("ArgumentError", 3770);
      }

      const entry = contexts.get(this as unknown as AsObject);
      if (!entry) {
        return;
      }
      if (output > 0 && profileLimits(entry.profile).colorOutputs === 1) {
        throw s.rt.error("ArgumentError", 3779);
      }
      if (object && !textures.has(object)) {
        throw s.rt.error("ArgumentError", 0);
      }

      let value = object && texture(object);
      if (value && (surface < 0 || surface >= (value.cube ? 6 : 1))) {
        throw s.rt.error("ArgumentError", value.cube ? 3772 : 3771);
      }
      if (object && textures.get(object)?.disposed) {
        value = null;
      }
      if (output > 0) {
        entry.backend.setColorOutput(output, value, surface);
        entry.outputs[output - 1] =
          value && object ? { object, value, depth, antiAlias: aa } : null;
        return;
      }

      // AIR takes a compressed texture as the target, and refuses to clear or draw into it.
      entry.compressedTarget = value !== null && compressedFormat(value.format);
      if (entry.compressedTarget) {
        value = null;
      }

      entry.backend.setRenderTarget(value, depth, surface, aa);
      entry.target = value && object ? (textures.get(object) ?? null) : null;
      entry.targetObject = value ? object : null;
      entry.targetDepth = depth;
      entry.targetAntiAlias = aa;
    }

    setRenderToBackBuffer(): void {
      const entry = contexts.get(this as unknown as AsObject);
      if (!entry) {
        return;
      }

      entry.compressedTarget = false;
      entry.backend.setRenderTarget(null);
      entry.target = null;
      entry.targetObject = null;
      resetOutputs(entry);
    }

    /** Takes any program, as Flash does: a draw asks for a valid one (#3600). */
    setProgram(object: AsObject | null): void {
      const entry = contexts.get(this as unknown as AsObject);
      if (!entry) {
        return;
      }

      const resource = object && programs.get(object);
      const valid =
        resource && !resource.disposed && resource.owner === (this as unknown as AsObject);
      entry.backend.setProgram(valid ? resource.value : null);
      entry.program = valid ? object : null;
    }

    setVertexBufferAt(index: number, object: AsObject | null, offset = 0, format = "float4"): void {
      const owner = contexts.get(this as unknown as AsObject);
      const backend = owner?.backend;
      const entry = object && buffers.get(object);
      const live = entry && !entry.disposed && contexts.has(entry.owner);
      if (entry && !entry.disposed) {
        oneOf(VERTEX_FORMATS, format, "vertexStreamFormat");
      }

      if (index < 0) {
        throw s.rt.error("RangeError", 2006);
      }

      if (index >= VERTEX_SLOTS) {
        throw s.rt.error("RangeError", 2006);
      }

      if (!backend) {
        return;
      }

      backend.setVertex(index, live ? entry.value : null, offset, format as VertexFormat);
      owner.vertices[index] = live ? object : null;
      owner.streams = live ? owner.streams | (1 << index) : owner.streams & ~(1 << index);
    }

    setProgramConstantsFromVector(
      type: string | null,
      first: number,
      values: AsObject | null,
      count = -1,
    ): void {
      if (!values) {
        throw s.rt.error("TypeError", 2007, "data");
      }

      const stage = programType(type);
      const data: number[] = values.$a;
      const registers = within(stage, first, count === -1 ? Math.floor(data.length / 4) : count);
      if (registers * 4 > data.length) {
        throw s.rt.error("RangeError", 3669);
      }
      if (registers > 0) {
        contexts
          .get(this as unknown as AsObject)
          ?.backend.setConstants(stage, first, data, registers);
      }
    }

    /** Little-endian floats whatever the ByteArray's endian, its position left as it is. */
    setProgramConstantsFromByteArray(
      type: string | null,
      first: number,
      count: number,
      data: AsObject | null,
      offset: number,
    ): void {
      if (!data) {
        throw s.rt.error("TypeError", 2007, "data");
      }

      const stage = programType(type);
      if (first < 0) {
        throw s.rt.error("RangeError", 2006);
      }

      const storage = avm2.bytesOf(s.rt, data);
      if (count < 0 || offset + count * 16 > storage.length) {
        throw s.rt.error("RangeError", 3669);
      }

      const registers = within(stage, first, count);
      const entry = contexts.get(this as unknown as AsObject);
      if (!entry) {
        return;
      }

      const n = registers * 4;
      if (constantScratch.length < n) {
        constantScratch = new Float32Array(n);
      }

      // Called for each draw: decoded into the scratch row with nothing made, through a view of
      // the bytes' buffer as floats, kept while it is, where they lie at a multiple of four.
      const bytes = storage.buffer;
      const at = bytes.byteOffset + offset;
      if (LITTLE_ENDIAN && (at & 3) === 0) {
        const buffer = bytes.buffer;
        if (constantFloats.buffer !== buffer || constantFloats.length * 4 < at + n * 4) {
          constantFloats = new Float32Array(buffer, 0, buffer.byteLength >> 2);
        }

        const from = at >> 2;
        for (let i = 0; i < n; i++) {
          constantScratch[i] = constantFloats[from + i];
        }
      } else {
        const view = new DataView(bytes.buffer, at, n * 4);
        for (let i = 0; i < n; i++) {
          constantScratch[i] = view.getFloat32(i * 4, true);
        }
      }

      entry.backend.setConstants(stage, first, constantScratch, registers);
    }

    setProgramConstantsFromMatrix(
      type: string | null,
      first: number,
      matrix: AsObject | null,
      transpose = false,
    ): void {
      if (!matrix) {
        throw s.rt.error("TypeError", 2007, "matrix");
      }

      const stage = programType(type);
      const registers = within(stage, first, 4);
      const backend = contexts.get(this as unknown as AsObject)?.backend;
      if (!backend) {
        return;
      }

      const values: Float32Array = matrix.$matrix3D;
      for (let i = 0; i < 16; i++) {
        matrixConstants[i] = values[transpose ? (i % 4) * 4 + Math.floor(i / 4) : i];
      }

      backend.setConstants(stage, first, matrixConstants, registers);
    }

    setCulling(face: string | null): void {
      const culled = oneOf(CULL_FACES, face, "triangleFaceToCull");
      // AIR validates enum values but otherwise ignores these setters after disposal.
      contexts.get(this as unknown as AsObject)?.backend.setCulling(culled);
    }

    setBlendFactors(source: string | null, destination: string | null): void {
      const from = oneOf(BLEND_FACTORS, source, "sourceFactor");
      const to = oneOf(BLEND_FACTORS, destination, "destinationFactor");
      contexts.get(this as unknown as AsObject)?.backend.setBlend(from, to);
    }

    setColorMask(red: boolean, green: boolean, blue: boolean, alpha: boolean): void {
      contexts.get(this as unknown as AsObject)?.backend.setColorMask(red, green, blue, alpha);
    }

    setStencilActions(
      face: string | null = "frontAndBack",
      compare: string | null = "always",
      pass: string | null = "keep",
      depthFail: string | null = "keep",
      stencilFail: string | null = "keep",
    ): void {
      const faces = oneOf(CULL_FACES, face, "triangleFace");
      const mode = oneOf(COMPARE_MODES, compare, "compareMode");
      const passed = oneOf(STENCIL_ACTIONS, pass, "actionOnBothPass");
      const depthFailed = oneOf(STENCIL_ACTIONS, depthFail, "actionOnDepthFail");
      const stencilFailed = oneOf(STENCIL_ACTIONS, stencilFail, "actionOnDepthPassStencilFail");
      contexts
        .get(this as unknown as AsObject)
        ?.backend.setStencilActions(faces, mode, passed, depthFailed, stencilFailed);
    }

    setStencilReferenceValue(reference: number, readMask = 255, writeMask = 255): void {
      contexts
        .get(this as unknown as AsObject)
        ?.backend.setStencilReference(reference, readMask, writeMask);
    }

    setDepthTest(write: boolean, compare: string | null): void {
      const mode = oneOf(COMPARE_MODES, compare, "passCompareMode");
      contexts.get(this as unknown as AsObject)?.backend.setDepth(write, mode);
    }

    setScissorRectangle(rect: AsObject | null): void {
      const backend = contexts.get(this as unknown as AsObject)?.backend;
      if (!backend) {
        return;
      }
      if (rect === null) {
        backend.setScissor(null);
        return;
      }

      const rt = s.rt;
      const r = rect as As3<"flash.geom::Rectangle">;
      backend.setScissor(
        rt.toNumber(rt.prop(r, "x")),
        rt.toNumber(rt.prop(r, "y")),
        rt.toNumber(rt.prop(r, "width")),
        rt.toNumber(rt.prop(r, "height")),
      );
    }

    drawTriangles(object: AsObject | null, first = 0, count = -1): void {
      const context = this as unknown as AsObject;
      const entry = checkedState(context, "drawTriangles");
      if (!entry) {
        return;
      }
      if (!object) {
        throw s.rt.error("TypeError", 2007, "indexBuffer");
      }
      if (entry.compressedTarget) {
        refuse(context, "drawTriangles", 3746, COMPRESSED_TARGET);
        return;
      }

      const drawn = entry.program && programs.get(entry.program);
      if (this.$checking) {
        requireClear(entry);
      }
      // Every stream bound is one the program reads; one not uploaded, which reads none, the
      // backend refuses.
      const unread = entry.streams & ~(drawn?.value.attributes || -1);
      if (unread) {
        const stream = 31 - Math.clz32(unread & -unread);
        const why = `vertex stream ${stream} is set but the program does not read it`;
        refuse(context, "drawTriangles", 3607, why, stream);
        return;
      }
      // Every colour output bound, and no more, is one the program writes.
      const outputs = colorOutputs(context, "drawTriangles", entry);
      if (!outputs) {
        return;
      }
      if (drawn && !drawn.disposed && drawn.value.outputs !== outputs) {
        refuse(
          context,
          "drawTriangles",
          3774,
          "the program writes other color outputs than are set",
        );
        return;
      }

      const indices = buffers.get(object);
      if (!indices || indices.disposed || indices.owner !== context) {
        refuse(context, "drawTriangles", 3601, "the index buffer is disposed or another context's");
        return;
      }
      if (entry.backWidth === 0) {
        refuse(context, "drawTriangles", 3698, NO_BACK_BUFFER);
        return;
      }
      // With error checking off AIR accepts a draw while the buffer awaits its clear.
      if (entry.pendingBackBuffer && !entry.target) {
        refuse(
          context,
          "drawTriangles",
          3692,
          "the back buffer awaits a clear since configured anew",
        );
        return;
      }

      entry.backend.draw(indices.value, first, count);
    }

    drawToBitmapData(destination: AsObject): void {
      const entry = state(this as unknown as AsObject);
      if (!destination) {
        throw s.rt.error("TypeError", 2007, "destination");
      }

      // AIR reads nothing, and checks nothing more, before the back buffer is configured.
      const backend = entry.backend;
      if (entry.backWidth === 0) {
        return;
      }

      requireClear(entry);
      const store = storeOf(s, destination);
      if (!entry.hasBackBufferImage) {
        return;
      }

      // AIR copies the back buffer's top-left corner to the destination's,
      // as much as both hold, and leaves the rest of the destination alone.
      const width = Math.min(store.width, backend.width);
      const height = Math.min(store.height, backend.height);
      writeReadback(store, backend.read(width, height), width, height, backend.height);
    }

    present(): void {
      const context = this as unknown as AsObject;
      const entry = checkedState(context, "present");
      if (!entry) {
        return;
      }

      entry.compressedTarget = false;
      resetOutputs(entry);
      // AIR returns to the back buffer even when the following validation fails.
      if (entry.target) {
        entry.backend.setRenderTarget(null);
        entry.target = null;
        entry.targetObject = null;
      }

      // No back buffer: AIR still asks for the clear, then shows nothing and says nothing of it.
      if (!entry.backWidth) {
        const required = entry.depth ? 7 : 1;
        if ((entry.cleared & required) !== required) {
          refuse(context, "present", 3692, NO_BACK_BUFFER);
        }

        return;
      }

      // AIR 51 asks only for the colour cleared: a clear of mask 1 lets present through
      // where it still refuses to draw without the depth and stencil cleared.
      if (this.$checking && !(entry.cleared & 1)) {
        throw s.rt.error("Error", 3692);
      }

      entry.backend.present();
      entry.cleared = 0;
    }

    dispose(recreate = true): void {
      const slot = dispose(this as unknown as AsObject);
      if (slot && recreate && !bindings.closed && !s.destroyed) {
        request(slot);
      }
    }
  }

  avm2.registerNativeClass(natives, "flash.display3D::Context3D", ContextNatives);
}
