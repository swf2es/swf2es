# Bitmaps

`BitmapData` keeps ARGB words in a JS-owned `Uint32Array`. A uniform
bitmap can keep just one word. A single-pixel read can use it directly,
and a clipped fill covering every pixel can replace it. A full overwrite
can even drop shared library pixels without decoding them. Once a caller
has seen the store's own array, a fill updates it in place so retained
views, including subarrays, still see the changes. A shared array stays
with its original owner on the first write. The GPU path tracks its own
newer contents and the fill needed to recover them on context loss.

A clone shares private JS pixels until a write or the first public
array view. A read of one pixel or a vector of values can use the
shared array directly. Exposing `pixels`, `texels` or `readable` makes a
private copy first so a later write still reaches that view. An array
already given out or being written by a bulk input needs an immediate
snapshot. Large clones retain the constructor's allocation check.

Disposal can keep one unshared, unpublished buffer of at most 1 MiB
per module instance. A store of the same size can take it for a fill
or a copy. Both operations overwrite every word before the next read.
A store with an active writer cannot contribute a buffer.

`setPixel32` premultiplies RGB by alpha and `getPixel32` divides back,
with Flash's rounding (Ruffle's `bitmapdata_accuracy` tabulates every
alpha and value). `getPixel` drops the alpha. On an opaque bitmap
ordinary writes set alpha to 255. Some operations, including `threshold`,
`colorTransform` and `applyFilter`, can leave alpha values below 255 there.
Pixel reads, histogram, clone and a plain copy between opaque bitmaps
preserve those words. The screen, comparison, encoding and direct draws
see the colour at alpha 255 (`BitmapStore.drawable`). The store keeps a
versioned copy for that view only when the two can differ.

The constructor accepts a side from 1 through 107,374,182 and at most
536,625,144 pixels. AIR accepts 32,752 × 16,384 and 65,513 × 8,191, but
rejects a bitmap one pixel wider in either case. An invalid size or an
allocation failure during construction raises ArgumentError 2015. A
uniform store can defer allocating up to 64 MiB. A failed allocation
on first use then raises the engine's RangeError.

`dispose` empties the store.
Subsequent reads, including its dimensions, throw 2015. A second
`dispose` does nothing. A `Bitmap` that already held the data keeps its
reported bounds until reassignment and draws nothing. Both operands of
`compare` must be live. A disposed BitmapData passed as a source to
`draw` or `drawWithQuality`, or as the target of `hitTest`, raises
ArgumentError 2005.

## Rectangles and copies

`pixelEdge` rounds each edge independently to the nearest pixel, breaking
ties toward even (`bitmapdata_rectangle_rounding`). It clamps each edge
to ±(2^30 − 1) and maps NaN to the least signed integer. An x of NaN or
infinity covers nothing. An infinite width reaches the bitmap's edge.
`colorTransform` treats a NaN height from a positive top as reaching the
bottom because the height wraps in integer arithmetic. `merge`,
`copyChannel`, `paletteMap`, `threshold` and `pixelDissolve` take a
negative size as the interval it spans backwards (`spanRect`). The
other operations treat it as empty.

Destination, mask and hit-test points truncate toward zero. A NaN or
a value outside the signed integer range lands off the bitmap.
Clipping a source rectangle moves the destination point with it. An
in-place `copyPixels` that moves right and down by at most the size of
its rectangle can also write gaps to the left of or above the source
(`copyGaps`, `bitmap-rects`). The store fills those gaps with opaque
black for opaque bitmaps and clear black for transparent ones.

`copyPixels` composites transparent pixels onto an opaque destination
even with `mergeAlpha` off. In-place copies read rows bottom-up only
when moving down without moving left, and columns right to left when
moving right (`bitmapdata_copypixels_self`). A transparent mask scales
each premultiplied channel by its alpha (256 for 255), shifted down 8.
A gap in the mask leaves the destination alone. An opaque mask has no
effect, including outside its bounds. When the destination also supplies
the mask, some movements require different traversal orders for the two
inputs. The store saves only the rows still needed. Compositing uses
`s + ((d * (256 - sa)) >> 8)` per channel (`bitmapdata_copypixels_alpha_*`).

`merge`, `paletteMap`, `threshold` and `copyChannel` in place visit pixels
left to right, top to bottom. Each reads what earlier writes left behind.
The first two and `copyChannel` divide out alpha only on transparent
stores. They take all four bytes of an opaque store as written and
restore alpha to 255 on the destination. They process four pixels at a
time unless a move right by one to three pixels would change what the
next pixel reads.
A colour matrix processes groups of four from the start of each row.
`pixelDissolve` in place operates on the source rect whatever the point.

A `Bitmap` watches its store through a weak reference held by the store.
A changed version tells the renderer to update its texture. A write
only has to notify a watcher again after the last change has been seen.
`lock` and `unlock` validate the store. Rendering already batches the
writes between frames.

In `packages/player/src/bitmap/`, `bitmap.ts` holds the store: who has its
newest pixels, and who is told of a change. The rest has files of its own:

- `pixel-format.ts`: the premultiplied arithmetic.
- `pixel-rect.ts`: the rounding and clipping rules.
- `pixel-words.ts`: `getVector`, `setPixels` and the like.
- `copy-pixels.ts`: `copyPixels`, with the ways a copy can go listed at its
  start, and `copy-targets.ts`: which stores keep their pixels in native
  memory for it.
- `ops.ts`: the other pixel operations.
- `symbol-stores.ts`: the stores of a SWF's own bitmaps.

In `@swf2es/native`, the render module
(`packages/native/src/render/pixels.zig`) runs the loops of `noise`,
`perlinNoise`, `copyChannel`, `colorTransform`, `merge`, `paletteMap`,
colour matrices, and eligible copies and thresholds. It stages bounded
bands of rows. `transferRows` moves a contiguous band in one transfer
and copies a strided region row by row. Overlapping inputs that need
Flash's read order stay together or use the store's JS loops.

For repeated tile copies, each aligned row can reuse a typed view of its
source. A table starts only after two passes' worth of rows with the same
layout. It holds views into the live buffer, so changes to the pixels
need no invalidation. The buffer is the weak key. A replacement after
Wasm growth starts a new table. The budget of 8,448 views per realm
covers two sheets of 4,096 rows each and 256 rows of scratch. Reaching
the limit drops the tables, never any pixels.

A trapped band gets one retry in a fresh instance. For `copyPixels` and
`threshold`, JS can then resume at the first uncommitted row. The count
of threshold matches includes only committed bands. Other operations
leave the unprocessed bands as they were if the retry fails.

### Copies into one bitmap

A game that draws its sprites into one bitmap calls `copyPixels`
hundreds of times a frame. Copying a 64 × 64 tile's rows of the
destination and the source into the module, and the result out, took two
thirds of such a call, and a smaller tile was blended in JS for that
reason. So a store that is copied into often keeps its pixels in the
module: `CopyTarget` (`packages/native/src/render/copy-target.ts`) is an
instance of the render module whose memory is one store's own, and the
store's array is a view of it. Behind the pixels it keeps up to 1,048,576
pixels of whole sources, each at the version it was taken at, so that a
copy from a tile sheet or a sprite is one call into the module and moves
no rows in or out. A source is kept once as many of its pixels were staged
as it holds, so one that changes before every copy costs no more than the
rows it gives, and pixels moved as they are from such a source are copied
straight into the view.

A store moves there at a frame's first copy, once the frames before copied
1,048,576 pixels into it, or twice its own if that is more
(`RecentCopies`). Each call counts for 64 more, pixels moved as
they are for an eighth, since they gain less, and what was copied counts for
a 32nd less with each frame that passes. Frames are counted at 30 ms apart or
more, as one of any player begins, so that neither the display's rate nor
other players on the page change what moves. So a bitmap made, filled and
disposed in one frame never moves, nor does one copied into now and then.
Within a single frame it takes 4,194,304 pixels and eight times the store's,
where the move costs a twentieth of the copies before it at most: a script
that does all its copies in one frame still gains.

`bitmap/copy-targets.ts` keeps count of them. There are at most eight, those
not yet collected among them, because a browser lets a page reserve only
some 128 wasm memories. A memory refused is not asked for again until the
last player ends, because V8 collects all garbage before each refusal, which
takes 100 ms and more. After 120 of those frames without a copy the store takes its
pixels back into an array of its own; where there is no memory for one, it
stays as it is for good. The last player's end takes nothing back: the
memory goes with the store, which is held weakly, and a page that holds on
to one reads it there. A store whose pixels are replaced, as by a readback
from the GPU, moves again after as many more copies. Everything else reads
and writes the view like any other array. The memory never grows, so the
view is never detached, but code must not hold on to a store's `pixels` from
one call to the next, since they may move in between.

In place, or with the destination as the mask, copies keep to the loops
above. The kernel (`copyPlaced`) gives the same pixels as they do. It looks
for runs of sixteen clear or solid pixels, which sprites mostly are, and
skips or moves them.

### Reads and writes of many pixels

`setPixels`, `setVector`, `getPixels`, `copyPixelsToByteArray` and
`getVector` process a full-width rectangle as one run and a narrower
rectangle as a run per row. The ByteArray path works on its buffer
directly. The native `words` kernel takes runs of at least 1,024 pixels
four at a time. It sets alpha to 255 on writes to opaque stores,
premultiplies or divides back for transparent ones, and reverses the
bytes of big-endian words. Long runs between Vectors and transparent
bitmaps pass through a reusable 256 KiB scratch buffer. Opaque Vector
writes, short runs and refused work use JS loops. `getVector` allocates
its packed array of doubles at the final length.

If a ByteArray ends partway through a row, `setPixels` consumes the
complete words and throws EOFError 2030. Only complete rows have been
converted. The partial row retains the original ARGB words, even on an
opaque bitmap. When a transparent bitmap holds a channel above its
alpha, AIR divides the channels and combines them with bitwise OR. Any
overflow can set bits in the next channel. The single-pixel and bulk
getters, histogram, comparison and channel operations all see that
colour. Composition can still need saturated channels.

## Pixel operations

The `bitmap-ops` player case and the corpus check these rules against
Flash. `noise` uses Park-Miller's minimal standard generator
(`x · 16807 mod (2^31 − 1)`, a seed of 0 taken as 1 and a negative
seed as `1 − seed`). It draws one value `low + r % (high − low + 1)` per channel
in RGB order, then alpha for a transparent bitmap.

`colorTransform` has width-dependent rounding in 64-bit AIR. From 16
pixels across, complete groups of four use single-precision reciprocals
of alpha. The native module stores the reference CPU's approximations
for all 256 byte values to reproduce them on other CPUs. The tail and
shorter rows use integer division with the reciprocal truncated before
multiplication. Scaling alpha alone scales the stored bytes directly.
An opaque bitmap's RGB is already straight when the alpha multiplier
is at least 1 and its offset is non-negative. `merge` computes
`((s · m + d · (256 − m)) >> 8) & 0xFF` with an unsigned multiplier.
`copyChannel` from more than one channel copies 0.

