# @swf2es/render

The renderer of [swf2es](https://github.com/swf2es/swf2es): what a frame
draws as typed arrays (shapes, bitmaps, text, filters, blend modes, masks),
the planner that turns it into commands, a WebGL 2 backend at
`@swf2es/render/webgl`, and a CPU backend for BitmapData's draws at
`@swf2es/render/cpu`, over
[`@swf2es/native`](https://www.npmjs.com/package/@swf2es/native)'s raster
kernel (solid fills, bitmap fills and gradients so far). `new CpuBackend({ textureLimit })` says it
draws targets of that side at most, 32768 samples by default, the kernel's
own; a view that draws on a GPU as well passes the GPU's, so that a draw
takes the same samples on either. The core uses no GPU and no DOM;
`@swf2es/render/ramps` is its gradient ramps alone, which the player
imports with itself. The player drives it
([`@swf2es/player`](https://www.npmjs.com/package/@swf2es/player),
`@swf2es/player/scene`); most pages want
[`@swf2es/web`](https://www.npmjs.com/package/@swf2es/web).

```sh
npm install @swf2es/render
```

[docs/renderer.md](https://github.com/swf2es/swf2es/blob/main/docs/renderer.md)
describes its design.

Apache-2.0 ([LICENSE](LICENSE)).
