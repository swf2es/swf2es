import type { Program3D, Texture3D } from "@swf2es/context3d";

import { check, color, create, rejects, shader } from "./context.ts";

export async function renderTargets() {
  const owned = create();
  const other = create();
  const { backend: c, gl, live } = owned;
  try {
    c.configure(64, 64, true, 4);
    c.clear(0, 0, 1, 1);
    const vertices = c.createBuffer(3, 4);
    vertices.upload([-0.75, -0.75, 0.5, 1, 0.75, -0.75, 0.5, 1, 0, 0.75, 0.5, 1], 0, 3);
    const indices = c.createBuffer(3, 0);
    indices.upload([0, 1, 2], 0, 3);
    c.setVertex(0, vertices, 0, "float4");
    const solid = c.createProgram();
    solid.upload(shader(false), shader(true));
    const sampled = c.createProgram();
    const fragment = shader(true);
    const code = new DataView(fragment.buffer);
    code.setUint32(7, 0x28, true);
    code.setUint32(27, 5, true);
    sampled.upload(shader(false), fragment);
    const texture = c.createTexture(32, 16);
    const fresh = c.createTexture(16, 32);
    const tiny = c.createTexture(1, 1);
    const cube = c.createTexture(8, 8, true);
    // As small as AIR takes (RenderTargets.as, small-*).
    c.setRenderTarget(tiny);
    c.setRenderTarget(null);
    rejects(() => c.setRenderTarget(cube, false, 6));
    rejects(() => other.backend.setRenderTarget(texture));
    tiny.dispose();
    cube.dispose();
    // A target drawn into with a second colour output keeps none of it once that is disposed,
    // though never drawn into again, and takes another after.
    const attached = (framebuffer: WebGLFramebuffer) => {
      const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      const type = gl.getFramebufferAttachmentParameter(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT1,
        gl.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
      return type === gl.TEXTURE;
    };
    for (let i = 0; i < 2; i++) {
      const second = c.createTexture(32, 16);
      c.setRenderTarget(texture);
      c.setColorOutput(1, second);
      c.clear(0, 1, 0, 1);
      const framebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer;
      check(attached(framebuffer), "the second colour output was not attached");
      c.setColorOutput(1, null);
      c.setRenderTarget(null);
      c.clear(0, 0, 1, 1);
      second.dispose();
      check(!attached(framebuffer), "a target keeps a disposed colour output");
      check(color(c.read(), 32, 32, 64) === "ff0000ff", "disposing an output moved the target");
    }

    check(gl.getError() === gl.NO_ERROR, "disposing an output polluted GL state");
    const show = () => {
      c.setRenderTarget(null);
      c.setTexture(0, texture);
      c.setProgram(sampled);
      c.setDepth(false, "always");
      c.setConstants("fragment", 0, [0.5, 0.5, 0, 1], 1);
      c.draw(indices, 0, 1);
      check(color(c.read(), 32, 32, 64) === "ffff0000", "rendered texture was not sampled");
      c.setTexture(0, null);
    };
    c.setRenderTarget(texture, true);
    c.clear(1, 0, 0, 1);
    check(color(c.read(), 32, 32, 64) === "ff0000ff", "target read changed the MSAA back buffer");
    show();
    const warmed = new Set(live);
    for (let i = 0; i < 24; i++) {
      c.setRenderTarget(texture, i % 2 === 0);
      c.setRenderTarget(texture, i % 2 === 0);
      c.clear(0, 1, 0, 1);
      c.setProgram(solid);
      c.setConstants("fragment", 0, [1, 0, 0, 1], 1);
      c.draw(indices, 0, 1);
      show();
      check(live.size === warmed.size, "warm render target pass allocated GPU resources");
      for (const handle of live) {
        check(warmed.has(handle), "warm render target pass replaced GPU resources");
      }
    }

    c.setRenderTarget(texture, true);
    c.setTexture(0, texture);
    c.setProgram(sampled);
    rejects(() => c.draw(indices, 0, 1));
    c.setTexture(0, null);
    const allocation = gl as unknown as {
      createFramebuffer(): WebGLFramebuffer | null;
      createRenderbuffer(): WebGLRenderbuffer | null;
    };
    const framebuffer = allocation.createFramebuffer;
    const renderbuffer = allocation.createRenderbuffer;
    const status = gl.checkFramebufferStatus;
    for (const failure of ["framebuffer", "depth", "incomplete"] as const) {
      const before = new Set(live);
      try {
        if (failure === "framebuffer") {
          allocation.createFramebuffer = () => null;
        }
        if (failure === "depth") {
          allocation.createRenderbuffer = () => null;
        }
        if (failure === "incomplete") {
          gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
        }
        rejects(() => c.setRenderTarget(fresh, true));
      } finally {
        allocation.createFramebuffer = framebuffer;
        allocation.createRenderbuffer = renderbuffer;
        gl.checkFramebufferStatus = status;
      }
      check(live.size === before.size, "failed render target leaked GPU resources");
      for (const handle of live) {
        check(before.has(handle), "failed target replaced a resource");
      }
      c.clear(1, 0, 0, 1);
      show();
      c.setRenderTarget(texture, true);
    }
    c.setRenderTarget(fresh, false);
    gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
    try {
      rejects(() => c.setRenderTarget(fresh, true));
    } finally {
      gl.checkFramebufferStatus = status;
    }
    c.setDepth(true, "never");
    c.setProgram(solid);
    c.setConstants("fragment", 0, [1, 0, 0, 1], 1);
    c.clear(0, 0, 1, 1);
    c.draw(indices, 0, 1);
    c.setRenderTarget(null);
    c.setTexture(0, fresh);
    c.setProgram(sampled);
    c.setDepth(false, "always");
    c.setConstants("fragment", 0, [0.5, 0.5, 0, 1], 1);
    c.draw(indices, 0, 1);
    check(color(c.read(), 32, 32, 64) === "ffff0000", "failed target attached depth state");
    c.setTexture(0, null);
    c.setRenderTarget(texture, true);
    texture.dispose();
    rejects(() => c.setRenderTarget(texture));
    c.clear(0, 1, 0, 1);
    check(
      color(c.read(), 32, 32, 64) === "ff00ff00",
      "disposing active target left invalid framebuffer",
    );
    c.setRenderTarget(fresh, true);
    c.clear(1, 0, 0, 1);
    c.present();
    c.clear(0, 0, 1, 1);
    check(color(c.read(), 32, 32, 64) === "ff0000ff", "present did not restore back buffer");
    check(gl.getError() === gl.NO_ERROR, "render targets polluted GL state");

    other.backend.configure(32, 32);
    const lost = other.backend.createTexture(16, 16);
    other.backend.setRenderTarget(lost, true);
    other.backend.clear(1, 0, 0, 1);
    other.gl.getExtension("WEBGL_lose_context")?.loseContext();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    rejects(() => other.backend.setRenderTarget(lost));
    return { passed: true };
  } finally {
    c.dispose();
    other.backend.dispose();
    check(live.size === 0 && other.live.size === 0, "render target teardown leaked GPU resources");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

export async function cubeTargets() {
  const owned = create();
  const other = create();
  const { backend: c, gl, live } = owned;
  let inspect: WebGLFramebuffer | null = null;
  try {
    c.configure(32, 32, true, 4);
    c.clear(0, 0, 0, 1);
    const vertices = c.createBuffer(3, 4);
    vertices.upload([-1, -1, 0.5, 1, 1, -1, 0.5, 1, 0, 1, 0.5, 1], 0, 3);
    const indices = c.createBuffer(3, 0);
    indices.upload([0, 1, 2], 0, 3);
    c.setVertex(0, vertices, 0, "float4");
    const sampled = c.createProgram();
    const fragment = shader(true);
    const code = new DataView(fragment.buffer);
    code.setUint32(7, 0x28, true);
    code.setUint32(27, 0x1005, true);
    sampled.upload(shader(false), fragment);
    const cube = c.createTexture(32, 32, true);
    const directions = [
      [1, 0, 0, 1],
      [-1, 0, 0, 1],
      [0, 1, 0, 1],
      [0, -1, 0, 1],
      [0, 0, 1, 1],
      [0, 0, -1, 1],
    ];
    const colors = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 0],
      [0, 1, 1],
      [1, 0, 1],
    ];
    const expected = ["ffff0000", "ff00ff00", "ff0000ff", "ffffff00", "ff00ffff", "ffff00ff"];
    const show = (face: number) => {
      c.setRenderTarget(null);
      c.setDepth(false, "always");
      c.setProgram(sampled);
      c.setTexture(0, cube);
      c.setConstants("fragment", 0, directions[face], 1);
      c.draw(indices, 0, 1);
      const pixels = c.read();
      check(color(pixels, 16, 16, 32) === expected[face], `cube face ${face} changed`);
      c.setTexture(0, null);
      return pixels;
    };
    for (let face = 0; face < 6; face++) {
      c.setRenderTarget(cube, true, face);
      c.clear(colors[face][0], colors[face][1], colors[face][2], 1);
    }
    const readback = show(0);
    inspect = gl.createFramebuffer();
    check(inspect, "cannot create inspection framebuffer");
    // Inspect every mip, including the levels that are not visible at screen resolution.
    const pixel = new Uint8Array(4);
    gl.activeTexture(gl.TEXTURE0);
    // Bind through a draw to inspect the actual GPU handle.
    c.setTexture(0, cube);
    c.draw(indices, 0, 1);
    const handle = gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP) as WebGLTexture;
    check(handle, "cube was not bound");
    c.setTexture(0, null);
    for (let face = 0; face < 6; face++) {
      for (let level = 0; level < cube.levels; level++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, inspect);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_CUBE_MAP_POSITIVE_X + face,
          handle,
          level,
        );
        check(
          gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE,
          "cube mip incomplete",
        );
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        check(color(pixel, 0, 0, 1) === expected[face], `cube face ${face} mip ${level} differs`);
      }
    }
    const created = owned.created;
    for (let i = 0; i < 48; i++) {
      const face = i % 6;
      c.setRenderTarget(cube, i % 2 === 0, face);
      c.setRenderTarget(cube, i % 2 === 0, face);
      c.setScissor(0, 0, 4, 4);
      c.clear(colors[face][0], colors[face][1], colors[face][2], 1);
      c.setScissor(null);
      check(show(face) === readback, "cube target allocated readback storage");
      check(owned.created === created, "warm cube pass allocated GPU handles");
    }
    c.setRenderTarget(cube, true, 4);
    c.setProgram(sampled);
    c.setTexture(0, cube);
    rejects(() => c.draw(indices, 0, 1));
    c.setTexture(0, null);
    for (const face of [-1, 6, 1.5, NaN]) {
      rejects(() => c.setRenderTarget(cube, false, face));
    }
    rejects(() => other.backend.setRenderTarget(cube, true, 2));
    const fresh = c.createTexture(16, 16, true);
    const allocation = gl as unknown as {
      createFramebuffer(): WebGLFramebuffer | null;
      createRenderbuffer(): WebGLRenderbuffer | null;
    };
    const framebuffer = allocation.createFramebuffer;
    const renderbuffer = allocation.createRenderbuffer;
    const status = gl.checkFramebufferStatus;
    for (const failure of ["framebuffer", "mip-framebuffer", "depth", "incomplete"]) {
      const before = new Set(live);
      let calls = 0;
      try {
        if (failure === "framebuffer" || failure === "mip-framebuffer") {
          allocation.createFramebuffer = () =>
            ++calls === (failure === "framebuffer" ? 1 : 2) ? null : framebuffer.call(gl);
        }
        if (failure === "depth") {
          allocation.createRenderbuffer = () => null;
        }
        if (failure === "incomplete") {
          gl.checkFramebufferStatus = () => gl.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
        }
        rejects(() => c.setRenderTarget(fresh, true, 5));
      } finally {
        allocation.createFramebuffer = framebuffer;
        allocation.createRenderbuffer = renderbuffer;
        gl.checkFramebufferStatus = status;
      }
      check(live.size === before.size, "failed cube target leaked handles");
      for (const handle of live) {
        check(before.has(handle), "failed cube target replaced handles");
      }
      c.clear(0, 1, 1, 1);
      show(4);
      c.setRenderTarget(cube, true, 4);
    }
    // Roll back a face switch that fails while adding depth to an existing framebuffer.
    c.setRenderTarget(fresh, false, 2);
    c.clear(1, 0, 0, 1);
    const freshHandle = gl.getFramebufferAttachmentParameter(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME,
    ) as WebGLTexture;
    allocation.createRenderbuffer = () => null;
    try {
      rejects(() => c.setRenderTarget(fresh, true, 3));
    } finally {
      allocation.createRenderbuffer = renderbuffer;
    }
    c.clear(0, 1, 0, 1);
    c.setRenderTarget(null);
    // Sampling would require all six faces; inspect the two affected faces directly.
    gl.bindFramebuffer(gl.FRAMEBUFFER, inspect);
    for (let face = 2; face <= 3; face++) {
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_CUBE_MAP_POSITIVE_X + face,
        freshHandle,
        0,
      );
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      check(
        color(pixel, 0, 0, 1) === (face === 2 ? "ff00ff00" : "0"),
        "failed switch changed the active face",
      );
    }
    check(gl.getError() === gl.NO_ERROR, "cube operations polluted GL state");
    c.setRenderTarget(cube, true, 5);
    cube.dispose();
    rejects(() => c.setRenderTarget(cube, true, 0));
    c.clear(0, 1, 0, 1);
    check(color(c.read(), 16, 16, 32) === "ff00ff00", "disposed cube did not restore back buffer");
    fresh.dispose();
    c.configure(64, 32);
    c.clear(1, 0, 0, 1);
    check(color(c.read(), 32, 16, 64) === "ffff0000", "cube target broke resize");
    other.backend.configure(32, 32);
    const lost = other.backend.createTexture(16, 16, true);
    other.backend.setRenderTarget(lost, true, 3);
    other.backend.clear(1, 0, 0, 1);
    other.gl.getExtension("WEBGL_lose_context")?.loseContext();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    rejects(() => other.backend.setRenderTarget(lost, true, 4));
    return { passed: true };
  } finally {
    gl.deleteFramebuffer(inspect);
    c.dispose();
    other.backend.dispose();
    check(live.size === 0 && other.live.size === 0, "cube target teardown leaked GPU resources");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/**
 * A texture drawn into has all its levels, as AIR makes them as the drawing ends, though they
 * are made only once a draw reads them or an upload replaces one, and from then on each time.
 */
export async function targetLevels() {
  const owned = create();
  const { backend: c, gl, live } = owned;
  const inspect = gl.createFramebuffer();
  const generate = gl.generateMipmap;
  let halved = 0;
  gl.generateMipmap = (target: number) => {
    halved++;
    generate.call(gl, target);
  };
  const made = (times: number, message: string) => check(halved === times, message);
  try {
    c.configure(32, 32);
    const vertices = c.createBuffer(3, 4);
    vertices.upload([-1, -1, 0.5, 1, 3, -1, 0.5, 1, -1, 3, 0.5, 1], 0, 3);
    const indices = c.createBuffer(3, 0);
    indices.upload([0, 1, 2], 0, 3);
    c.setVertex(0, vertices, 0, "float4");
    // The texture read at a place, at its full size alone or between its levels.
    const reader = (mip: number) => {
      const fragment = shader(true);
      const code = new DataView(fragment.buffer);
      code.setUint32(7, 0x28, true);
      code.setUint32(27, (mip << 24) | 5, true);
      const program = c.createProgram();
      program.upload(shader(false), fragment);
      return program;
    };
    const plain = reader(0);
    const mipped = reader(1);
    c.setConstants("fragment", 0, [0.5, 0.5, 0, 1], 1);
    const show = (texture: Texture3D, program: Program3D) => {
      c.setRenderTarget(null);
      c.clear(0, 0, 0, 1);
      c.setProgram(program);
      c.setTexture(0, texture);
      c.draw(indices, 0, 1);
      const handle = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture;
      const shown = color(c.read(), 16, 16, 32);
      c.setTexture(0, null);
      return { handle, shown };
    };
    const pixel = new Uint8Array(4);
    const levels = (texture: Texture3D, handle: WebGLTexture) => {
      const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
      gl.bindFramebuffer(gl.FRAMEBUFFER, inspect);
      const colors: string[] = [];
      for (let level = 0; level < texture.levels; level++) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, level);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        colors.push(color(pixel, 0, 0, 1));
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
      return colors.join(" ");
    };
    const paint = (texture: Texture3D, red: number, green: number, blue: number) => {
      c.setRenderTarget(texture);
      c.clear(red, green, blue, 1);
      c.setRenderTarget(null);
    };

    const texture = c.createTexture(8, 8);
    for (let i = 0; i < 4; i++) {
      paint(texture, 1, 0, 0);
      check(show(texture, plain).shown === "ffff0000", "a target read at full size changed");
    }
    made(0, "levels no draw reads were made");

    // An upload of one level leaves the others as drawn: those below it, and those above.
    texture.upload(new Uint32Array(4 * 4).fill(0xff0000ff), 1);
    made(1, "an upload did not make the drawn levels first");
    let { handle, shown } = show(texture, plain);
    check(shown === "ffff0000", "an upload of a smaller level changed the drawing");
    check(
      levels(texture, handle) === "ffff0000 ff0000ff ffff0000 ffff0000",
      "an upload changed other levels than its own",
    );
    paint(texture, 0, 1, 0);
    texture.uploadBytes(new Uint8Array(8 * 8 * 4).fill(255), 0);
    ({ handle } = show(texture, plain));
    check(
      levels(texture, handle) === "ffffffff ff00ff00 ff00ff00 ff00ff00",
      "an upload over the drawing changed its smaller levels",
    );

    // The first draw that filters between levels makes them, and later drawings at once.
    paint(texture, 0, 0, 1);
    halved = 0;
    ({ handle, shown } = show(texture, mipped));
    check(shown === "ff0000ff", "a mipped read of a drawing");
    made(1, "a mipped read did not make the levels");
    check(
      levels(texture, handle) === "ff0000ff ff0000ff ff0000ff ff0000ff",
      "a mipped read made wrong levels",
    );
    check(show(texture, mipped).shown === "ff0000ff", "a second mipped read");
    made(1, "levels were made twice");
    for (let i = 0; i < 3; i++) {
      paint(texture, 1, 1, 0);
      made(i + 2, "levels a draw reads were not made as the drawing ended");
      check(show(texture, mipped).shown === "ffffff00", "a mipped read of a later drawing");
      made(i + 2, "a read made levels already made");
    }

    // A streaming texture drawn from its third level is drawn from the first once drawn into.
    const streaming = c.createTexture(8, 8, false, "bgra", 2);
    streaming.upload(new Uint32Array(2 * 2).fill(0xff0000ff), 2);
    streaming.upload(new Uint32Array(1).fill(0xff0000ff), 3);
    check(show(streaming, mipped).shown === "ff0000ff", "a streaming texture's smaller levels");
    paint(streaming, 0, 1, 0);
    ({ handle, shown } = show(streaming, mipped));
    check(shown === "ff00ff00", "a streaming texture drawn into");
    check(
      levels(streaming, handle) === "ff00ff00 ff00ff00 ff00ff00 ff00ff00",
      "a streaming texture drawn into kept smaller levels",
    );

    check(gl.getError() === gl.NO_ERROR, "target levels polluted GL state");
    return { passed: true };
  } finally {
    gl.generateMipmap = generate;
    gl.deleteFramebuffer(inspect);
    c.dispose();
    check(live.size === 0, "target levels leaked GPU resources");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