`threshold` masks both the stored pixel and the comparison value, then
compares unsigned words. A copied miss retains its stored bits. The fill
is premultiplied from SWF 9 on. SWF 8 writes it directly. For an in-place
`pixelDissolve`, AVM1 writes the supplied fill directly at every version
and AS3 premultiplies it. `getColorBoundsRect` masks the stored word and
compares it with the entire premultiplied search colour. An opaque
bitmap includes alpha on both sides. A sole hit at the origin gives
an empty rectangle.

A point `hitTest` on a transparent store compares the entire unsigned
word with `threshold × 2^24` using strict greater-than. At exactly
the threshold, black misses and a nonzero colour hits. Rectangles and
bitmaps compare alpha inclusively. A point on an opaque store can hit
its far edge, and two opaque bitmaps can hit where their edges touch.
A first point, or a second bitmap's point, that would place its bitmap
beyond int's range raises ArgumentError 1508.

`histogram` reuses four sets of counters. A uniform bitmap needs just
four bin updates. The render module counts a large rectangle in bands of
up to 1 MiB. It converts four pixels at once and publishes counts only
when every band succeeds. Small or narrow rectangles, and a scan the
module refuses, take the JS loop. `floodFill` extends horizontal spans, checking
the previous row again only where a span extends beyond its parent.

`draw` moves its matrix in twips in an int, so a pure translation of
NaN, Infinity or past the int's range draws at 0. With scaling it draws
nowhere. A move within 2^30 twips of the ends wraps round to near 0.

`pixelDissolve` visits the rect, clipped to both bitmaps, in Flash's own order, a Galois
LFSR over ⌈log2 w⌉ + ⌈log2 h⌉ bits whose taps for every width from 2 to
26 bits were read off adl, a state standing for (s & (2^bw − 1), s >> bw)
and skipped outside the rect; each call writes numPixels and returns the
next state; every call writes the origin too, 0 starts at the tap, a
seed past the states steps down to them as any state does, its bits
shifted out, or to 0, which writes the origin from then on, a count of 0
or a rect a pixel wide or high gives the seed back, and a count past the
w · h − 1 states a round visits is one round and the remainder, which
gives Flash's seed without its loop (Flash itself takes seconds over
2^31 − 1). `paletteMap` makes each copied pixel the sum, wrapping at 32
bits, of its straight channels' entries in the four tables, a
missing table its channel itself; `compare` is 0 for the same pixels,
-3 and -4 for another width and height, or a new transparent BitmapData
of each differing pixel's colour difference, opaque, or where only alpha
differs of the alpha difference in every premultiplied channel (the
`palette-compare` case).

`perlinNoise` follows SVG's feTurbulence (`bitmap/turbulence.ts`, after
Ruffle's port). Park-Miller seeds four channels of gradients and each
octave takes its own offset. Only the requested channels advance through
the four sets of gradients. TypeScript sets up the tables and `pixels.zig`
computes each sample in double precision. The generated alpha caps each
RGB byte (`perlin-noise`).

A double outside the signed integer range converts to −2^31, as on x86.
Large octaves can take the lattice past this limit. The sum settles well
before 1,024 octaves, so the kernel caps the unsigned count there. A
negative base is taken as its magnitude. For stitching, AIR fits each
frequency to its own side, using the y frequency for both y candidates.

## Drawing into a bitmap

After checking the source, `drawWithQuality` checks the quality name
before the blend mode. Both names are case-sensitive, even for an
empty source. An invalid quality raises ArgumentError 2004 and an
invalid blend mode raises 2008. A BitmapData draw has no blend shader,
so `shader` draws like `normal`.

A `BitmapData` or `Bitmap` source goes straight to `drawBitmap` in
`bitmap/composite.ts`. It uses the CPU and clips the projected outline
to the destination and `clipRect`. Other display objects use the
host's `drawer` to render the subtree through the matrix. WebGL can
composite onto the store's texture or return a snapshot for the player
to composite. A CPU drawer (`@swf2es/player/cpu`) can supply the same
premultiplied ARGB layout, including in node.

### Bitmap sampling

The outline and the image use different grids. `bitmap/draw-grid.ts`
projects the corners through twips and rounds them to subpixels.
The number of samples per side is 1 at low quality, 2 at medium,
4 at high and best, and 8 or 16 for the corresponding explicit grids.
Each subpixel scanline intersects the outline at its upper edge.
Intersections round to the nearest subpixel with ties going to even.
A row has a span of covered pixels and, within it, a span where every
sample lies inside and every tap is available. The interior needs no
per-pixel coverage or clamp checks.

The inverse uses 16.16 steps. For each axis, offset the first sample by
half the length of its step vector and account for a reversed direction.
An unturned draw with an integral inverse origin and a horizontal step
of one texel in either direction uses nearest samples even if the image
stretches or shrinks vertically.
A `Bitmap` brings its own `pixelSnapping` and `smoothing`. With automatic
snapping a near-unit translation can land on whole pixels. With
`never` the outline can retain a partial edge even when the image
itself samples whole pixels. A `Bitmap` of up to 262,144 pixels can
cache a clear-border test on its data. A plain move skips the test.
A blend or tint can trigger it. A later write preserves the decision
and a clone gets a fresh test. Without outline antialiasing a straight
draw rounds its first corner down and its last one up. Under reflection
this can shrink the rectangle to nothing.

When an opaque source holds reduced alpha, a blend or translucent tint
uses the stored value. A blend treats an opaque destination as having
alpha 255 even after an earlier mask lowered it. A normal draw of a
`Bitmap` moved by whole pixels between opaque stores copies all four
bytes. For its `BitmapData` drawn directly, this holds when the two
whole images coincide. With only some scanlines covered, an erase
that clears a pixel restores opaque alpha when each covered scanline
spans the pixel. A horizontal cut instead leaves the previous alpha.

From SWF 15 on, and for a `Bitmap` even earlier, a reduction can use
halved images while both dimensions divide evenly and both rows and
columns of the inverse span at least two source pixels. A small clip
can build only the window it needs. Smoothing uses fixed-point weights.
Complete groups can interpolate in two passes, with a different
rounding order for the tail. At best quality a reduction can average
more than four taps. Edge samples discard missing taps. Interior samples
can repeat the final row or column, so the sampler counts repeated
texels together even for a very large footprint.

For normal blending between separate stores the native `DrawKernel`
stages only the source rows it needs and the destination area.
`draw.zig` interpolates pairs of pixels together. The JS path handles
overlap, other blends, linear-light edges and cases the kernel declines.
Both paths use the same subpixel outline, inverse and colour arithmetic.
The player retains up to 8,192 columns of numeric scratch between draws
and clears references to both stores on return. A nested draw during a
texture read gets its own scratch.

### Display object snapshots

The snapshot renders only the object's bounds through
the matrix, a pixel wider and as far as its filters and those of what it
holds pad them, within the clip and the bitmap, so its cost is
the object's size, not the bitmap's; at 4 × 4 samples a pixel averaged
down, as Flash covers edges at its high quality (`drawWithQuality` takes
1, 2 or 4 for low, medium and high), in a pass of the stage's view of
its own (`RenderView.snapshot`), which leaves the objects' dirty flags
and kept outputs to the stage's. Fills and a Bitmap's texture are the
stage's while current, so a draw of the stage builds no fill geometry;
lines are built at the draw's own scale, and the whole is rendered n
times larger, so curves are no finer than on the stage. The samples are
halved on the GPU till a sample a pixel, and only the final pixels are
read back; a snapshot is composited unscaled at a whole pixel, which
copies each pixel straight. Each halving is exact: a pixel's four
premultiplied bytes fetched, summed and a half rounded up, floor((sum +
2) / 4), so 4 × 4 samples are two such halvings, not one division by 16,
and a draw's bytes follow neither the driver nor which pooled texture it
lands in (`tests/player/halved-draws.ts`). One linear read at the corner
the four share weighs them by a float the texture's size and the driver
decide, and a sum that is a half then rounds either way.

Filters in a draw run at the bitmap's pixels, not at its samples, as adl
filters what it draws into a bitmap at every quality
(`filters-draw-quality`): a filtered object's layer covers whole pixels,
is drawn at the samples, halved to the pixels as the draw's output is,
filtered there at a unit a pixel, and drawn back a texel a pixel, which
the draw's own halving gives back as it is (`planChain`'s `pixel`, the
target's `filterPixel`). Filtered at the samples and averaged, a blur
came out a pixel's box wider than adl's, a gradient bevel up to 19 a
channel off; a colour matrix taking alpha away took less of an edge
pixel covered in part, 24 off; and a convolution, whose taps are texels,
read samples for pixels, 120 off. A draw followed at the display's
resolution (below) filters as the stage shown that much larger does.

### Compositing and overlap

A bitmap draw applies the colour transform to the sampled row,
including the distinction between complete groups and scalar tails in
`colorTransform`. A snapshot of a display object takes a layer tint
instead. At a partial edge `normal` scales the source by coverage and
composites it over the destination. Other modes blend at full coverage
first, then composite the covered part of that result. The linear
quality modes of a `Bitmap` resolve partial coverage in linear light.
`alpha` and `erase` use the source layer as a mask. With bare
`BitmapData` there is no such layer. A fully covered pixel stays as it
was, while the partially covered edge still resolves over the destination.

When a bitmap draws into its own data, a later read can see an earlier
write. Rows advance from top to bottom. Within a row the amount read in
advance depends on the source, blend, smoothing and alignment. For
example, a small opaque `BitmapData` shifted right one pixel can repeat
its leftmost pixel across the row. On a longer row an aligned block of
sixteen source pixels can move together. For an opaque source, AIR can
sample the clamped ends from the outside in before it reads the middle.
On a rotated or sheared blend, it can hold a pixel cut partway across a
scanline until it samples the next such pixel. The runs in between can
already be visible. The player keeps the pending sample in the same row
scratch. `bitmap/draw-row.ts` tracks how far each run reads. Some
transformed self-draws still differ from AIR.

`invert` ignores the source's colour. The other blend modes combine
their products in 255ths and floor once per channel. When overlay or
hardlight chooses its high branch, an exact multiple of 255 gives the
preceding integer. For instance overlay of white on white gives 254
in every colour channel. A draw of a layer on the stage has its own
compositing path.

## Bitmaps on the GPU

The renderer uploads a store's premultiplied ARGB, as it is, into a
texture of its own when a Bitmap or a bitmap fill first shows it, and
again when the store's version has moved since (`scene/paints.ts`,
`storeTexture`). Every Bitmap showing a store samples that one texture,
smoothed or not as each asks.

