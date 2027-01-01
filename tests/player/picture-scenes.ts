// Kept pictures (RenderViewOptions' keepPictures) of what a picture could show wrong: each scene
// played in a view that keeps them and in one that does not, every frame compared, and what must
// have a picture, or must not, counted. Pictures have all the time they ask for, so that a run is
// the same on any machine.
//
//   node tests/player/picture-scenes.ts [scene...] [--gpu]
import assert from "node:assert/strict";
import { PbjAssembler } from "../pbj-assembler.ts";
import { withPage } from "./chrome.ts";

const gpu = process.argv.includes("--gpu");
const asked = process.argv.slice(2).filter((a) => !a.startsWith("--"));

/** Kernels: what it filters in stripes by where on the stage it is, and a blend that inverts. */
const STRIPES = new PbjAssembler()
  .version(1)
  .name("stripes")
  .param("in", "float2", "f0.rg", "_OutCoord")
  .input(0, 4, "src")
  .param("out", "float4", "f1.rgba", "dst")
  .sample(false, "f1.rgba", "f0.rg", 0)
  .ld("f2.r", 0.125)
  .op("mov", "f3.r", "f0.r")
  .op("mul", "f3.r", "f2.r")
  .op("fract", "f3.r", "f3.r")
  .op("mul", "f1.r", "f3.r")
  .op("mul", "f1.g", "f3.r")
  .op("mul", "f1.b", "f3.r")
  .bytes();
const INVERSE = new PbjAssembler()
  .version(1)
  .name("inverse")
  .param("in", "float2", "f0.rg", "_OutCoord")
  .input(0, 4, "back")
  .input(1, 4, "fore")
  .param("out", "float4", "f1.rgba", "dst")
  .sample(false, "f1.rgba", "f0.rg", 1)
  .sample(false, "f2.rgba", "f0.rg", 0)
  .ld("f3.r", 0.5)
  .op("mul", "f2.r", "f3.r")
  .op("add", "f1.r", "f2.r")
  .ld("f1.a", 1)
  .bytes();

interface Result {
  name: string;
  /** The frame most channels differ in by over the scene's bound, and how many. */
  frame: number;
  over: number;
  /** The most any channel does, in any frame. */
  most: number;
  /** More than it allows, or something it counts that is not so. */
  failed: string | null;
  shown: number;
  made: number;
}

