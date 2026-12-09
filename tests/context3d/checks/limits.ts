import { WebGLContext3D } from "@swf2es/context3d/webgl";

import { check, color, create, rejects, shader } from "./context.ts";

export function resourceLimits(): { passed: boolean } {
  const options = {
    maxBuffers: 2,
    maxPrograms: 1,
    maxTextures: 1,
    maxBufferBytes: 12,
    maxTextureBytes: 256,
  };
  const owned = create(options);
  const c = owned.backend;
  try {
    const names = [
      "maxBuffers",
      "maxVertexBuffers",
      "maxIndexBuffers",
      "maxPrograms",
      "maxTextures",
      "max2DTextures",
      "maxRectangleTextures",
      "maxCubeTextures",
      "maxBufferBytes",
      "maxVertexBufferBytes",
      "maxIndexBufferBytes",
      "maxTextureBytes",
      "max2DTextureBytes",
      "maxRectangleTextureBytes",
      "maxCubeTextureBytes",
      "maxTargetDepthBytes",
      "maxTargetColorBytes",
    ] as const;
    const invalid = [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1];
    const handles = owned.created;
    for (let i = 0; i < names.length; i++) {
      for (let j = 0; j < invalid.length; j++) {
        rejects(() => new WebGLContext3D(owned.gl, { [names[i]]: invalid[j] }));
        check(owned.created === handles, "invalid limits allocated GPU handles");
      }
    }

    const indices = c.createBuffer(4, 0);
    const vertex = c.createBuffer(1, 1);
    const allocated = owned.created;
    c.setIgnoreResourceLimits(true);
    options.maxBuffers = 100;
    options.maxBufferBytes = 100;
    rejects(() => c.createBuffer(1, 0));
    check(
      owned.created === allocated,
      "buffer count rejection allocated handles or reread options",
    );
    vertex.dispose();
    const afterDispose = owned.created;
    rejects(() => c.createBuffer(3, 0));
    check(owned.created === afterDispose, "buffer byte rejection allocated GPU handles");
    const replacement = c.createBuffer(2, 0);
    replacement.dispose();
    replacement.dispose();
    indices.dispose();
    c.createBuffer(3, 1).dispose();

    const program = c.createProgram();
    rejects(() => c.createProgram());
    program.dispose();
    c.createProgram().dispose();

    const rectangle = c.createRectangleTexture(8, 8);
    const textureHandles = owned.created;
    rejects(() => c.createRectangleTexture(8, 8));
    check(owned.created === textureHandles, "texture count rejection allocated GPU handles");
    rectangle.dispose();
    rejects(() => c.createTexture(8, 8));
    check(owned.created === textureHandles, "texture mip budget rejection allocated GPU handles");
    c.createRectangleTexture(8, 8).dispose();
    check(owned.gl.getError() === owned.gl.NO_ERROR, "resource quotas changed GL state");
  } finally {
    c.dispose();
    check(owned.live.size === 0, "budget test retained GPU handles");
    owned.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  const depth = create({ maxTextures: 2, maxTextureBytes: 512, maxTargetDepthBytes: 256 });
  try {
    const c = depth.backend;
    c.setIgnoreResourceLimits(true);
    c.configure(32, 32);
    const first = c.createRectangleTexture(8, 8);
    const second = c.createRectangleTexture(8, 8);
    c.setRenderTarget(first, true);
    c.clear(0, 1, 0, 1);
    const handles = depth.live.size;
    rejects(() => c.setRenderTarget(second, true));
    check(depth.live.size === handles, "target depth quota rejection leaked handles");
    const pixel = new Uint8Array(4);
    depth.gl.readPixels(0, 0, 1, 1, depth.gl.RGBA, depth.gl.UNSIGNED_BYTE, pixel);
    check(color(pixel, 0, 0, 1) === "ff00ff00", "target depth failure lost the old target");
    first.dispose();
    c.setRenderTarget(second, true);
    c.clear(1, 0, 0, 1);
    depth.gl.readPixels(0, 0, 1, 1, depth.gl.RGBA, depth.gl.UNSIGNED_BYTE, pixel);
    check(color(pixel, 0, 0, 1) === "ffff0000", "target depth budget was not released");
    const reused = depth.created;
    c.setRenderTarget(second, false);
    c.setRenderTarget(second, true);
    check(depth.created === reused, "cached depth storage was charged or allocated again");
    check(depth.gl.getError() === depth.gl.NO_ERROR, "target depth quotas changed GL state");
  } finally {
    depth.backend.dispose();
    check(depth.live.size === 0, "target depth budget retained handles");
    depth.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  const cube = create({ maxTextureBytes: 6 * 340, maxBuffers: 0, maxPrograms: 0 });
  try {
    const c = cube.backend;
    rejects(() => c.createBuffer(1, 0));
    rejects(() => c.createProgram());
    const texture = c.createTexture(8, 8, true);
    const handles = cube.created;
    rejects(() => c.createTexture(8, 8));
    check(cube.created === handles, "cube mip budget rejection allocated handles");
    texture.dispose();
    c.createTexture(8, 8).dispose();
  } finally {
    cube.backend.dispose();
    check(cube.live.size === 0, "cube budget retained handles");
    cube.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  for (let raised = 0; raised < 2; raised++) {
    const entry = create(raised ? { maxIndexBuffers: 4097 } : { maxIndexBuffers: undefined });
    try {
      for (let i = 0; i < 4096; i++) {
        entry.backend.createBuffer(1, 0);
      }
      if (raised) {
        entry.backend.createBuffer(1, 0);
      } else {
        rejects(() => entry.backend.createBuffer(1, 0));
      }
      entry.backend.dispose();
      check(entry.live.size === 0, "buffer count budget retained handles");
    } finally {
      entry.backend.dispose();
      entry.gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }

  drawLargeBuffers();
  return { passed: true };
}

/** The central pixel is red in AIR with a 65-word stride and with vertex 65535. */
function drawLargeBuffers(): void {
  const { backend: c, gl, live } = create();
  try {
    c.configure(32, 32);
    c.setIgnoreResourceLimits(true);
    const program = c.createProgram();
    program.upload(shader(false), shader(true));
    c.setProgram(program);
    c.setConstants("fragment", 0, [1, 0, 0, 1], 1);
    const indices = c.createBuffer(3, 0);
    // The last vertex starts the second upload when packing four-word attributes.
    const last = 4096;
    indices.upload([0, 1, last], 0, 3);

    const wide = c.createBuffer(last + 1, 65);
    const vertices = new Float32Array(3 * 65);
    vertices.set([-1, -1, 0, 1], 5);
    vertices.set([1, -1, 0, 1], 70);
    vertices.set([0, 1, 0, 1], 135);
    wide.upload(vertices, 0, 2);
    wide.upload(vertices.subarray(130), last, 1);
    c.setVertex(0, wide, 5, "float4");
    const draw = (pixel: string) => {
      c.clear(0, 0, 0, 1);
      c.draw(indices, 0, 1);
      check(color(c.read(), 16, 16, 32) === pixel, "large buffer draw changed the center pixel");
    };
    draw("ffff0000");
    wide.uploadBytes(new Uint8Array(65 * 4), 0, last, 1);
    draw("ff000000");
    wide.upload(vertices.subarray(130), last, 1);
    draw("ffff0000");

    const high = c.createBuffer(65536, 4);
    high.upload([-1, -1, 0, 1, 1, -1, 0, 1], 0, 2);
    high.upload([0, 1, 0, 1], 65535, 1);
    c.setVertex(0, high, 0, "float4");
    indices.upload([65535], 2, 1);
    c.setIgnoreResourceLimits(false);
    draw("ffff0000");
    indices.upload([0], 2, 1);
    draw("ff000000");
    check(gl.getError() === gl.NO_ERROR, "large buffer draw produced a WebGL error");
  } finally {
    c.dispose();
    check(live.size === 0, "large buffer draw retained GPU handles");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