By default a `draw` of a display object in the normal blend mode goes on
the GPU instead of through a snapshot read back (`RenderView.drawInto`):
the object is drawn as the snapshot draws it, into a layer of its own, as
it may show the store itself, and that layer over the store's texture,
source over, texel for texel. A draw with a colour transform goes the same
way (`RenderView.drawTinted`): the over pass tints each texel first, in
the whole-number arithmetic of the CPU's tint of a drawn layer
(`draw.zig`'s `tint`), so that the bytes are those the snapshot tinted on
the CPU would give. A synchronous readback waits for all the GPU's queued
work, which on some systems takes tens of milliseconds however small the
draw: an icon drawn tinted into a bitmap and only shown is then never
read back. A tint whose multipliers or offsets pass 2²² draws through the
snapshot (`tintFits`), as does a drawer without `drawTinted`.

A draw in any other blend mode goes that way too (`RenderView.drawBlended`):
the over pass reads what is below from its copy, and blends by the formulas
of `bitmap/composite.ts`, products in 255ths floored once, so that its bytes
are the CPU's (`tests/player/blended-draws.ts` compares them in every mode).
It is still a snapshot, read back at once and composited on the CPU, where

- erase or alpha goes into an opaque store, which it leaves holding alpha;
- the tint passes 2²², the store holds alpha or is larger than a texture;
- the automatic drawer has seen a script read what it draws, but for large
  draws WebGL is faster at, or knows nothing yet of so small a draw, or WebGL
  itself runs on the CPU ([below](#choosing-where-to-draw)).

However it was drawn, the texture is
then the store's newest pixels, its GPU copy (`GpuCopy`): shown as it
is, with nothing read back nor uploaded, and kept however long it goes
undrawn. The CPU's pixels are behind it till an operation reads them,
which brings the texture back once (`BitmapStore.readable`).

A read waits for all the GPU has queued, a busy frame's drawing often, and
as long for a bitmap of 20 by 20 as for a large one. A game that draws its
icons into some hundred small bitmaps and copies from each as it is first
needed would wait once for each. So the first read of a bitmap of up to
128 by 128 brings along the others whose newest pixels are on the GPU alone
(`ReadsAhead` in `scene/reads-ahead.ts`): all go into one pixel buffer,
4 MiB at most, and from there with one wait. Their bytes are kept beside the
textures, which stay the newest pixels, and a later read takes them unless
the bitmap was changed since. A script that reads few of what it draws loses
little: 2,048 may be fetched for nothing, then at most one batch in nine reads,
until reads find their bitmaps fetched again. Every drawer reads so, and each
bitmap's share of a batch's wait is what the automatic one takes its read for.

A scroll, a
fill and a copy that only moves whole pixels or replaces them with a
colour run on the texture too (`onGpu`), as copies and clears the GPU
does exactly, so that a SWF that draws and then scrolls on every frame,
or stamps clips into a backdrop, never waits for the GPU. After a fill of the
whole texture, a CPU read can reconstruct its pixels from the remembered
premultiplied colour, even if the context was lost in between. An opaque
store holding alpha, whose pixels read two ways, and a store larger than
a texture draw through the snapshot. A texture not drawn for a while is
let go of, and made again from the store when shown again, but not one
that alone holds what was drawn; after a lost context, every texture is
added again as it is drawn, and what only a lost texture held is lost
with it. Without WebGL, a store is the CPU's alone.

## Choosing where to draw

A CPU drawer can composite plain source over directly in its wasm
instance. It reads the clipped destination and finishes sampling all
sources before writing back to the store. A clear draw leaves the
store's version and any shared pixels alone. A draw with ink takes
writable pixels and calls `changed()` once. The [renderer](../renderer.md#drawing-into-a-bitmap-on-the-cpu)
describes the 4 MiB limit and the snapshot fallback.

With `drawer: "auto"` a view tracks two costs. A script reading
the GPU's newest pixels waits for a readback. Showing the CPU's newest
pixels without reading them costs an upload. After three consecutive
readbacks for the same display object, the fastest sets how many
samples the CPU may draw. Four successive uploads without a read send the work back to
WebGL. A history across draws lets the choice work even for a script
that creates a fresh display object every time. A draw in a blend mode other
than normal is left on WebGL while its pixels are not read, else goes by what
is faster ([Draws in a blend mode](../cpu-raster.md#draws-in-a-blend-mode)). The
[budget](../cpu-raster.md#2-where-it-plugs-in) caps the work at
6 Mi samples per draw, or more where the host gives the view threads, as
the desktop app's `--raster-threads` does, and WebGL is slow.

A new texture version invalidates the rasterizer's copy. For a texture
WebGL has already uploaded, the CPU can borrow the bytes from its owner.
If the owner is gone or the draw uses a feature the CPU cannot reproduce,
the view can still run the plan on WebGL. The choice leaves the stage
and the script's bitmap coordinates unchanged.

## Bitmaps at the display's resolution

Content often flattens vector art: it draws still layers into a BitmapData
the stage's size and shows that through a Bitmap, often unsmoothed, in the
layers' place. Flash stretches those pixels when the stage is shown larger,
and so does the renderer by default, so on a large or dense screen the art
turns blocky beside vectors drawn directly. With `bitmapResolution:
"display"` (RenderViewOptions, the element's `configure`, the desktop app's
View › Sharp Bitmaps), off by default, the renderer shows such a bitmap at
the screen's resolution instead (`scene/display-bitmaps.ts`).

The store itself goes on exactly as with the option off: every draw, fill,
read, copy and filter takes its own way, so what scripts read is the pixels
Flash's would be, whatever the option. Beside it the renderer keeps a record
of a store that was all of one colour (as made, or filled whole) and since
was only drawn into with display objects in the normal blend mode, with no
colour transform or one that changes nothing, and filled: `drawObject` tells
the renderer of each draw once done (`Drawer.drawn`), with the store's
version before it, and fillRect tells it of each fill (`BitmapStore.fillWatch`).
A record stands for the store while the store's version is the one it last
saw: anything else that changes the store (a pixel set, a copy into it, a
scroll, a draw of a bitmap or with a colour transform) leaves it behind,
and the record ends there till a whole fill or a draw into a store of one
colour starts it again. So does a draw whose subtree shows the store itself,
or one that would not draw the same again from the record (below). Reads
change no version and leave the record as it is.

Each frame a Bitmap on the stage shows a store with a record, the walk notes
the screen pixels one of the store's pixels takes there (`DisplayBitmaps.shown`),
the largest where several show it, the others then smoothed down. At the end of that
frame, where the scale is at least 1.1, the record is drawn
into a texture of the renderer's own, made at that scale exactly (2.7 stays
2.7), at most 4, within a texture and 16M texels: each draw as the stage would
draw the art at that scale, lines, filters and text at that many units a
pixel, hairlines a texel wide, at the draw's own sampling rate. Each tile's
sampled layer must fit the device's texture limit and a 16M-texel budget.
Strips spanning the shorter axis replace square tiles when they save passes
and draw at most as many padded pixels. The strip calculation includes the
texture pool's size rounding. Filters read past what they draw. A draw of
objects with filters draws each tile wider by their reach (half a blur's width
a pass, a shadow's distance, those within others added) and composites only
the tile's own texels (`drawIntoTexture`'s margin); where the reach leaves a
tile narrower than 128 texels, the draw goes whole, at fewer samples where it
is large.
Fills fill the texels under them, their edges rounded. From then on each
draw and fill the record follows goes into the texture too, and the Bitmap
shows the texture through a quad of its texels, each 1/zoom of a pixel:
where that lands them one for one on the screen's pixels, on whole pixels
and read unsmoothed, which gives what the stage drawing the same art gives;
elsewhere smoothed. While the record no longer stands for the store, the
Bitmap shows the store as with the option off, its texture let go of. So it
does where the store is shown at about a pixel a stage pixel, and once no
Bitmap showing it is on the stage, whether the walk reached it or, standing
unchanged, took its span as it was. Past the budget, a texture is asked for
again only every 60 frames.

The record is drawn only once a Bitmap shows the store, so what a draw drew
must still draw the same then: content that draws one scratch Shape, changed
between draws, several times before the bitmap is first shown gets no texture,
and its bitmap shows as with the option off. A record that no Bitmap on the
stage shows within 300 rendered frames of its last draw lets go of what it
drew, so a bitmap never shown (a thumbnail of loaded content) does not keep
that content alive; one shown before waits 1,800 rendered frames after it
left the stage. A bitmap whose record let go so, such as a screen cached in
a bitmap, taken off and brought back later, is shown at a texel a pixel, as
with the option off, until a fill of the whole of it starts its record again.

A record can be drawn again only while what it drew would draw the same:
`DisplayObject.invalidate` stamps each object with `pickWork.changes`
(`changedAt`), and a draw's object qualifies while nothing in its subtree is
stamped later than the draw (a visibility change on the source itself is ignored,
as in the original draw), none of the stores its fills sample changed
version, and nothing in it hangs on what lies outside the subtree or changes
unseen: a mask, 3D, a shader, a displacement map or a video. Where it no
longer does, the record ends and the Bitmap shows the store. When the scale
the store is shown at strays from the texture's by more than 0.2 % and holds
for eight rendered frames (a window resized or maximised, moved to a screen
of another density, a Bitmap scaled), the record is drawn again into a new
texture, which takes the old one's place once all of it drew. A record keeps
at most 256 draws and fills; a fill of the whole store starts it again, so a
store cleared and drawn into on every frame keeps one frame's.

A lost context ends every record begun before it, with a texture or not
(DisplayBitmaps' `generation`): what the store's own texture held of the
draws may have gone with it, which no version of the store tells, and the
Bitmap shows the store, as with the option off, till its record starts again.

What it costs: a store's texture takes zoom² times the store's memory, at
most 64 MB, and the textures together 256 MB by default
(`bitmapResolutionBudget`; less where `navigator.deviceMemory` says 4 GB or
less, 32 MB a GB, and 128 MB on a touch-only device), past which more stores
are shown as they are. Each draw the record follows into a texture renders
zoom² times the pixels again, in more tiles for a large store, beside the
store's own draw; each draw into a store with a record walks the drawn
subtree once more to note what it samples. The record is the store's alone
(a WeakMap keyed by it) and holds the objects drawn while its bitmap is shown
or waits to be, so art drawn and dropped lives as long as that; nothing
outside the store reaches the record, so a store let go of goes with its
record and its texture.

## A SWF's bitmaps

A SWF's bitmap characters are `DefineBits` with
`JPEGTables`, `DefineBitsJPEG2`, 3 and 4, and `DefineBitsLossless` and 2.
`format` reads a tag into either compressed pixels or an image to
decode. The lossless formats are pixels, inflated with the zlib `format`
already has, not as the SWF is read but when something first wants them
(a texture, a `BitmapData` of the symbol, a read): most of the bitmaps a
large application's SWFs define are never shown. They are held only
while a store holds them: a store of a lossless bitmap, which nothing
has written, lets go of them once a renderer has made its texture of
them, and inflates them again from the tag, the same pixels, when
something reads them (`getPixel`, a draw, a texture made again after it
went idle or with a lost context, Stage3D's upload). A bitmap a script
or a new store wants again after a collection took its pixels is kept
from then on, being wanted again and again; a texture made again does not
keep it, as one lost context would keep every bitmap shown. A store a
script wrote is its own and never let go of. An image is decoded once, as
the SWF is linked (below) or, where the host asks for it, at its first
use, and kept: the browser decodes only asynchronously, and a script may
read a bitmap's pixels at any time. Until then its tag's bytes alone are
held, viewed in the SWF's where copies would be much of it: a JPEG is put
in order, and `DefineBitsJPEG3`'s alpha inflated, as the decoder asks for
them, and neither is kept. Once decoded an image lets go of its tag, which
would keep all of an unloaded SWF's bytes for as long as the domain its
classes went into; one of up to 1 MB keeps it, as SWFs that define a
bitmap alike share its definition by those bytes. An image left to its
first use and not used yet keeps its SWF's bytes as a large SWF's sounds
and data do. Format 3 holds a
palette of RGB, or RGBA with the 2 tag, and rows of indices padded to 4
bytes; format 4 15-bit RGB, each 5-bit channel v widened
to v · 8 + 7 and 0 kept at 0; format 5 xRGB, or with the 2 tag ARGB
already premultiplied, which the store takes as it is. The JPEG tags are
an image: the JPEG, PNG or GIF bytes, with a JPEG's stray `FF D9 FF D8`
before its start dropped and a `DefineBits` tag's tables spliced in from
`JPEGTables`. `DefineBitsJPEG3` adds zlib'd alpha, one byte a pixel,
which goes beside the JPEG's colours as though they were premultiplied
already, so a colour above its alpha reads back as 255 (swf2es clamps it
to the alpha, which reads the same and keeps the store valid); a PNG or
GIF in it keeps its own alpha and the tag's is ignored, as Flash ignores
`DefineBitsJPEG4`'s and shows it opaque, though reported transparent. A
PNG's or GIF's alpha is premultiplied with the product floored, and the
bitmap is transparent. The player decodes the images when the SWF is
linked, beside its code, before its scripts run, through a decoder its
host may give and otherwise the browser's: WebCodecs' `ImageDecoder` for
a PNG or GIF, whose frame is copied as it is, straight alpha (its RGBA
conversion goes through premultiplied values and loses low alphas'
colours), and `createImageBitmap` through a canvas for a JPEG, which is
opaque; no JPEG library comes along. Firefox's `ImageDecoder` (159) gives
premultiplied colours in a format that says they are straight, which a
PNG of one translucent pixel tells, asked once: a `VideoFrame` of an
unpremultiplied `ImageBitmap` has them exactly there. Where there is no canvas (node, Deno,
Bun), the decoder is Wuffs' in `@swf2es/native/image`, loaded only there,
whose pixels are Chrome's byte for byte on every PNG, GIF and JPEG tried
(PNG's colour types and depths, palettes and tRNS, Adam7; JPEG baseline
and progressive, 4:4:4 to 4:1:1, greyscale and CMYK), as Wuffs' JPEG
decoder upsamples and transforms as libjpeg-turbo does, but where the
player's premultiplied pixels cannot tell (a tRNS-keyed pixel's colour),
and within 1 a channel for YCCK. It checks a PNG as far as Flash does,
each chunk's CRC through the IDATs and zlib's Adler-32, nothing after the
last IDAT but that a byte follows it, where Chrome passes an ancillary
chunk's wrong CRC and a wrong Adler-32; and it refuses a JPEG without a
scan, as Flash does (the package's README has the rest).
Flash shows an image as it is stored, whatever orientation its Exif data
gives (Flash Player 32 and adl, a JPEG and a PNG, in a tag and loaded), as
Wuffs does. A browser turns it, `createImageBitmap` whatever its
`imageOrientation` and `ImageDecoder` too, so they are given the file
without its Exif data (`bitmap/exif.ts`, the `bitmap-turned` case).

What is cut short or damaged Flash Player 32 draws as far as it goes,
whether a tag or a `Loader` brings it, and Wuffs' path does too: a JPEG,
progressive ones included, from its first scan on, without its EOI or
with a DNL after the scan, what the scans do not reach grey; a GIF from
its first frame's data on; and a PNG of more or fewer rows than it says
or an unknown filter, its missing rows black, or transparent if it has
alpha or a tRNS chunk. Chrome draws the JPEGs that are missing their end
too, but none of a progressive one cut in its scans, nor most GIFs cut
short, nor a PNG of too few rows. Some things still differ from Flash
there: a damaged GIF's rest is transparent, not of its first colour, as
that of a screen its frame does not cover is; a PNG's missing rows are
in Flash of samples of 0, so of its palette's first colour, with that
one's alpha, or opaque black in a grey or RGB one with a tRNS key; a
PNG's rows from an unknown filter on are missing, where Flash takes that
row as unfiltered and goes on; and a progressive JPEG with a damaged
table between its scans, or cut inside a DHT or SOS segment there, keeps
what the scans before drew, where Flash gives the first a bitmap of its
size without pixels and refuses the second. A PNG with a wrong CRC, a
wrong Adler-32 or wrong codes is such a bitmap in Flash too, and 0 × 0
here. Flash also shows, and Wuffs refuses, a PNG whose last IDAT's CRC
is wrong as far as the IDATs before it go, and one with a second IHDR or
an unknown critical chunk.

Flash's JPEG decoding matches
Chrome's to within 2 a channel at 4:4:4, but at 4:2:0 Flash's chroma is
neither repeated nor interpolated as libjpeg-turbo's is: it is smoother
than both, as IJG libjpeg 7's scaled inverse DCT upsamples it, which a
decoder that gives only pixels or planes cannot reproduce; such a JPEG
differs by some 6 a channel on average and up to 40 at sharp colour
edges, and `DefineBitsJPEG4`'s deblocking is not applied. A decoder of
swf2es's own would close both.

### Images decoded at their first use

A host may leave the images to their first use, with `imageDecoding:
"first-use"` in `Scripting`'s and `Avm1`'s options, `playInNode`'s or the
page's `configure()` (`"load"` is the default, and changes nothing). It
covers every SWF's images in both VMs, a main SWF's, an import's, a
loaded one's and a worker's: each of them brings its library through
`decodeImages`, which then gives each image character a `LateImage`
(`images.ts`) in place of its pixels. Nothing there is AVM1's own, so an
option for AVM1's imports alone would have been the same code and a
condition more. An image file a `Loader` or `loadMovie` brings by itself
is decoded as it comes all the same, on its way to be shown and with
nothing waiting for it.

A first use cannot wait for the browser's decoder, so the decoder is
Wuffs' in every host. `decodeImages` waits for its module, before the
SWF's scripts run; in a browser it is loaded for this alone, by the only
`import()` of `@swf2es/native/image`, a chunk of its own in a bundle, and
only once a SWF has an image. A host that gives a `decodeImage` of its
own, or null, keeps it, and the option means nothing: its answer comes
in a promise. So where Wuffs and the browser differ (above), the option
gives Wuffs' answer, which is Flash's for a PNG's checksums.

A store made of such an image (`symbolStore`) starts as a lossless
bitmap's that let go of its pixels does, released, with a `source` that
makes them, so whatever reads or draws it decodes it, and a fill over
the whole of it does not. Unlike a lossless one's it asks `source` once:
the `LateImage` keeps the pixels, which every store of the image shares
till written. A bitmap fill's store (`characterStore`) is asked for only
as it is drawn, and decodes then. SWFs that define an image alike share
one `LateImage`, as they share its pixels up front.

The automatic drawer learns from what draws take (`DrawChoice`), and a
draw may be the first use of an image, which says nothing of the CPU
against WebGL. `drawClock`, which times those draws, stands still while an
image is decoded.

Its size, and whether it is transparent, come from the file
(`imageSize` in `@swf2es/native/image`, `hasAlpha`, the JPEG tag's
alpha, inflated to see that it is whole) with the checks decoding begins
with: a PNG's CRCs, and the headers and tables before a JPEG's first scan
or a GIF's first frame. Past those a JPEG or a GIF is always drawn, so
that its size before its use is its size after it, and one that fails
them is 0 × 0 before as after. What they cannot see is a PNG's codes that
are wrong though its CRCs are right: such an image is transparent black
at its full size, as in Flash a bitmap of its size without pixels, where
it is 0 × 0 when decoded up front.

Wuffs' limit is 2^25 pixels, twice what a `BitmapData` a script makes may
have; a larger image, which a browser may decode, is 0 × 0, as in node.

The use waits for all of the decoding: 60 to 80 ms on a desktop CPU, in
Chrome and in node, for a photograph of 2048 by 2048 as a JPEG or a PNG.
Four of them, two of each, that an import exports
and nothing shows took 170 ms of its start and 64 MB, and take 7 ms and
no pixels held. Decoded images are not let go of.

### What Flash makes of them

What Flash cannot decode is a bitmap of
0 × 0, not transparent, whose size and `rect` read and which `dispose`
takes, while every other method throws ArgumentError 2015: an image
corrupt before its pixels begin, a `DefineBits` without `JPEGTables`, and a lossless tag written
with the short tag header, which Flash refuses whatever its data (the
long header, as Flash Pro writes, takes the same bytes). A class
SymbolClass binds to a bitmap and that extends `BitmapData` is
constructed with a copy of the pixels, the size its constructor passes
ignored (0 by 0 and −5 by 100000 alike); one that extends `Bitmap` gets
a new plain `BitmapData` of them each time. Placed on a timeline with
PlaceObject3's `HasImage`, as Flash Pro places one, a bitmap is a
`Bitmap` of its own copy, smoothing off and pixel snapping `auto`, its
data an instance of the bound class constructed with (1, 1), else a plain
`BitmapData`; without `HasImage` Flash takes the bound class for a
display object's and throws TypeError 2022, which swf2es does too.
A class SymbolClass binds to a `DefineBinaryData` and that extends
`ByteArray` starts with its bytes, at position 0; its instances share
them, each seeing what another writes until one is resized, as under adl
(the `crossbridge-runtime` case). Crossbridge keeps a C program's data
so. That case also has what Crossbridge's start asks of the player: the
domain memory on `ApplicationDomain`, the runtime's one, as avmshell's
`Domain` has it; `Worker.current`, the primordial (`isSupported` is
false, where AIR's is true, as no other worker can start); `Telemetry`,
never connected; and `System.disposeXML`, left to the collector.

## Bitmap and gradient fills

A bitmap fill is a shape's fill of type 0x40 to 0x43 or
`Graphics.beginBitmapFill`'s. Each maps the bitmap's pixels into the shape
by its matrix (a SWF's in twips, so divided by 20; `beginBitmapFill`'s in
pixels, the identity by default, repeating and not smoothed), and
`bitmap-fills` shows what Flash draws: a repeating fill tiles the bitmap,
a clipped one carries its edge pixels on beyond it, smoothed is bilinear
and not smoothed nearest, and a fill whose bitmap the SWF does not
define is solid red. A SWF's bitmap fill is resolved to its bitmap
character as the shape is read, the bitmaps being defined first, and is
drawn from one store made of the character's pixels; `beginBitmapFill`
keeps the BitmapData's store itself, so the fill shows its later changes,
the shape a view of the store as a Bitmap is. The renderer draws a fill
as geometry whose vertices carry where they sample the store's texture,
through the inverse of its matrix (`scene/shapes.ts`), each draw saying
whether it repeats or clamps and whether it is smoothed, so one texture
serves every fill of a store. Without scripts, a SWF's
images are decoded at `start` too, for its bitmap fills. A bitmap line
(`lineBitmapStyle`, a LINESTYLE2 bitmap fill) is filled with its bitmap
as a fill is (`line-bitmaps`, `line-fills`); `lineBitmapStyle` fills the
open line only while it has drawn nothing, as adl does, and takes a
disposed BitmapData without an error.

Gradient fills, a shape's linear, radial and focal ones and
`beginGradientFill`'s, are drawn from Flash's own ramp, which adl gives
pixel for pixel (the `gradients` and `gradient-ramps` cases and
`display/gradients.ts`'s tests): 256 colours, each channel spanned
between two stops in integers, c₀ + ⌊(c₁ − c₀) · j / w⌋ for the entry j
past the stop of a span w wide, alpha too, then premultiplied as
c · (a + 1) >> 8; in linear RGB, spanned in 8-bit linear light, each
byte taken there and back by floored tables, the ends too, which takes
255 to 254. The stops fill the ramp in order, each span one entry at
least, as Flash's loop writes one before it tests: one of no width or
going back takes its first stop's colour, and one ending behind where
the ramp has got to is carried on past its end, each channel wrapped
into its byte; the last colour goes on to the end, and no stops are
black. `@swf2es/render`'s `ramps.ts` builds a ramp so from a record of
its stops, on the GPU (`webgl/ramps.ts`) or the CPU (`rampOf`), to the
same bytes. A
pixel takes entry floor(256 · t), t read at its top left corner, not its
centre; pad clamps, repeat wraps and reflect mirrors t, as a texture's
clamp, repeat and mirrored repeat do with a ramp of 256 texels. So a
linear gradient is its ramp as a texture of 256 by 1, sampled nearest,
through the gradient's matrix (a SWF's square is in twips as its shape
is, so only the translation goes to pixels) moved half a pixel for the
corner. A radial one is not affine: its vertices carry the gradient
square's place, half a pixel back as well, and the fill program finds
each fragment's t from it (`radialPlace`, as `display/gradients.ts`'s
`radialPixels` finds it on the CPU) and reads the same ramp there, so
any spread reaches past the gradient's circle. That path is a program of
its own (`radialFillFragment`), which draws only the runs that hold a
radial gradient's fill (`RADIAL_FILL`): in the fill program, untaken, it
made plain fills slower on Intel's GPUs. The blend program, which draws
a lone fill straight in a blend mode, has a radial variant of its own
that has it (`radialBlendFillFragment`), and the stage fill program has
it too. The half pixel is taken
in the shape's space, so each pixel reads at its corner only where the
shape is drawn at its own size: scaled by s, it reads (s − 1) / 2 stage
pixels up and left of it, where adl reads at the corner still. A radial
one's t is rounded to the nearest entry, round(256 · t), where a linear
one's is floored, and a padded one centred on its circle reads entry 8
at least: adl draws a disc of 8 at its centre, out to where t reaches
it, the same in entries however large the gradient (`radialIndex`; the
row carries that least entry, `Rows.radial`). At a focal point off the
centre Flash draws the last stop, and reads down to 0 beside it. It
keeps `focalPointRatio` in 255ths, a half to even, NaN and what is past
an int as -1, takes them for the 256ths a SWF's are in, and draws none
farther out than 250 of them (`focal-point-ratios`).
Repeating and reflecting radials are not followed so closely: adl's
samples lie some 0.2 pixels left and 0.4 up of the fill program's, and
at the centre of one 8 pixels in radius adl reads entry 14 where the
fill program reads 0. `beginGradientFill` refuses a type but `linear` and
`radial` (ArgumentError 2008) and null colours (TypeError 2007), takes
null alphas as opaque and null ratios as even, floor(255 · k / (n − 1));
arrays of different lengths or a ratio outside 0 to 255 draw nothing,
and stops past 16 are left out. The stage's supersampling softens a hard jump
inside a fill, such as a repeating gradient's seam, which Flash leaves
hard. A gradient line (`lineGradientStyle`, a LINESTYLE2 gradient) is
filled with its gradient as a fill is, its own colour and alpha unused
(`line-gradients`, `line-fills`); `lineGradientStyle` strokes on from
the pen as a new line style does, checks null colours before the type,
and leaves the line as it was for arrays that would draw nothing.

## PNG

`encode` writes a PNG as Flash does: IHDR, one IDAT and IEND, RGB where
every pixel written is opaque and RGBA where one is not, each colour
divided out of alpha as floor(c · 256 / a) up to 255, Flash's encoder's own rule, which
adl showed for every alpha and value and which is not `getPixel32`'s.
Only what the file decodes to is Flash's: `fastCompression` filters no
row and deflates at level 1, as Flash does; otherwise each row takes the
filter whose output sums smallest, libpng's heuristic, deflated at level
6 where Flash uses 9. A 1080p frame encodes in about 135 ms fast (Flash
about 120) and 520 ms otherwise (Flash 2.7 s), at 1% more bytes than
level 9. The rect is rounded and clipped as other methods' are, and an
empty one is ArgumentError 2006; a null rect or compressor is TypeError
2007 before that, a compressor not an encoder's options ArgumentError
2004 after it; the file goes into the ByteArray given, from its position, or a new one. The
`bitmap-encode` case traces the file and each refusal under adl; fast
compression's file is Flash's byte for byte, as it is deflated
by zlib itself. `getPixels` and
`copyPixelsToByteArray` write their bytes in one pass. `setPixels` and
`copyPixelsToByteArray` honor the supplied ByteArray's `endian`;
`getPixels` creates a big-endian one with its position after the pixels.
Reads use the ByteArray's DataView without allocating per pixel, keeping
complete pixels and the read position when a later word fails with
EOFError 2030 (`bitmap-pixel-endian`).

## JPEG

`encode` with `JPEGEncoderOptions` writes a JPEG as Flash does, which is
as libjpeg does by default; every choice below was read from the files
adl writes. SOI, a JFIF 1.01 APP0 (density 1:1, no unit), two DQT
segments, the frame, four DHT segments, one interleaved scan, EOI: no
restart intervals and nothing else. Three components at 4:2:0 whatever
the quality. The quantization tables are Annex K's scaled as the IJG
scales them, by 5000 / quality percent under 50 and 200 − 2 · quality
from there, from 1 up and not held to a byte: the luma table under
quality 24 and the chroma table under 20 are written in 16 bits, and the
frame is then SOF1, extended sequential, not baseline's SOF0. Quality 0
is quality 1; one past 100 is RangeError 2006, once the rect has passed,
and the other refusals are PNG's. The Huffman tables are Annex K's,
never made for the image. Alpha is left out: the premultiplied colours a
transparent bitmap keeps are encoded as they are, so what is clear comes
out black. Colours are JFIF's YCbCr in 16-bit fixed point. Chroma is not
averaged down: a chroma block is the 8 by 8 lowest frequencies of the 16
by 16 DCT of its MCU's full chroma, halved, as libjpeg has scaled since
its version 7; averaging in fours instead puts coefficients tens of units
from Flash's where chroma changes from pixel to pixel. The last column
and row are repeated to fill an MCU, and a luma block wholly past them is
the DC of the one before it and nothing else.

The encoder is `jpeg.zig` in `@swf2es/native`, written for this and not
libjpeg's code: the colours are converted eight pixels at a time, and the
DCTs are in floats, eight or sixteen columns at a time, where libjpeg's
are in integers. Both are within a fraction of a unit of the true
transform, so a quantized coefficient differs from Flash's, by one, only
where the true one lies next to a rounding boundary: a flat picture's
file and a picture's at low quality are Flash's byte for byte; of a
picture of gradients and edges, 1 coefficient in 1000 differs at quality
80 and 4 in 100 at 100. A 4800 by 2475 picture encodes in about 80 ms at
quality 80, a tenth of its PNG's time. The `bitmap-encode-jpeg` case
traces each quality's segments and tables, the whole of the files that
are Flash's, and each refusal under adl, and draws the files loaded
back. There the browser's decoder comes between: Flash makes a block's
chroma by a 16 by 16 inverse DCT, the browser by interpolating, which
part by up to 56 on a hard edge between colours; decoded Flash's way in
the unit tests, the files are within 10 of what Flash drew of its own.

## JPEG XR

A Loader takes a JPEG XR file as it takes a PNG, its `contentType`
"image/jpegxr" (Flash Player 32 and adl alike). No browser decodes one, so
the player does, with jxrlib (`decodeJpegXr`), whatever decoder the host
has; a large one on a thread of the host's where it gives one, which
runs the same code (`jpegxr-file.ts`, `jpegxr-thread.ts`), so the pixels
are the same ([loading.md](loading.md#large-jpeg-xr-images)). 24bppBGR, 24bppRGB (read as BGR's order, as in Flash) and 32bppBGR
are opaque bitmaps; 32bppPBGRA's pixels are the store's as they are, and
32bppBGRA's are premultiplied as a PNG's. A file whose directory is whole
but whose image is cut short, or of another pixel format, completes its
load with a bitmap Flash cannot read; one cut before the directory's end
is a file of no known type, error 2124. Pixels are Flash's to the bit in
files BitmapData.encode writes; in lossy ones of another encoder, a few in
a hundred have an alpha one higher than Flash's.

`encode` with `JPEGXREncoderOptions` writes the file Flash writes, byte
for byte; every choice below was read from the files adl writes. The
codestream is jxrlib's encoder's (`jxr.c` in `@swf2es/native`), set as
Flash sets it: spatial order, one tile, hard tile boundaries, no overlap
filter, every band present, and one quantizer for every band and
channel. An opaque bitmap is 24bppBGR; a transparent one 32bppPBGRA, the
premultiplied colours the store keeps, with alpha interleaved as a plane
of its own in the one codestream. `colorSpace` "auto" is 4:4:4 at every
quantization; "4:2:2" and "4:2:0" subsample chroma as jxrlib does. The
quantization maps to the quantizer index as 2 · q up to 15, q + 18 from
16 to 48 and q + 20 from 49, so 0 is lossless. `trimFlexBits` trims an
opaque bitmap's flexbits, and a transparent one's never: Flash leaves
them whole whatever is asked.

What Flash writes beside jxrlib's codestream is written after it: the
headers' quantizers are one index for all channels (jxrlib writes three
alike), or, lossless, one for luma and one for chroma, both 0; the size is
always 16 bits a side, where jxrlib writes 32 past 255 macroblocks; the
codestream is padded to an even length and the file has one byte past it;
and the container is Flash's own, five tags (the pixel format, width,
height, the codestream's offset and length) and the GUID, no resolution
or metadata. A 4800 by 2475
picture encodes in about 150 ms at the default quantization, twice
JPEG's time, and 235 ms lossless.

The refusals come in Flash's order: a null rect TypeError 2007, an empty
one ArgumentError 2006; then a quantization past 100 RangeError 2006; a
null `colorSpace` TypeError 2007 ("colorspace"), one not of the four
ArgumentError 2004; a `trimFlexBits` past 255 RangeError 2006; and an
opaque bitmap's past 15 Error 3699 with the ByteArray untouched, as
Flash's encoder fails there. 64-bit adl crashes encoding a transparent
bitmap, at least under Wine; the 32-bit adl.exe does not. The
`bitmap-encode-jpegxr` case traces the files and the refusals under adl,
and `tests/unit/player/bitmap/jpegxr.test.ts` holds the files to Flash's
and decodes them through jxrlib's decoder.

## Embedded video

A DefineVideoStream's pictures are VideoFrame tags of the SWF's own
timeline, and a placed Video shows the one its place's `ratio` names, in
AS3 and AVM1 alike. Sorenson H.263 (codec 2), VP6 (4) and VP6 with alpha
(5) are decoded; a stream of another codec shows nothing. Video files are
[NetStream's](#netstream); `StageVideo` is not played.

**Reading.** `readLibrary` keeps each stream's frames by number as it reads
the SWF (`VideoCharacter.frames`), wherever their tags are. Flash has those
of a later frame of the root only once the playhead has been there, which a
SWF whose video plays from the start does not notice.

**Decoding** is `@swf2es/native/video`'s
([the module](../../packages/native/README.md#video)), loaded with a SWF's
images before its first frame (`decodeImages`), and only for one that has
frames to decode. `media/embedded-video.ts` picks what to decode:

- A video on the stage has a decoder of its own (`Playback`), as two of one
  stream may be at different frames. One that a loop places anew takes over
  the decoder of the one before it.
- A frame is decoded as its picture is first asked for, by the renderer, a
  mask, a hit test or a script, and once: from the last key frame at or
  before it, or on from the decoder's own. A droppable frame on the way is
  passed over, as nothing builds on it.
- A video that plays unseen, hidden or in a page that is not drawn, is
  decoded a frame for each it goes on once it is 30 behind, unless a key
  frame is nearer, so that showing it is no long pause.
- A decoder whose video has been off the stage for 60 frames is closed, and
  all of the player's are with `destroy()`. Asked again, such a video is
  decoded again.

It runs on the page's own thread, as the picture a script or a hit test
reads in a frame must be there in that frame, and a worker would show each a
frame late. What that costs, in ms a frame with its colours, in node on a
2023 laptop (i9-13900H, 2026-12-27), one after another / at 30 frames a
second, between which the CPU clocks down. The VP6 streams' vectors and
coefficients are random, more work than a film's:

| picture | Sorenson | VP6 | VP6 with alpha |
| --- | --- | --- | --- |
| 320 by 240 | 0.8 / 3.5 | 1.1 / 1.3 | 2.8 / 5.8 |
| 640 by 480 | 2.5 / 8.2 | 4.1 / 10.8 | 6.6 / 15.0 |
| 1280 by 720 | 6.7 / 15.4 | 13.0 / 16.5 | 19.3 / 20.0 |

In Chrome, at 30 frames a second, a whole frame of a SWF that is a 640 by 480
Sorenson video takes 6 ms, and of 1280 by 720 15 ms, with none dropped; the upload is
0.4 ms of the latter.

**Broken streams.** A frame that does not decode leaves the last picture; one
whose header cannot be read shows nothing, and the next goes on. Flash
decodes a key frame whose data is damaged as far as it can, where here the
last picture stays. A frame of more than 4096 pixels either way is refused
before any memory is taken for it. Should the module trap, its instance is
gone with every decoder in it: each video starts again from its last key
frame in a new one, without the frame that trapped, and a stream that traps
three times keeps the picture it had.

**On the stage** a picture is a texture of its own, uploaded when it changed
and drawn into the Video's box, whatever its own size. `BitmapData.draw`,
the CPU's drawer and hit tests take the same premultiplied pixels.

What Flash does, measured in Flash Player 32 and adl, and drawn by the
`embedded-video` cases:

- The ratio wraps at the stream's frame count. A frame that is missing or
  empty shows the last one before it; with no key frame at or before it,
  nothing is decoded and what was shown stays.
- `videoWidth` and `videoHeight` (AVM1's `width` and `height`) are the
  picture's size, not the box's.
- `smoothing` and `deblocking` belong to the stream: set on one Video, all of
  its videos tell the new value. Deblocking, from 0 to 7, filters the pictures
  shown after it is set, and never the first one a video shows nor the first
  after it goes back, which are filtered as the frame itself says. A Video is
  drawn smoothed, while its stream is, only if it was placed when the
  stream was or was once set so itself.
- AS3's `clear()` and `attachCamera(null)` leave a stream's picture; AVM1's
  `clear()` takes it away until the next frame.
- A Video put at a fraction of a pixel stays there, where a Bitmap is moved
  onto whole ones.
- VP6 is coded in whole blocks of 16 pixels: a picture is cut to the stream's
  size, from its top left, and that is its `videoWidth` and `videoHeight`. One
  smaller than its stream is black, or with alpha nothing. The size to display
  that a VP6 key frame has as well, and the levels of deblocking, change
  nothing.
- A Video with alpha is hit, and masks, over the whole of its box.

Unsmoothed and enlarged, Flash samples brightness and colour apart, each of
its own nearest texel, so that a texel's edges are coloured a pixel off;
here a picture is sampled whole. With alpha, and in the last column of a VP6
picture without, Flash limits luma to 16 to 235 and chroma to 16 to 240
before it converts them, which the decoders do not: some dark pixels of a
video with alpha are up to 12 of 255 brighter there.

A camera or a [NetStream](#netstream) attached to a stream's Video covers the
frame that is on with its first picture, and is covered by the next frame
until its own next picture.

## FLV files

`FlvReader` (`packages/format/src/flv.ts`) reads an FLV as it comes from the
network, in pieces of any size, for [NetStream](#netstream) to play. The
[MP4 reader](#mp4-files) gives the same packets, whose types are therefore in a
file of their own (`packets.ts`).

- **Packets** are frames of video, pieces of sound and script data, in the
  file's order, each with its time in ms and its place in the file. A frame's
  bytes are without what FLV puts before them: what
  `@swf2es/native/video` takes, and `@swf2es/native/audio`, and WebCodecs for
  H.264 and AAC. What H.264 and AAC decoders have to know first comes as a
  packet of its own, in the form that MP4 has too.
- **Codecs** go by name, those that nothing here decodes too: Screen Video,
  Speex, G.711. A sound's rate and channels are its decoder's, where FLV's
  flags say others for some codecs, and are left out for AAC, whose setup
  alone knows them.
- **Script data** stays AMF0: AS3 and AVM1 make objects of their own of it.
- **Broken files.** The reader never throws. It tells that the bytes are no
  FLV (`refused`), that they end inside a tag (`cut`), that the size before
  a tag is not the last tag's or that a tag is of another stream than 0 (a
  `fault` before it, and the tag all the same), and gives a tag it cannot
  read as `unknown`: an encrypted one, one of a type or kind FLV does not have, one
  too short. Times stand as the file has them. The player is to do with each
  what Flash does.
- **Memory.** A tag whole in one piece is a view of that piece, any other is
  put together once, in room that grows with the bytes that came: 64 KB at
  first, whatever length the tag says.
- **Seeking.** The reader keeps nothing it gave, and no index: each video
  packet says whether it is a key frame, when it is due and where it starts,
  of which the player can make one. A reader may start at any tag, without
  the file's header, as `appendBytes` goes on after a seek.

## MP4 files

`Mp4Reader` (`packages/format/src/mp4.ts`) does the same for MP4 files, and for
F4V, M4V, M4A and MOV ones, which differ in little: ISO/IEC 14496-12, -14 and
-15, and what Flash Player 32 plays of them, measured with its projector.

- **The index** (`moov`) says where each frame is and when it is due. It is at
  the start of the file or at its end, and nothing plays before it is there.
  Nothing is made of its tables but the places a walk through them is at
  (`mp4-samples.ts`), so that the index of a three-hour film, 6 MB with 830,000
  frames in it, is read in some 5 ms, and a seek takes 2.
- **Packets** are made one at a time as they are asked for, each once its bytes
  are there, in the order they play in, whatever order the file has them in. A
  picture's `delay` is its composition offset. The bytes are kept as they came,
  and a packet's are a view of them but where they came in two pieces.
- **Tracks.** The first of H.264 and the first of AAC or MP3 are played, and all
  tracks of text (3GPP's `tx3g`), up to 16. What a track is, its first sample
  entry says; the handler, flags, groups and edit lists are not looked at, as
  Flash does not, and only the first track of script data (`amf0`) is called. A
  file of text alone plays too.
- **What the client is told** has no bytes in the file as an FLV's script data
  has: `onMetaData`'s argument is made of the index (`mp4-info.ts`), with
  `seekpoints`, `trackinfo` and the `tags` of iTunes' list and 3GPP's titles,
  text goes to `onTextData` and the XMP before the frames to `onXMPData`. Such a
  packet (`info`) has its value as names and values, of which each virtual
  machine makes its own objects.
- **Broken files.** Nothing the index says is trusted, and the reader never
  throws. Sizes, counts and rows end with the box that has them, a sample that
  is not in the file ends it there, as in Flash, and tables that name the same
  bytes over and over end once four times the file was given. Without a whole
  index a file is `broken`, without a track that plays `unplayable`.
- **Not read:** fragments (`moof`), which Flash Player does not play from a file
  either, encrypted tracks, and sizes in less than 32 bits (`stz2`).

## NetStream

A `NetStream` on a `NetConnection` connected to `null` plays an FLV or MP4 file
into a `Video`. The core (`packages/player/src/media/stream/`) knows neither
virtual machine: it tells events by name and script data as AMF0, and
`playerglobal/flash/net/NetStream.ts` makes AS3's objects of them,
`avm1/streams.ts` ActionScript 1's and 2's. It does as Flash Player 32 does,
measured with its projector. What follows is AS3's where it names events;
[avm1.md](../avm1.md#streams) has what differs there.

**The file's kind** is told by its first bytes, whatever its name or type says,
and only its feed knows of it (`feed.ts`): `flv-feed.ts` keeps an FLV's packets
as they come, `mp4-feed.ts` has an MP4's made one by one as its index says, and
`appended-feed.ts` keeps those of the bytes a script gives. The rest asks each
for the packet at a place, and for the place of a seek.

**Two machines** go side by side over the feed's packets:

- *The reader* takes them ahead of the time played: `bufferTime` at once to
  start, then 150 ms of the file for each 20 ms that go by, until 2.35 s are
  ahead, or more with a longer `bufferTime`. It tells `Buffer.Flush` at the
  file's end.
- *Playback* has the time. It calls what script data is due, shows the picture
  due, and tells `Buffer.Full`, `Buffer.Empty` and `Play.Stop`.

The player looks at its streams between its frames, so events come there,
never inside a script but for the four that Flash tells in the call:
`Pause.Notify`, `Unpause.Notify`, `SeekStart.Notify` and `Seek.Failed`. A
picture shows with the SWF's next frame and asks for none itself. A SWF
without a NetStream pays nothing, and a stream that rests is not looked at.

Flash tells an older SWF less, in AS3 as in ActionScript 1 and 2: the first
three of these and `Play.Complete` come from SWF 12 on. Before SWF 11 one more
`Buffer.Flush` comes ahead of `Play.Stop`, and before SWF 10 a server's error is
`Play.StreamNotFound` alone. In AS3 the root SWF's version counts, whatever it
loads, and in older scripts that of the SWF that made the stream.

**The clock** is the sound's, where the file has any: it is played end to end,
whatever its tags' times say, and the time is that of the piece being heard, as
Flash has it, so sound that starts late or has a hole makes the time jump.
While no device plays it (the browser holds sound back until a click, or there
is none) the player's clock moves the sound's place on, and the device joins at
that place; one that is opening is waited for until the browser is known to
hold it, about a second. Without sound, the player's clock is the stream's. With
`realTime: null`, as in tests, it always is, and a run repeats exactly. The
time never goes back but for a seek.

**Sound** goes through the mixer as any that arrives
([services](services.md)): one of the 32 channels, `soundTransform`,
`SoundMixer`'s and `stopAll`. MP3, ADPCM, Nellymoser and PCM are decoded, a part
of a tag at a time and no further ahead than the device needs, as one tag may
hold minutes of sound.

**Pictures** are Sorenson H.263 and VP6, by embedded video's decoders, one
decoded picture at a time. Late playback decodes the pictures it passes over,
as the next builds on them, but no more than some 40 ms of work a look: the
rest comes with the next, the last picture staying meanwhile. A codec that is
not decoded (Screen Video, Speex) is played as Flash plays one it does not know,
time and events without its pictures or sound, and named once on the console. So
is a file that does not play, with why, as other loads are.

**H.264 and AAC** are decoded by the browser's WebCodecs, or by classes with the
same interface that a host gives (`MediaCodecs`, `media/codecs.ts`): the player
has no decoder of its own for them. These decoders answer later, which only the
files below know of.

- *Pictures* (`late-pictures.ts`) are decoded ahead of the reader, from the
  feed's packets, so that what is told of a stream is as with other
  codecs. The first, and a seek's, is waited for before anything plays, however
  long the decoder takes; after that the time goes on, and a late picture is
  passed over. A decoder that ran out of packets goes on as soon as more of the
  file comes, or its end: a look that waits for the first picture asks for
  nothing.
- *A decoder's `VideoFrame`* goes to WebGL as it is. There are few for a decoder,
  which stands still until they are closed: while two wait to be shown it gets no
  more to decode, also in a page that hardly looks. So three wait at most with
  Chrome's software decoder, besides the one shown; a decoder that works on
  several at once gives those too. (At the file's end, and before other setup
  data, come all that the decoder held back: with B-frames in Chrome six were
  open at an end, and eight before other setup data.) The one shown is held only while it is the newest of a stream that
  plays: what a paused, ended or closed stream shows, or a `Video` keeps, is a
  canvas's copy (`frame-picture.ts`). Without `OffscreenCanvas`, as in Node, each
  frame's pixels are copied as it comes.
- *What a script draws* with `BitmapData.draw` is the picture the stream shows at
  its time, never one still being decoded: right after a seek the old one.
- *A stepped player* (`realTime: null`) waits for the pictures due in the next
  frame before it plays that (`Scripting.settled`), so that a run repeats. At a
  start and after a seek it always waits once, also for a decoder that was quicker.
  While more may come, of a download or of bytes whose end no script told, it does
  not wait for the last pictures read: a decoder may keep those back until it is told
  the end, so which of them show by then is up to the decoder.
- *Sound* (`aac.ts`) is decoded half a second further ahead than the device is
  given, and only while there is one.
- *A damaged frame* ends a decoder, and a new one takes only a key frame first. One
  that was cut, or whose units' lengths are wrong, so gets to none. At any other
  the next decoder starts again from the last key frame, in software and one frame
  at a time (`optimizeForLatency`), which tells the frame at fault, and the one
  after that goes on without it. Flash loses the one picture. So does Chrome where
  each frame builds on the one before it; with B-frames, after a damaged key frame,
  and after four frames that ended a decoder, no picture comes, or few, until the
  next key frame. During the search the time and the sound go on and the picture
  stands still, the longer the further the key frame is back: in Chrome some 2 s for
  1080p at 60 frames a second, 6.7 s after it. A packet of AAC that does not decode
  is as much silence.
- *Setup data that is refused*, in software and then without asking for that, costs
  the pictures up to the next that a decoder takes. Before a decoder gets other
  setup data it gives all pictures it has, so that an error is known to be the setup
  data's or a frame's.
- *Where there is no decoder*, or none that works, the stream plays on without the
  pictures or the sound, and the console says so once. Eighteen failures in a row
  with no new picture between them end H.264 for the file, for seeks back too.
  Nothing is kept for the pictures then, and a packet of AAC lasts until the next
  one's time, whatever its setup data says.

WebCodecs is there on pages served over https and on localhost, in every current
browser but Firefox for Android; Safari has its `AudioDecoder` from version 26.
Which codecs it has is the browser's: a Firefox without the system's H.264 has
none.

**Seeks** in an FLV go to the key frame at or after the time asked, in what has
come: past that is `Seek.InvalidTime`, as no part of a file is asked for by
itself. In an MP4 they go to the key frame at or before it, and where that has
not come yet the stream waits for it; only a time past the end is invalid. One
asked for before the index is there is forgotten. The file is kept as it came, so
seeking back loads nothing. Without pictures, a seek goes to the sound at that
time.

**Bytes a script gives** (`appendBytes`, after `play(null)`) are an FLV's, as in
Flash: bytes of anything else, an MP4's too, leave the stream dead for good,
which the console says once. They are copied as they are given, and all that is
whole in them is read in the call, so `bufferLength` tells of it at once.

- *Parts*: after `resetBegin` an FLV with its header comes, after `resetSeek`
  and `play(null)` tags alone. The first tag after any of them is put at the time
  of the last before it, or at 0 where nothing is left, and the others by their
  distance from it. What was read before plays on, but for `play(null)`.
- *A part without sound* plays out once there was any, after a seek too, and so does a
  part up to its own first sound: that much silence is put in (`StreamSound.cover`), as
  the sound is the stream's clock. Within a part a hole in the sound is jumped over, as
  in a file, and so are pictures that come before any sound since `play(null)`, or
  since bytes went on after the end.
- *A seek* is the script's own: `seek` empties the buffer, tells `Seek.Notify`
  with a `seekPoint`, and lets no bytes in until a reset. Then the script gives
  those of its place, and the first key frame among them shows at once.
- *Where it may seek to*: `client.onSeekPoint(time, place)` is called in
  `appendBytes`, once all its bytes are in, for each key frame: the tag's own time
  and where it starts, counted from the last reset. Of an FLV whose header says it
  has no pictures it is called for each tag.
- *The end* is told by `endSequence`: `Buffer.Flush`, and `Buffer.Empty` once all
  was played, which is when the sound or the pictures are over, the first of them, or
  a second after the pictures where the last part is sound alone. Without it a stream
  that runs dry tells `Buffer.Empty` too and waits. There is no `Play.Start`,
  `Play.Stop` or `Play.Complete`. Its pauses are told to a SWF of any version.
- *More bytes may come after the end*, and play on at once, with no key frame first:
  the decoder of Flash's own codecs is kept for that, as they build on the last
  picture. In H.264 that one stands until the next key frame, in Flash as well.
- *Nothing is kept*: what was played is let go of, as a page may give bytes for
  hours. Only H.264 is kept from the last key frame on, for a decoder that fails,
  and no more than 4,096 packets of it.

`play2` plays its options' `streamName` as `play` does: Flash goes by none of
their transitions for a file. `step`, `inBufferSeek`, `bufferTimeMax` and
`backBufferTime` change nothing in Flash but for streams of a media server, nor do
they here.

**A stream ends** with the player, with a SWF that `unloadAndStop` stops, or once
its `NetStream` object is collected: its download, sound and decoder stop, as
with `close()` and `dispose()`. As in Flash, a `Video` it is attached to keeps
it, on the stage or not; its listeners, its `client` and its `NetConnection` do
not. So a stream nothing refers to falls silent when the browser collects
garbage, which it does in its own time, and those of a SWF that was unloaded or
replaced do with that SWF. One that still listens for `ENTER_FRAME` lives on,
and so do its streams, here as in Flash.

What Flash does that is easy to miss:

- A file whole by the first look tells `Play.Start`, `Buffer.Full` and then
  calls `onMetaData`; for one still coming `onMetaData` is before `Buffer.Full`.
- `bufferTime` is 0.1 s at least, and a file shorter than it plays at its end.
- An FLV cut inside a tag's body ends with `Buffer.Empty` and nothing more, and
  before its buffer is full it tells only `Play.Start` and `onMetaData`; one
  cut elsewhere ends as a whole one, and so does an MP4 cut in its frames. One cut
  in its index tells `Play.FileStructureInvalid`, and one without a track that
  plays `Play.NoSupportedTrackFound`, neither of level "error".
- An MP4 with its index at the end starts once all of it is there.
- `onMetaData` is called again with each seek that lands at the start.
- A seek in the handler of `Play.Start` or `Buffer.Full` keeps `onMetaData` from
  being called, as it goes elsewhere before that is due.
- Script data's handlers are `client`'s, the stream itself by default. One that
  is missing or throws gives an `asyncError`. Some names are never called, nor
  missed, whatever their case: `play`, `pause`, `seek`, `close`, `send`,
  `onStatus` and others (`NEVER_CALLED`, `script-tag.ts`), so a file cannot stop
  the stream it plays in. `resume` and `dispose` are called.
- An unheard `netStatus` of level "error" is an uncaught error, as an
  ErrorEvent is. Only a dynamic object's `level` counts, not one a class
  declares.
- The picture shown is the one nearest to the time, so up to half a picture
  early.
- `clear()` leaves the Video empty until the next picture. `close()` and the
  end leave the last picture. Up to SWF 14 so do `attachNetStream(null)`,
  another stream that shows nothing yet and `play()` of another file; from SWF
  15 on they leave the Video empty. The version is the root SWF's, but an AVM1
  movie's own inside an AS3 one (`keepsPicture`, `pictures.ts`).
- `videoWidth` of a Video that no stream is attached to is that of the last
  picture it showed.

What differs from Flash, on purpose or as not worth its cost:

- `seek(0)` in the handler of `Play.Stop`, a usual way to loop, always plays
  the file again. In Flash it at times gets stuck.
- `BitmapData.draw` always draws a stream's picture, as it draws an image from
  any host. Flash throws SecurityError 2122 for one from another host without
  its leave, and 2123 for a Video whose stream is closed or has played nothing.
- H.264's colours are the browser's, whose conversion to RGB is another than
  Flash's: up to 2 of 255 apart for BT.601, up to 13 in blue for BT.709 in
  Chrome's own, and up to 36 where a file says full range and no matrix, which
  Flash takes for BT.709 and Chrome for BT.601. What the graphics card decodes
  may differ again.
- A damaged packet of AAC is silence, where Flash plays on with the next at once.
- H.264 that has no setup data shows nothing, without the `Buffer.Full` and
  `Buffer.Empty` that Flash then tells for ever.
- In a browser, the CPU's drawer (`drawer: "cpu"`) leaves out H.264's pictures in
  what holds a Video, as it does a camera's; a Video drawn itself is there.
- Several streams' events at one look come in the order the streams were
  started, where Flash's come in the reverse of the order they were made.
- Where Flash itself varies from run to run or file to file, such as whether
  `onPlayStatus` comes before `Play.Stop`, there is one order here.
- With slow data and the least `bufferTime`, the pairs of `Buffer.Empty` and
  `Buffer.Full` are not as many as Flash's. Nor is there its extra pair for
  pictures whose first is seconds late or no key frame, or its extra
  `Buffer.Empty` for sound of an unknown codec.
- Tags with times below 0 are played, where Flash ends at once.
- In an MP4, MP3 is heard by either name for it (Flash plays `.mp3`, not MPEG-4's
  `mp4a`), pictures are shown whose composition offsets are of the kind that may
  be below 0 (`ctts` of version 1; Flash leaves the track out), and a track's
  second sample description has its own setup data (Flash shows none of its
  pictures).
- Sound longer than H.264's pictures is heard to its end. Flash cuts it off once
  the pictures end, 1.3 s of it or more.
- An MP4 whose frames are all missing ends once, and does not tell `Buffer.Full`
  and `Buffer.Empty` for ever.
- In a page that is hidden a timer plays the frames (`playback.ts` of
  `@swf2es/web`), and a browser slows that to one a second: a stream's time and
  sound go on, but its events come that seldom.
- Where sound of another codec or rate follows by a reset, all of the sound before
  it is played. Flash often drops what is left of it and jumps ahead.
- What a script appends or has thrown in `onSeekPoint` loses nothing: the bytes
  being given are in by then. Flash loses those after the key frame told.
- `BitmapData.draw` of a Video that shows given bytes works, as in AIR; Flash
  Player always throws SecurityError 2123.
- Publishing, peers and multicast, and what else needs a media server
  (`attachAudio`, `attachCamera`, `send`, `publish` and others), are not supported,
  and say so.

Three of Ruffle's corpus tests are left to fail, as Flash Player 11 and 32 do
otherwise than they expect: `avm1/netstream_play_flv`, and
`netstream_seek_flv` for both machines.

## Pixel Bender

A `Shader` holds a `ShaderData`, which reads a Pixel Bender kernel from
its bytecode (`readPbj`, `packages/format/src/pbj.ts`) and gives a
script what adl gives it: the kernel's metadata of the first metadata
opcode (an int or a string, wherever it stands) and its name as dynamic
properties, a `ShaderParameter` for each parameter but the outputs and
`_OutCoord`, numbered in order, with its type's name, its value a copy of
its `defaultValue` (or null) and the second opcode's metadata as Arrays,
and a `ShaderInput` for each image input with its channels and texture
number. Bytes that end inside an opcode are EOFError 2030; adl refuses
much else with ArgumentError 2004, more than Ruffle's parser does: a
version other than 1, a parameter named `name`, float metadata from the
first opcode, a nop with bytes in it, an unbalanced if, and each
operation's register kinds and sizes against a table measured
opcode by opcode (`PBJ_RULES`); it takes high registers, an int sampling
coordinate and a texture never declared, which is error 2167 when the
job starts.

`ShaderJob` runs the kernel on the CPU (`bitmap/pixel-bender.ts`), as
Flash ran Pixel Bender for a job: float registers in float32, ints in
int32, every register zero at each pixel's start but the parameters and
`_OutCoord`, the pixel's centre. Each operation does what adl does,
measured on every opcode in a Vector.<Number> target and matched
exactly: ftoi rounds to the nearest even and gives int's least past its
range, a loaded int keeps 16 bits, comparisons write `i0` whatever their
destination, `equal` and `notEqual` compare scalars alone (of vectors they
are false and true), the logical operations are bitwise, `boolToFloat`
gives the bits of the int 1, `select` takes its first source on exactly
1 where `if` takes any int but 0, dot, distance and length write their
destination's first lane, and min and max return the source for NaN, as
SSE does. A BitmapData samples as its premultiplied bytes times the float
nearest 1/255, its edges clamped; linearly, each axis' weight is rounded
to 256ths, a row and then a column cut to a byte each step; floats
sample with the same weights. Into a BitmapData, which is written whole
whatever the job's size, each float is clamped, times 255 and rounded to
the nearest even, the colours kept to at most the alpha and taken as
premultiplied; three channels are opaque. A ByteArray is rewritten from
0 in its endian, and a Vector.<Number> replaced, to the job's width and
height. A parameter is the `ShaderParameter` of its name where one of its
type is there, else its default; each of its numbers must be a number
(ArgumentError 2004), and an int converts as SSE truncates. A job runs
once (2172 after); asynchronously, it computes at `start` and its
target and `ShaderEvent.COMPLETE` wait for the frame's EXIT_FRAME, as in
adl. adl runs those jobs on one thread and drops a job started beside
another, or the result of one a synchronous job follows; each job here
completes. The `shader-jobs` case draws kernels of each kind against
Flash, and Ruffle's corpus's Pixel Bender tests check the rest.

Where Flash draws with a kernel, the renderer runs it on the GPU: the
player writes it as GLSL ES 3.00 (`scene/pixel-bender-glsl.ts`), a
function `pbKernel(outCoord)` of the interpreter's operations a lane at a
time and in its order, so that a destination its source overlaps reads
the lanes written before, with its quirks (comparisons into `i0`, equal
of scalars alone, ftoi half to even, written out as not every driver
rounds so, select on exactly 1, bitwise logic, JavaScript's pow, atan2 of
-0), its parameters' registers as uniforms. `@swf2es/render`'s
`kernel-shaders.ts` puts it in a program for its use and samples its
images as the interpreter does: bytes times the float nearest 1/255,
linearly in 256ths each step cut to a byte. The pixel's coordinate is
taken from the fragment's centre, as an interpolated one lands a hair off
the half that ftoi rounds. `tests/player/pixel-bender.ts` runs families
of operations and random programs both ways on a random image, the
interpreter the reference: bytes within 2 but where a value lands across
a floor or a comparison, at most one pixel in 200 (none of 48 kernels
passes 5 pixels in 1920, in software GL or on an AMD GPU).

A `ShaderFilter` takes its Shader, which must hold a kernel (2171 as it
is set, TypeError 2007 for null), and four extensions, ints, a negative
one RangeError 2006; Flash Player's playerglobal reaches them through a
private rectangle, `_extendBy`, which the natives give too. A display
object's `filters` refuse a kernel of no inputs (2167), of an output not
four channels (2162), and of an input past the first unset (2164) or a
disposed BitmapData (2015), and take its parameters and images as they
are then, which it draws with until they are set again, as adl does. The
kernel runs over Flash's bitmap of the object, of whole stage pixels
whatever the stage's scale: those its edges touch, and one more right and
down where an edge lies on one, antialiased; those whose centres it
covers at low quality; the bounds out to twips first (`SceneList.wholes`,
`wholeBitmap`). The bitmap's corner is kept uncut (`SceneList.objects`),
so that an object hanging off the stage keeps its coordinates. Its
coordinate is the pixel's centre from the bitmap's corner in stage
pixels, whatever the object's scale or turn; its first input is the
bitmap, transparent past it and past the layer's frame, and the others
clamp to their edges, floats (a Vector or a ByteArray) as float textures,
sampled as the interpreter samples them; it writes the bitmap grown by
the extensions, transparent outside, clamped and each colour at most its
alpha. A filter before it grows what it reads, one after runs on what it
made. Where a whole number of the layer's texels make a stage pixel and
the bitmap's corner is on a texel, the layer is shrunk to one a pixel on
the bitmap's grid, the mean of the texels within the frame, the kernel
run once a pixel and drawn back, as Flash runs it over its bitmap; else
it runs at each texel. A kernel the GPU will not compile, of more than 8
images, or with an image gone, leaves its input as it was, decided as the
chain is planned. Its parameters' ints stay ints all the way, and the
programs of the backend's kernels share one cache (`webgl/kernels.ts`),
their images on units of their own. A shader's BitmapData, Vector and
ByteArray inputs are copied once for each version (a store's version, or
a hash of the numbers) and shared by the uses that take them, kept while
one holds them.

`BitmapData.applyFilter` runs the interpreter (`shaderFilter`), as adl
does, oddly: the first input is the whole source, transparent past its
edges, the coordinate is the destination's pixel's less the left and top
extensions, whatever the rect and point, and what it writes is the
source's size grown by the extensions, from the point less twice the
rect's corner (rounded) and the left and top extensions, clipped.
`generateFilterRect` gives the bitmap's own rect grown by the
extensions, whatever the rect. An opaque destination stays opaque, where
adl keeps the kernel's alpha in its store. The `shader-filters` case
draws each of these against adl.

A `blendShader` set takes the kernel, its parameters and images as they
are then, and sets `blendMode` to "shader", which keeps it through other
modes and back; null is TypeError 2007, a Shader of no kernel TypeError
2007 for its data, fewer than two inputs 2167 and a third unset 2164.
adl blends a pixel at a time: where the object covers anything, its
first input is that pixel of what is below and its second the object's,
coloured, whatever coordinate the kernel samples, which is (0.5, 0.5)
throughout; the result takes the place of what was below, clamped, though
less than opaque, and where the object covers nothing what is below
stays. A filtered object blends as the bitmap Flash keeps of it, over its
whole rectangle, even where that is transparent. The renderer composites
such a layer with a program of the kernel's (`blendKernel`, in
`webgl/composite.ts`), its mode `KERNEL` plus the chain of the frame's
filters that holds the kernel (`BLEND`); a filtered one is drawn anew each
frame rather than kept, as a kept layer's mode is a byte. It blends a
texel at a time, so edges the page draws finer blend there rather than
by Flash's pixel, and adl's bitmap of a blurred object reaches a little
further than the renderer's layer (the `shader-blends` case).

`beginShaderFill` takes the kernel, its parameters and images as they are
then (TypeError 2007 for null, 2171 for no kernel, 2164 for an input
unset); the fill's coordinate is the pixel's centre in the shape's own
space through the matrix's inverse, whatever the object's or its
parents' scale and turn, as a bitmap fill's texels are; a bitmap input
clamps to its edges; colours past the alpha composite as they are, and a
colour transform colours the fill on its straight colour. Each shader
fill is a part of its own (`scene/shapes.ts`), its texels the kernel's
coordinates with a depth of 1, drawn by a program of the kernel's after
the mesh's vertex shader (`fillKernel`, `SHADED` draws naming a
`FILL_SHADER` chain of the frame's filters), the kernel run once a pixel
of Flash's at its centre, as adl draws one. Turned by its matrix, adl's
coordinates lie a fifth of a pixel off that centre, which the renderer
does not copy; at low quality adl also places the shape on whole pixels.
`lineShaderStyle` is checked as adl checks it and the line keeps its
colour, as a gradient or bitmap line does; `readGraphicsData` of a shader
fill, which crashes adl, gives an empty bitmap fill (the `shader-fills`
case).