const { value, exception } = await withPage(
  "runSwf",
  (evaluate) =>
    evaluate<Result[]>(`(async () => {
  const { RenderView } = await import("@swf2es/player/scene");
  const { BitmapObject, Container, ShapeObject, StaticTextObject, CONTENT, TRANSFORM } =
    await import("/player/display/display.js");
  const { Drawing } = await import("/player/display/drawing.js");
  const { filterDefaults } = await import("/player/display/filters.js");
  const { ShapeMask } = await import("/player/display/mask-shapes.js");
  const { BitmapStore } = await import("/player/bitmap/bitmap.js");
  const { Tessellator } = await import("@swf2es/native/render");
  const { readPbj } = await import("@swf2es/format");
  const tessellator = new Tessellator();
  const asked = ${JSON.stringify(asked)};
  const SIZE = 128;
  const BACK = [0x40, 0x50, 0x60, 0xff];

  let ids = 0;
  const draw = (...parts) => {
    const d = new Drawing();
    for (const [color, x, y, width, height] of parts) {
      d.beginFill({ type: "solid", color });
      d.drawRect(x, y, width, height);
      d.endFill();
    }
    return d;
  };
  // A character of a SWF's, as any number of instances share: rectangles of a colour each.
  const character = (...parts) => {
    const least = (i) => 20 * Math.min(...parts.map((p) => p[i]));
    const last = (i) => 20 * Math.max(...parts.map((p) => p[i] + p[i + 2]));
    const bounds = { xMin: least(1), yMin: least(2), xMax: last(1), yMax: last(2) };
    return {
      type: "shape",
      id: ++ids,
      shape: { bounds, edgeBounds: null },
      layers: draw(...parts).layers,
      mask: new ShapeMask({ read: () => { throw new Error("read as a mask"); }, used: () => {} }),
    };
  };
  const shape = (c) => new ShapeObject(c);
  const script = (d) => {
    const s = new ShapeObject(null);
    s.drawing = d;
    s.invalidate(CONTENT);
    return s;
  };
  const put = (parent, ...children) => {
    for (const c of children) {
      parent.addChildAt(c, parent.children.length);
    }
    return parent;
  };
  const box = (...children) => put(new Container(), ...children);
  const at = (o, tx, ty, a = 1, b = 0, c = 0, d = a) => {
    o.setMatrix({ a, b, c, d, tx, ty });
    return o;
  };
  const turned = (o, tx, ty, angle, s = 1) => {
    const [cos, sin] = [Math.cos(angle) * s, Math.sin(angle) * s];
    return at(o, tx, ty, cos, sin, -sin, cos);
  };
  const filtered = (o, ...f) => {
    o.filters = f;
    o.invalidate(CONTENT);
    return o;
  };
  const mode = (o, name) => {
    o.setBlendMode(name);
    return o;
  };
  const glow = (more) => ({
    ...filterDefaults("glow"), color: 0xffcc00, blurX: 6, blurY: 6, strength: 2, ...more,
  });
  const CROSS = character([0xffb08040, -20, -7, 40, 14], [0xff3070a0, -6, -20, 12, 40]);
  const cross = () => box(shape(CROSS));
  // Four squares of a colour each, which show which way a picture lies.
  const FOUR = character([0xff00aa00, 0, 0, 12, 12], [0xffffcc00, 12, 0, 12, 12],
    [0xffcc3300, 0, 12, 12, 12], [0xff0033cc, 12, 12, 12, 12]);
  // Something that moves each frame, so that the stage is drawn.
  const mover = (root) => {
    const o = script(draw([0xffffffff, 0, 0, 8, 8]));
    put(root, o);
    return (f) => at(o, f % 100, 118);
  };

  const make = (keepPictures, options) =>
    new RenderView({
      width: SIZE,
      height: SIZE,
      background: 0x405060,
      preserveDrawingBuffer: true,
      fillTessellator: tessellator.tessellate,
      samples: 4,
      ...options,
      checked: keepPictures && options.checked !== false,
      keepPictures,
      keepPicturesTime: Number.POSITIVE_INFINITY,
    });
  const pixels = (view) => {
    const gl = view.gl;
    const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
    const out = new Uint8Array(width * height * 4);
    view.webgl.state.bindFramebuffer(null);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    if (gl.getError() !== gl.NO_ERROR) {
      throw new Error("WebGL failed");
    }
    return out;
  };

  const scenes = {};
  /**
   * Scene \`name\`: \`build(view)\` gives a root, moved on by step(frame, view) before each frame. A
   * frame fails with over \`allow\` channels off by over \`over\`, and the scene where told(view, times
   * pictures were shown) says what is wrong. \`from\`: the first frame compared. \`light\`: how much
   * of all that is brighter than the background any frame of pictures may have more or less than the
   * others have on average: a hairline's 4 samples a pixel make up to 5% more of it or less turned
   * one way than another, where a picture's 16 make the same of it however it is turned.
   */
  const scene = (name, build, { frames = 30, over = 8, allow = 0, options = {}, from = 0, light = 0, told } = {}) => {
    scenes[name] = () => {
      const on = make(true, options);
      const off = make(false, options);
      const seed = ids;
      const a = build(on);
      ids = seed;
      const b = build(off);
      const result = { name, frame: -1, over: -1, most: 0, failed: null, shown: 0, made: 0 };
      const lit = [];
      let drawn = 0;
      try {
        for (let f = 0; f < frames; f++) {
          a.step?.(f, on);
          b.step?.(f, off);
          on.render(a.root);
          off.render(b.root);
          result.shown += on.pictureCounts.shown;
          if (f < from) {
            continue;
          }

          const x = pixels(on);
          const y = pixels(off);
          let count = 0;
          let most = 0;
          let bright = 0;
          let brightOff = 0;
          for (let i = 0; i < x.length; i++) {
            const d = Math.abs(x[i] - y[i]);
            most = Math.max(most, d);
            count += d > over ? 1 : 0;
            bright += x[i] - BACK[i % 4];
            brightOff += y[i] - BACK[i % 4];
          }
          drawn += brightOff / (frames - from);
          if (on.pictureCounts.shown > 0) {
            lit.push([f, bright]);
          }
          result.most = Math.max(result.most, most);
          if (count > result.over) {
            Object.assign(result, { frame: f, over: count });
          }
          if (count > allow && !result.failed) {
            result.failed = "frame " + f + " differs in " + count + " channels, by up to " + most;
          }
        }
        for (const [f, bright] of light > 0 ? lit : []) {
          if (Math.abs(bright - drawn) > light * drawn) {
            result.failed ??= "frame " + f + " has " + (bright / drawn).toFixed(3) + " times the light";
          }
        }
        result.made = on.pictureCounts.made;
        result.failed ??= told?.(on, result.shown, a) ?? null;
      } catch (e) {
        result.failed = String(e?.stack ?? e).slice(0, 700);
      } finally {
        on.destroy();
        off.destroy();
      }
      return result;
    };
  };
  // A stage of what \`setup\` puts on it, and something that moves.
  const stage = (setup) => (view) => {
    const root = box();
    const step = setup(root, view);
    const go = mover(root);
    return {
      root,
      step(f, v) {
        go(f);
        step?.(f, v);
      },
    };
  };
  const some = (view, shown) => (shown > 0 ? null : "no picture was shown");
  const none = (view, shown) => (shown === 0 ? null : shown + " pictures were shown");

  // Its picture's quad lives as long as the picture: off the stage, or on one that stands, for
  // longer than other geometries that go undrawn.
  scene("away", stage((root) => {
    const p = at(filtered(cross(), glow()), 50, 50);
    put(root, p);
    return (f) => {
      if (f === 50) {
        root.removeChild(p);
      } else if (f === 450) {
        put(root, p);
      }
    };
  }), { frames: 470, told: some });
  scene("still-stage", stage((root) => {
    put(root, at(filtered(cross(), glow()), 50, 50));
    return (f, view) => {
      for (let i = 0; f === 50 && i < 400; i++) {
        view.endFrame();
      }
    };
  }), { frames: 60, told: some });
  // Let go of with it: parts that come and go leave no quads and no pages.
  scene("left", stage((root, view) => {
    const parts = Array.from({ length: 40 }, (_, i) =>
      at(filtered(box(shape(character([0xff000000 + i * 99, 0, 0, 9, 9], [0xff808080, 5, 5, 9, 9]))), glow()),
        (i % 8) * 15, Math.floor(i / 8) * 15));
    put(root, ...parts);
    return (f) => {
      if (f === 50) {
        view.most = view.geometryCount;
        for (const p of parts) {
          root.removeChild(p);
        }
      }
    };
  }), {
    frames: 750,
    told: (view, shown) => {
      const { held, bytes } = view.pictureCounts;
      return shown < 600 ? "only " + shown + " shown"
        : held || bytes ? held + " pictures left"
        : view.geometryCount > 8 ? view.geometryCount + " geometries left of " + view.most : null;
    },
  });

  // What filters made is shown again while a part stands: a picture is only for one that stays, or
  // that blends, or comes again.
  scene("passing-by", stage((root) => {
    const live = [];
    return (f) => {
      const c = character([0xff000000 + f * 7919, -9, -9, 18, 18], [0xff808080, 0, 0, 9, 9]);
      const p = at(filtered(box(shape(c)), glow()), 20 + (f % 5) * 20, 20 + (f % 4) * 25);
      live.push(p);
      put(root, p);
      if (live.length > 20) {
        root.removeChild(live.shift());
      }
    };
  }), { frames: 80, told: none });

  // Filters whose images no number tells of: neither shown from another's picture nor frozen.
  const map = (right) => {
    const s = new BitmapStore(24, 24, true, 0xff808080);
    s.fillRect({ x: right ? 12 : 0, y: 0, width: 12, height: 24 }, 0xffc0c080);
    return s;
  };
  const bend = (store, scale) => ({
    ...filterDefaults("displacementMap"), mapBitmap: { $store: store }, componentX: 1, componentY: 2,
    scaleX: scale, scaleY: scale, mode: "wrap",
  });
  for (const checked of [true, false]) {
    scene("own-displacement" + (checked ? "-checked" : ""), stage((root) => {
      const s = map();
      put(root, at(filtered(shape(FOUR), bend(s, 16)), 20, 20), at(filtered(shape(FOUR), bend(s, 60)), 70, 20));
      const p = shape(FOUR);
      put(root, at(filtered(p, bend(s, 0)), 20, 70));
      return (f) => {
        if (f % 10 === 0) {
          filtered(p, bend(map(f % 20 === 0), f));
        }
      };
    }), { options: { checked }, told: none });
  }

  // Drawings that go by more than their own shape: turned, mirrored or elsewhere they are others.
  scene("culled", stage((root) => {
    const d = new Drawing();
    for (const [color, points, side] of [[0xffff0000, [0, 0, 30, 0, 0, 30], 1], [0xff00ff00, [0, 40, 0, 10, 30, 40], -1]]) {
      d.beginFill({ type: "solid", color });
      d.drawTriangles(points, [0, 1, 2], null, side);
      d.endFill();
    }
    const p = filtered(box(script(d)), glow());
    put(root, p);
    return (f) => at(p, 60 + f / 7, 40, Math.floor(f / 8) % 2 ? -1 : 1, 0, 0, 1);
  }), { frames: 60, over: 80, allow: 200, told: some });
  const collapsed = (matrix) => ({
    type: "gradient", radial: false, focal: 0, spread: 0, linearRgb: false, matrix,
    stops: [{ ratio: 0, color: 0xffff0000 }, { ratio: 255, color: 0xff0000ff }],
  });
  scene("collapsed-gradient", stage((root) => {
    const d = new Drawing();
    d.beginFill(collapsed({ a: 0.02, b: 0, c: 0, d: 0, tx: 15, ty: 15 }));
    d.drawRect(0, 0, 30, 30);
    d.endFill();
    const p = filtered(box(script(d)), glow());
    put(root, p);
    return (f) => turned(p, 60, 60, Math.floor(f / 8) * (Math.PI / 2) + 0.001 * f);
  }), { frames: 60, over: 80, allow: 60, told: none });
  scene("stage-bitmap", stage((root) => {
    const tiles = new BitmapStore(4, 4, true, 0xff00ff00);
    tiles.fillRect({ x: 0, y: 0, width: 2, height: 4 }, 0xffff00ff);
    const place = { a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 };
    const c = character([0xff000000, 0, 0, 30, 30]);
    c.layers[0].fills[0].fill = { type: "image", image: tiles, matrix: place, repeat: true, smooth: false };
    put(root, at(mode(box(shape(c)), "multiply"), 10, 10), at(mode(box(shape(c)), "multiply"), 61, 10));
    const d = new Drawing();
    d.beginFill({ type: "image", image: tiles, matrix: place, repeat: true, smooth: false });
    d.drawRect(0, 0, 30, 30);
    d.endFill();
    const p = mode(box(script(d)), "multiply");
    put(root, p);
    return (f) => at(p, 10 + Math.floor(f / 5), 60);
  }), { told: none });
  const line = (width, more) => ({
    width, color: 0xffffffff, startCap: 0, endCap: 0, join: 0, miterLimit: 3, noHScale: false,
    noVScale: false, pixelHinting: false, noClose: false, fill: null, ...more,
  });
  for (const [name, more] of [["fixed", { noHScale: true, noVScale: true }], ["tall", { noHScale: true }]]) {
    scene("line-" + name, stage((root) => {
      const d = new Drawing();
      d.lineStyle(line(60, more));
      d.moveTo(0, 0);
      d.lineTo(20, 0);
      d.lineTo(20, 20);
      const p = filtered(box(at(script(d), 0, 0, 1.5, 0, 0, 0.5)), glow());
      put(root, p);
      return (f) => turned(p, 50, 40, Math.floor(f / 8) * (Math.PI / 2));
    }), { frames: 40, options: { resolution: 2 }, told: none });
  }

  // Low quality and one sample: neither edges nor bitmaps smoother than the stage's.
  for (const [name, options, quality] of [["low", {}, "LOW"], ["one-sample", { samples: 1 }, "HIGH"]]) {
    scene(name, (view) => {
      view.quality = quality;
      return stage((root) => {
        const store = new BitmapStore(8, 8, true, 0xffff0000);
        store.fillRect({ x: 0, y: 0, width: 4, height: 8 }, 0xff0000ff);
        const bitmap = new BitmapObject(store);
        bitmap.smoothing = true;
        // Moving, its edges through pixels' centres.
        const plain = box(shape(CROSS), at(shape(FOUR), 1, 1), at(shape(CROSS), 3, 9), shape(CROSS));
        put(root,
          plain,
          turned(mode(cross(), "screen"), 30.3, 30.6, 0.4),
          turned(filtered(cross(), glow()), 90, 30, 0.4),
          turned(mode(box(bitmap), "add"), 30, 80, 0.4, 3));
        return (f) => at(plain, 80.5 + (f % 16), 80.5);
      })(view);
    }, { frames: 45, options, told: some });
  }

  // An opaque background: what holds one has no picture, and other views' parts keep theirs.
  scene("opaque-background", stage((root) => {
    const back = shape(CROSS);
    back.setOpaqueBackground(0x00ff00);
    put(root, at(mode(box(back), "multiply"), 30, 40), at(mode(cross(), "multiply"), 90, 40));
  }), { told: (view) => (view.pictureCounts.shown === 1 ? null : view.pictureCounts.shown + " shown, not 1") });

  // Not yet all there: a line that could not be stroked, and a bitmap still to come.
  const later = (name, spoil) =>
    scene(name, (view) => {
      const good = spoil(view);
      return stage((root) => {
        const d = new Drawing();
        d.beginFill({
          type: "image", image: new BitmapStore(4, 4, true, 0xff00ffff),
          matrix: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }, repeat: true, smooth: false,
        });
        d.lineStyle(line(80));
        d.drawRect(5, 5, 30, 30);
        d.endFill();
        put(root, at(mode(box(script(d), shape(CROSS)), "screen"), 40, 40));
        return (f) => {
          if (f === 10) {
            good();
          }
        };
      })(view);
    }, { frames: 160, from: 140, over: 64, told: some });
  later("line-later", (view) => {
    const take = view.lineCache.take;
    view.lineCache.take = () => null;
    return () => { view.lineCache.take = take; };
  });
  later("bitmap-later", (view) => {
    const texture = view.paints.paintTexture;
    view.paints.paintTexture = () => null;
    return () => { view.paints.paintTexture = texture; };
  });

  // More masks in one another than are counted: what is past them is drawn whole, but for its
  // layer's box, which a picture has no part in.
  scene("masks-full", stage((root) => {
    const p = box();
    for (let i = 0; i < 300; i++) {
      const clip = script(draw([0xffffffff, i > 280 ? -8 : -20, -20, 40, 40]));
      clip.depth = i;
      clip.clipDepth = 1000 - i;
      put(p, clip);
    }
    const inside = shape(CROSS);
    inside.depth = 400;
    put(root, at(mode(put(p, inside), "screen"), 40, 40));
  }), { frames: 12, told: (view) => (view.pictureCounts.held ? "a picture was kept" : null) });

  // At another scale, or on a stage of another size, drawn anew.
  scene("resized", stage((root) => {
    put(root, turned(mode(cross(), "screen"), 40, 40, 0.3), at(filtered(cross(), glow()), 85, 40));
    return (f, view) => {
      if (f === 45) {
        view.resize(SIZE, SIZE, 3);
      } else if (f === 90) {
        view.scale = 0.5;
      }
    };
  }), { frames: 135, over: 48, told: some });

  // In the room of others, soon after those left: a page full of large parts, then as many with
  // nothing in their middle.
  const RING = [[0, 0, 200, 20], [0, 180, 200, 20], [0, 20, 20, 160], [180, 20, 20, 160]];
  scene("room", stage((root) => {
    const full = (i) => character([0xffff0000 + i, 0, 0, 200, 200], [0xff00ff00, 40, 40, 20, 20]);
    const ring = (i) => character(...RING.map(([x, y, w, h]) => [0xff0000ff - i, x, y, w, h]));
    let live = [];
    return (f) => {
      if (f % 60 === 0) {
        for (const p of live) {
          root.removeChild(p);
        }
        live = Array.from({ length: 81 }, (_, i) =>
          at(mode(box(shape(f ? ring(i + f) : full(i))), "lighten"), (i % 9) * 12, Math.floor(i / 9) * 12));
        put(root, ...live);
      }
    };
  }), {
    frames: 100,
    over: 48,
    options: { keepPicturesBudget: 1 << 24 },
    told: (view) => {
      const { evicted, bytes, shown } = view.pictureCounts;
      return evicted < 81 ? "only " + evicted + " made room"
        : bytes > 1 << 24 ? bytes + " bytes"
        : shown < 60 ? "only " + shown + " shown" : null;
    },
  });

  // A round of more than there is room for, each put on the stage again on every frame, as a script
  // may: kept in part, not each let go of for the next just before it comes round again.
  scene("round", stage((root) => {
    const parts = Array.from({ length: 160 }, (_, i) =>
      at(mode(box(shape(character([0xffff0000 + i, 0, 0, 200, 200], [0xff00ff00, 40, 40, 20, 20]))), "lighten"),
        (i % 8) * 12, (i >> 3) % 5 * 12));
    return (f) => {
      const first = Math.floor(f / 20) * 40;
      for (let i = 0; i < 40; i++) {
        root.removeChild(parts[(Math.floor((f - 1) / 20) * 40 + i + 160) % 160]);
      }
      put(root, ...parts.slice(first % 160, (first % 160) + 40));
    };
  }), {
    frames: 320,
    over: 48,
    options: { keepPicturesBudget: 1 << 24 },
    told: (view, shown) => (view.pictureCounts.made > 260 ? view.pictureCounts.made + " made"
      : shown < 6000 ? "only " + shown + " shown" : null),
  });

  // A script's drawing drawn anew and put on top again at once, as if it was never looked at.
  scene("redrawn", stage((root) => {
    const d = draw([0xffcc3300, 0, 0, 20, 20]);
    const p = at(filtered(script(d), glow()), 50, 50);
    put(root, p);
    return (f) => {
      if (f % 50 === 49) {
        d.beginFill({ type: "solid", color: 0xff000000 | (f * 0x50301) });
        d.drawRect(0, 0, 20, 20);
        d.endFill();
        p.invalidate(CONTENT);
        root.removeChild(p);
        put(root, p);
      }
    };
  }), { frames: 150, options: { checked: false }, told: some });

  // Blended by GL where what is below is opaque, and only there; the pixels' alpha is compared too.
  const blends = (root) => {
    ["add", "multiply", "screen"].forEach((m, i) =>
      put(root, at(mode(cross(), m), 25 + 38 * i, 40)));
  };
  scene("on-transparent", stage((root) => {
    put(root, at(shape(character([0x80ff8000, 0, 0, 100, 20])), 10, 40));
    blends(root);
  }), { over: 4, options: { transparent: true }, told: some });
  scene("on-erased", stage((root) => {
    put(root, at(mode(box(shape(character([0xc0000000, 0, 0, 110, 30]))), "erase"), 10, 30));
    blends(root);
  }), { over: 4, options: { transparent: false }, told: some });
  // On an opaque stage they are drawn among the fills, by the same program: in no layer.
  scene("on-opaque", (view) => {
    const use = view.gl.useProgram;
    view.programs = 0;
    view.gl.useProgram = function (program) {
      view.programs++;
      use.call(this, program);
    };
    const built = stage(blends)(view);
    return {
      root: built.root,
      step(f, v) {
        v.programsLast = v.programs;
        v.programs = 0;
        built.step(f, v);
      },
    };
  }, {
    over: 4,
    told: (view, shown) =>
      shown === 0 ? "no picture was shown"
        : view.programsLast > 0 ? view.programsLast + " programs a frame" : null,
  });

  // Where in a pixel an unfiltered one lies is its picture's own.
  scene("fraction", stage((root) => {
    // Along each axis alone.
    [[0, 0], [0.5, 0], [0, 0.5], [0.25, 0.5]].forEach(([x, y], i) =>
      put(root, at(mode(cross(), "screen"), 30 + x + 60 * (i % 2), 30 + y + 55 * (i >> 1))));
  }), { over: 24, told: some });

  // Turning, and grown or shrunk past what its picture bears: drawn anew at the size it has.
  scene("grown", stage((root) => {
    const white = character([0xffffffff, -20, -7, 40, 14], [0xffffffff, -6, -20, 12, 40]);
    const parts = [filtered(cross(), glow()), mode(box(shape(white)), "add")];
    put(root, ...parts);
    return (f) => {
      const s = f < 12 ? 0.4 : f < 24 ? 2 : f < 36 ? 0.5 : 1.1;
      parts.forEach((p, i) => turned(p, 34 + 60 * i, 50, f / 9, s));
    };
  }), { frames: 48, over: 110, allow: 20, told: some });
  // A hairline as wide as on the stage, whatever the step of scale its picture is drawn at.
  scene("hairline", stage((root) => {
    const d = new Drawing();
    d.lineStyle(line(0));
    for (let i = 0; i < 9; i++) {
      d.moveTo(0, i * 6);
      d.lineTo(48, i * 6);
    }
    const p = mode(box(script(d)), "screen");
    put(root, p);
    return (f) => turned(p, 60, 20, 0.3 + f / 40, 1.01);
  }), { frames: 40, over: 255, light: 0.02, told: some });

  // What goes by the box of what it filters, which is another with a picture in it: neither what has
  // such a filter nor what is in it is drawn from one, and what is beside it is.
  const shader = (bytes) =>
    ({ kernel: readPbj(new Uint8Array(bytes)), values: new Map(), images: new Map() });
  const offset = () => {
    const f = filterDefaults("colorMatrix");
    return { ...f, matrix: f.matrix.map((n, i) => (i === 19 ? 128 : n)) };
  };
  const BY_BOX = {
    shader: () => ({ ...filterDefaults("shader"), shaderUse: shader(${JSON.stringify([...STRIPES])}) }),
    displacement: () => bend(map(true), 24),
    offset,
    bias: () => ({
      ...filterDefaults("convolution"), matrixX: 3, matrixY: 3, matrix: new Array(9).fill(1),
      divisor: 9, bias: 40, preserveAlpha: false, clamp: false, color: 0, alpha: 0.5,
    }),
    gradient: () => ({
      ...filterDefaults("gradientGlow"), type: "outer", blurX: 5, blurY: 5, colors: [0xff0000, 0x00ff00],
      alphas: [0.5, 1], ratios: [0, 255],
    }),
    blend: (holder) => {
      holder.setBlendShader(shader(${JSON.stringify([...INVERSE])}));
      mode(holder, "shader");
      return glow();
    },
  };
  for (const name of Object.keys(BY_BOX)) {
    scene("in-box-" + name, stage((root) => {
      const moving = script(draw([0xff20c020, 0, 0, 10, 10]));
      // What blends is drawn from a picture at once, what only glows or moves later.
      const plain = box(...Array.from({ length: 5 }, (_, i) => at(shape(CROSS), i, i / 2)));
      const holder = box(mode(cross(), "screen"), at(filtered(cross(), glow()), 4, 30), at(plain, 30, 10), moving);
      put(root, at(filtered(holder, BY_BOX[name](holder)), 40, 45));
      return (f) => {
        at(plain, 30, 10 + f / 9);
        at(moving, 10 + (f % 9), -20);
      };
    }), { frames: 50, told: none });
  }
  scene("beside-box", stage((root) => {
    const holder = box(mode(cross(), "screen"));
    put(root, at(filtered(holder, offset()), 30, 45), at(mode(cross(), "screen"), 90, 45));
  }), { told: (view) => (view.pictureCounts.shown === 1 ? null : view.pictureCounts.shown + " shown, not 1") });
  // Nor what is blended ALPHA, which clears its box of what lies below it in its layer.
  const cut = (inside) => stage((root) => {
    const moving = script(draw([0xff20c020, 0, 0, 10, 10]));
    const part = at(filtered(cross(), glow()), 4, 0);
    const holder = mode(inside ? box(part, moving) : part, "alpha");
    const below = shape(character([0xffd0d0ff, 0, 0, 90, 90]));
    put(root, at(mode(box(below, at(holder, 45, 45)), "layer"), 20, 15));
    return (f) => (inside ? at(moving, 10 + (f % 9), -20) : turned(part, 45 + f / 3, 45, f < 20 ? 0 : f / 9));
  });
  scene("alpha", cut(false), { frames: 50, told: none });
  scene("in-alpha", cut(true), { frames: 50, told: none });
  // Nor what lies, in a layer of a blend mode alone, over a blend whose pixels read otherwise than
  // they look: adl reads them so under the box of what is filtered, or blended, over them.
  for (const under of ["invert", "subtract", "erase"]) {
    scene("over-" + under, stage((root) => {
      const moving = script(draw([0xff20c020, 0, 0, 6, 6]));
      const first = mode(shape(character([0xff2848a0, 0, 0, 40, 50])), under);
      const blurred = (color) => filtered(box(shape(character([color, 0, 0, 30, 20]))), { ...filterDefaults("blur"), blurX: 4, blurY: 4 });
      const layer = mode(box(first, at(blurred(0xffc08040), 15, 3), at(mode(blurred(0xff40a060), "screen"), 15, 27), moving), "layer");
      put(root, at(shape(character([0xffffffff, 0, 0, 64, 50])), 0, 0), at(layer, 20, 30));
      return (f) => at(moving, f / 7, 54);
    }), { frames: 50, told: none });
  }
  // Nor does a plain part there, whose picture would reach into the box of what is filtered beside it.
  for (const under of ["invert", "subtract", "erase"]) {
    scene("beside-" + under, stage((root) => {
      const moving = script(draw([0xff20c020, 0, 0, 4, 4]));
      const first = mode(shape(character([0xff2848a0, 0, 0, 90, 60])), under);
      const plain = box(...[0, 1, 2, 3, 4].map((i) => at(shape(character([0xffd04040 + i * 0x2800, 0, 0, 20 - 3 * i, 20 - 3 * i])), i, i)));
      const blurred = filtered(box(shape(character([0xffc08040, 0, 0, 30, 20]))), { ...filterDefaults("blur"), blurX: 4, blurY: 4 });
      const layer = mode(box(first, at(plain, 10, 10), at(blurred, 34, 10), moving), "layer");
      put(root, at(shape(character([0xffffffff, 0, 0, 100, 60])), 0, 0), at(layer, 15, 20));
      return (f) => {
        at(moving, f / 7, 70);
        at(plain, 10 - (f % 3) * 0.05, 10);
      };
    }), { frames: 50, told: none });
  }
  // Its own box too, at more pixels than one to the stage's.
  for (const resolution of [1, 3]) {
    scene("filled-" + resolution, stage((root) => {
      const square = () => box(shape(character([0xffd04020, 0, 0, 24, 24])));
      const shadow = { ...filterDefaults("dropShadow"), blurX: 4, blurY: 4 };
      const turning = filtered(square(), offset());
      put(root, at(filtered(square(), glow({ blurX: 4, blurY: 4 }), offset()), 10, 15),
        at(filtered(square(), shadow, offset()), 70.3, 15.6),
        turned(filtered(square(), offset()), 30.4, 60.4, 0.5, 1.5), turning,
        at(filtered(box(at(filtered(square(), offset()), 3, 3)), glow()), 10, 85));
      return (f) => turned(turning, 90, 60, ((f >> 1) % 6) / 5);
    }), { frames: 50, options: { resolution }, told: none });
  }

  // A tint pads nothing: of sides that end inside a pixel of the canvas none is cut. Squares of 14,
  // as the stage cuts one of an odd size itself.
  scene("tinted", stage((root) => {
    const tint = filterDefaults("colorMatrix");
    const red = { ...tint, matrix: tint.matrix.map((n, i) => (i === 4 ? 90 : n)) };
    const square = () => filtered(box(shape(character([0xff2040d0, 0, 0, 14, 14]))), red);
    put(root, at(square(), 11, 13), at(square(), 51, 30), at(mode(square(), "screen"), 81, 61));
  }), { frames: 50, options: { resolution: 1.5 }, told: some });

  // Filters round a part that filters and blends read what of it lies past the stage's side.
  for (const name of ["lighten", "screen"]) {
    scene("over-the-side-" + name, stage((root) => {
      const pale = box(shape(character([0xffe0e0ff, 0, 0, 40, 30])));
      const part = mode(filtered(pale, glow({ blurX: 12, blurY: 12 })), name);
      const below = shape(character([0xff203040, 0, 0, 60, 60]));
      const moving = script(draw([0xff20c020, 0, 0, 5, 5]));
      const around = glow({ blurX: 20, blurY: 20, color: 0xff2020, strength: 3 });
      const blur = { ...filterDefaults("blur"), blurX: 8, blurY: 8 };
      put(root, filtered(box(at(below, 30, 95), at(part, 40, 124), moving), around, blur));
      return (f) => at(moving, 10 + (f % 9), 20);
    }), { frames: 45, told: some });
  }

  // Drawn past its bounds: a mitred corner's tip, and a shape larger than its SWF's tag says.
  const tip = () => {
    const d = new Drawing();
    d.lineStyle(line(240, { color: 0xffff4040, join: 2 }));
    d.moveTo(-20, 20);
    d.lineTo(0, -20);
    d.lineTo(20, 20);
    return script(d);
  };
  const larger = () => {
    const c = character([0xffb08040, -20, -20, 40, 40]);
    c.shape.bounds = { xMin: -340, yMin: -340, xMax: 340, yMax: 340 };
    return shape(c);
  };
  for (const [name, art] of [["mitre", tip], ["past-bounds", larger]]) {
    scene(name, stage((root) => {
      const plain = box(...Array.from({ length: 5 }, (_, i) => at(art(), i, i / 2)));
      put(root, at(filtered(box(art()), glow({ blurX: 3, blurY: 3 })), 32, 60),
        at(mode(box(at(filtered(box(art()), glow({ blurX: 3, blurY: 3 })), 0, 0)), "screen"), 95, 60), plain);
      return (f) => at(plain, 40 + f / 3, 40);
    }), { frames: 50, over: 24, told: none });
  }

  // Another view of the same list clears the flags this one's numbers follow.
  scene("two-views", (view) => {
    const other = make(false, {});
    let part;
    let inner;
    const built = stage((root) => {
      inner = shape(FOUR);
      part = mode(box(inner, shape(CROSS)), "screen");
      put(root, at(part, 40, 40));
      return (f) => {
        const by = f % 12 < 6 ? 0 : 20;
        if (f % 6 === 0) {
          at(inner, by, 0);
          // The odd time, the other view alone sees it change.
          if (f % 12 === 0) {
            other.render(root);
          }
        }
        if (f === 59) {
          other.destroy();
        }
      };
    })(view);
    return built;
  }, { frames: 60, over: 48, options: { checked: false } });

  // A part shown on one view's stage, changed and given to another's that has drawn as many frames:
  // beside one that is as it was.
  for (const checked of [true, false]) {
    scene("moved-view" + (checked ? "-checked" : ""), (view) => {
      const keep = view.pictures !== null;
      const other = make(keep, { checked });
      const away = box();
      const was = shape(FOUR);
      const is = character([0xff00ff00, -12, -12, 24, 24]);
      const inner = box(was);
      const part = filtered(box(inner), glow());
      put(away, at(part, 30, 30));
      return stage((root) => {
        put(root, at(filtered(box(box(shape(FOUR))), glow()), 90, 40));
        return (f) => {
          at(was, f % 2, 0);
          other.render(away);
          if (f === 40) {
            inner.removeChild(was);
            put(inner, shape(is));
            away.removeChild(part);
            put(root, part);
          }
          if (f === 59) {
            other.destroy();
          }
        };
      })(view);
    }, { frames: 60, options: { checked }, told: some });
  }

  // A static text's glyphs lit by a TextSnapshot, and lit in another colour: as none of its parent's
  // tint is on them, with no picture then.
  for (const checked of [true, false]) {
    scene("selected-text" + (checked ? "-checked" : ""), stage((root) => {
      const glyph = { code: 65, records: [], advance: 1024, bounds: null };
      const font = { id: 1, name: "", glyphs: [glyph], em: 1024, ascent: 1024, descent: 0 };
      const matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
      const glyphs = Array.from({ length: 4 }, () => ({ index: 0, advance: 200 }));
      const records = [{ font: 1, height: 200, color: 0xff000000, x: 0, y: 200, glyphs }];
      const bounds = { xMin: 0, yMin: 0, xMax: 800, yMax: 200 };
      const text = new StaticTextObject(
        { type: "static", id: 2, definition: { id: 2, bounds, matrix, records } },
        new Map([[1, { type: "font", font }]]),
      );
      const part = mode(box(shape(FOUR), text), "screen");
      part.colorTransform = {
        rMul: 1, gMul: 1, bMul: 1, aMul: 1, rAdd: 0, gAdd: 60, bAdd: 0, aAdd: 0,
      };
      put(root, at(part, 40, 50));
      return (f) => {
        if (f % 30 === 29) {
          const placed = text.glyphs;
          placed.selected = f % 90 === 29 ? undefined : Uint8Array.of(0, 1, 1, 0);
          placed.selectColor = f % 90 === 59 ? 0xffffff00 : 0xff00ffff;
          text.invalidate(CONTENT);
        }
      };
    }), { frames: 150, options: { checked }, told: some });
  }

  // Drawn again at the display's resolution, a bitmap in a part too.
  scene("display-bitmap", stage((root, view) => {
    const s = new BitmapStore(50, 50, true, 0);
    const art = box(at(shape(CROSS), 25, 25, 0.8, 0.5, -0.5, 0.8));
    const b = new BitmapObject(s);
    b.smoothing = true;
    const p = filtered(box(b), glow());
    put(root, at(p, 30, 30), at(mode(cross(), "screen"), 100, 100));
    return (f, v) => {
      if (f === 1) {
        const before = s.version;
        const m = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
        v.drawInto(s, art, m, 0, 0, 50, 50, 4);
        v.drawn(s, art, m, 0, 0, 50, 50, 4, true, before, 0);
      }
    };
  }), { frames: 40, over: 32, options: { resolution: 3, bitmapResolution: "display" },
    told: (view) => (view.displayBitmapCount ? null : "no bitmap at the display's resolution") });

  const names = Object.keys(scenes).filter((n) => !asked.length || asked.includes(n));
  const results = [];
  for (const n of names) {
    results.push(scenes[n]());
    await new Promise((r) => setTimeout(r));
  }
  return results;
})()`),
  gpu,
);
assert.equal(exception, null, exception ?? undefined);
const results = value as Result[];
for (const r of results) {
  console.log(
    `${r.failed ? "FAIL" : "ok  "} ${r.name}: ${r.failed ?? `${r.over} over, ${r.most} at most`}` +
      ` (${r.made} made, ${r.shown} shown)`,
  );
}

assert.ok(results.length > 0, `no scene of ${asked.join(", ")}`);
assert.deepEqual(
  results.filter((r) => r.failed).map((r) => r.name),
  [],
);
console.log(`picture-scenes: ${results.length} scenes drawn from pictures as without them`);
