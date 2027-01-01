# Loading SWFs and images

A `Loader` is a container whose one child is the root of the SWF it
loaded, and a `LoaderInfo` is made for each `Loader` and one for the main
SWF: a root display object carries its SWF's, and `loaderInfo` and `root`
on a display object are the nearest root's up from it, null off the
display list, as Flash has it (Ruffle's `loaderinfo_root` trace; a
loaded SWF's root is its own root from its constructor on). Its values
are the loaded SWF's: `bytesLoaded` and `bytesTotal`, `content`, `url`
and `loaderURL`, `contentType`, the header's version, frame rate, width
and height, `loader`, `applicationDomain`, `bytes`. The Stage, and what a
script puts on it beside the root, has a `LoaderInfo` of its own, with the
main SWF's URL, bytes and parameters but never loaded itself: what comes
of the header is Error #2099 (the `stage-loader-info` case). The main SWF's
dispatches `init`, final `progress`, and then `complete` at the end of its
first frame, after its scripts and `exitFrame`. A preloader that subscribes
in frame 1 can advance from that final progress before `complete`, as AIR
does when a SWF is streamed over HTTP. `MainLoadProgress` checks that order
in the player. Content loaded by `loadBytes` keeps its
different sequence: progress precedes its construction, so a listener it
installs in frame 1 sees only `init` and `complete`.

PNG, JPEG and GIF files use the same Loader queue, sniffed from their bytes
and decoded through the host's image decoder (the browser's, or Wuffs' where
there is none, as `bitmaps.md` says), as they arrive whatever
`imageDecoding` says of the images in a SWF's tags. JPEG XR files the player
decodes itself, large ones on the page's Web Workers
([below](#large-jpeg-xr-images)). The content is a
`Bitmap` with its own `loaderInfo` and `root`; image dimensions and MIME type become available
after progress and before `INIT`. SWF-only metadata throws Error #2098 for an
image, and dimensions throw #2099 before any content is ready. Alpha capability
comes from the file's format and transparency metadata, including unused
transparent colors. Partial-alpha PNG channels use Flash's eight-bit shift
when premultiplied. The `loader-images`, `loader-image-alpha` and
`loader-image-formats` cases compare these behaviors with AIR; unit tests cover
URL loading, decoder failures, cancellation and replacement during decoding.

`parameters` is a new object at each ask, so a script's changes to one
stay in it. The main SWF's, which the stage's and every root's under it
report too, are the query of the URL the host gave `Scripting` as `url`
and then the flashvars it gave as `parameters`, which override a name
the query has, as Ruffle's do (Flash's order was not checked: its
harness can give neither). A SWF loaded by URL has its URL's query from
its second `PROGRESS` on, decoded, `+` as a space, a name without `=`
empty, an empty name left out and the last of a name kept; one from
bytes has none here, which adl could not tell from the loader's own
query (Ruffle passes that on). A `LoaderContext`'s `parameters` take the place of the
query from the call on, and a value in them that is not a String, null
included, is refused at the call with `IllegalOperationError` #2196. An
unload leaves none (the `loader-parameters` case and the node tests).
An AVM1 movie's `_root` has its URL's query as variables, but not a
`LoaderContext`'s `parameters`.

The order is Flash's, traced by adl (the `loads` case; the Flash Player
traces in Ruffle's corpus agree where they overlap). `loadBytes` tells
the whole of the progress in the call, `PROGRESS` with nothing loaded and
again with all of it, `bytes` set and `url` still null, and has no
`OPEN`; a `load` of a URL has `OPEN` once the bytes come. The content
comes in a later frame, for `loadBytes` the next, after `ENTER_FRAME`
and before `FRAME_CONSTRUCTED`:
its SWF's code runs, its document class is constructed with `parent` and
`stage` null and its timeline's first frame in place, it gets `ADDED`
while it still has no parent, then `url` and `content` are set and it is
made the `Loader`'s child, `ADDED` again and `ADDED_TO_STAGE` if the
loader is on the stage. Its first frame's script runs in the frame's
script phase, after its parents', and `INIT` and `COMPLETE` follow
`EXIT_FRAME`, before `RENDER`. The content's timeline advances from the
next frame on, with the stage's frame rate, which reads 0 where the main
SWF's header has none, until a script sets one. `unload` takes the content
out at once and keeps the `Loader`; a frame script the content had queued
still runs. The URL of content loaded from bytes is the loading SWF's
with `/[[DYNAMIC]]/n` appended, and `ApplicationDomain.currentDomain` is
a new object at each ask, as in Flash, so two are never `==`.

The loaded SWF's code goes through `Codegen` and the runtime as the main
SWF's does (`scripting/loads.ts`). Linking is asynchronous (its ABCs are hashed by `crypto.subtle`), so a load
is compiled and linked between frames, and takes its place in the first
frame after its code is linked, those ready for one frame in the order
asked. No load waits for another's server: Flash's Loaders complete as
their servers answer, and one that is slow or never answers holds no other
(Flash Player 32's projector over HTTP, a server that stalls, answers late
or trickles). So a load joins the chain in which AS3 SWFs link, one after
another, only once its bytes have come, and those of the SWFs it imports,
whose server Flash waits for alone too; images and AVM1 SWFs, which link
nothing, are decoded beside it. A host
that steps frames by hand awaits `Scripting.settled()` between them, as
the tests do, to see Flash's frame. Flash has a `loadBytes`' content in
the frame after the call whatever its size (the `loader-bytes-frames`
case): it parses the SWF before that frame's `ENTER_FRAME`, which comes
late by the parse's time, a few to a few tens of milliseconds in adl for
0.5 MB of ABC (8 MB of sounds cost nothing). Its timers count that time:
those due by the frame's slot fire between frames before it, those due
during the parse fire once each in the frame after `ENTER_FRAME`, a
repeating one's lost ticks dropped, and the rest at their times after.
Content counts on the content coming first, as a timer of a second set at
the call that reads the `Loader`'s child. Compiling such an ABC takes a
few hundred milliseconds here, seconds on a slow machine, so
`Player.advance` holds the next frame while a load from bytes still
compiles: the frames stop at the frame's slot and do not catch up
the time held; the timers count it, but none due after the slot fires
until the held frame has played, its content made and `INIT` and
`COMPLETE` told, the call in which the load came included. Each wait
lasts ten seconds at most, so that a load that never ends does not stop
the player. Several loads from bytes asked in one frame all come in the
next, here in the order asked; adl completes them in an order of its
own, neither that order nor its reverse.

A load that comes to nothing is told to the host's log as well as to the
SWF (`load-warning.ts`, through Scripting's and Avm1Options' `warn`): one
that got no answer or a status that is an error, one whose bytes are no SWF
or image or do not link, one `Security.disableAVM1Loading` refuses, and a
SWF whose end never came. A SWF often
listens for no error, and a browser's console has no line for an answer
that came whole and is a page of HTML, nor Firefox's for one that failed.

### Large JPEG XR images

A JPEG XR takes some 25 ms a million pixels here, 95 ms for one of 2048 by
2048, and a game's texture packs hold dozens. Flash Player 32's projector
and adl alike do one of two things with an image from bytes, PNG or JPEG XR,
as the `LoaderContext`'s `imageDecodingPolicy` says:

- `ON_DEMAND`, the default: the content comes in the next frame whatever the
  image's size, the file's header alone read, and is decoded on the movie's
  thread as it is first needed: as a script reads its pixels, or as the
  frame that shows it is drawn. At 30 frames a second, a 2048 by 2048 JPEG XR
  read in `COMPLETE`, or only shown, made the next frame 90 to 130 ms late,
  and the frames missed were dropped;
- `ON_LOAD`: the image is decoded on another thread as the movie plays on at
  its full rate, and `INIT` and `COMPLETE` come once it is, between frames:
  one of 1024 by 1024 before the second frame, one of 2048 by 2048 after four.
  Of several, a small one comes first, whatever the order asked.

A host that gives the player threads for it (`Scripting`'s `decodeJpegXr`,
`webJpegXrDecode` in a page) has large images from bytes come as under
`ON_LOAD`, whatever the policy: `Loads.requestImage` keeps them out of the
queue, no frame waits for them, nor they or the loads after them for one
another, and each comes in the frame after its pixels do, at the place in it
other loads come. The default's order, content in the next frame and pixels
at their first use, would put the decoding back on the movie's thread, as
content reads or uploads them in `COMPLETE`. Content that takes such an
image from its `Loader` in the next frame without awaiting `COMPLETE`, which
works in Flash by default, does not find it here.

Small images cost no frame its time, so they come in the next frame, which
waits for them, as SWFs and PNG, JPEG and GIF files from bytes do: up to
2¹⁸ pixels, 512 by 512, of all asked for since the last frame, some 6 ms
(`OWN_PIXELS`); those past it go to the threads. An image from a URL keeps
its place in the queue, decoded on a thread where it is large. Where the
host's threads fail, the player decodes the image, and from then on every
other, as without them.

`SymbolClass` bindings are the
library's, since character ids collide across SWFs. The player package
has no I/O: `load` of a URL asks the host for the bytes through a
function the `Scripting` is given, with a resolved URL, method, headers,
copied body and `AbortSignal`. A fetch that fails, or bytes that are no SWF,
end in `IO_ERROR` on the `LoaderInfo` in the frame. `close` drops a
pending load and aborts its fetch; `unload`, and a new load on the same
`Loader`, do that and take the content out at the call, the `LoaderInfo`
knowing nothing again (Ruffle's `loader_reuse` trace), so a `Loader`
never holds two; the content let go of has `UNLOAD` dispatched on the
`LoaderInfo`, its `content` and byte counts already cleared and the child
still attached, before `REMOVED` (the `loads-init` case). A load closed
or replaced from one of its own events, `OPEN`, `PROGRESS`, the content's
constructor or `INIT` among them, ends there: an unload from `INIT` has
no `COMPLETE`, as Flash has none. An `unload` asked for from `REMOVED`
finds the content already let go of, and a load asked for there is the
one that counts. What a `LoaderInfo` knows of its SWF's header
(`swfVersion`, `frameRate`, `width`...; `width` and `height` are the
frame's far corner, xMax by yMax, as Flash gives them for a frame that
does not start at (0, 0), where the stage is xMax - xMin wide) is refused
before the SWF is loaded, Error #2099, as Flash refuses it. `applicationDomain`
is null before loading and after unloading; a byte load publishes its domain
after the synchronous progress events, before its content is placed.
The SWF a `Loader` belongs to, which its content's
`loaderURL` reports and its relative URLs resolve against, is in Flash
the one whose code made it, even before the first load; the runtime does not
track callers, so it is the SWF the `Loader` is on the display list of when
it loads, else the main one (Ruffle's `loader_loaderurl` adds the loader first, as SWFs
usually do).

An AVM1 SWF (no FileAttributes, or one without the ActionScript 3 flag)
loads as Flash loads one into AS3: the content is an `AVM1Movie`, a
`DisplayObject` whose other face is the AVM1 root's clip, so AS3 sees
none of its children; `actionScriptVersion` is 2, and the header's
version, frame rate and size are the SWF's, `parameters` the context's
or the URL's as for an AS3 SWF. `new AVM1Movie()` is refused, #2012.
Flash makes a `loadBytes`' `AVM1Movie` in the call, which names it then,
and has it in the `Loader` at the end of that frame, after `EXIT_FRAME`,
with its `INIT` and `COMPLETE`, the last asked first; the movie keeps its
first frame through the next frame's advance (the `avm1-movie` case, as
adl traces and draws it). One with images comes at the end of the frame
after they are decoded, or ends in #2124 if the decoder refuses them.
One from a URL comes as an AS3 SWF's content does, `OPEN`, the progress
and the child in the frame's construct phase, `INIT` and `COMPLETE` at
its end, and plays on from the next frame: that follows Ruffle, which
loads both kinds alike, not adl, whose harness loads only from bytes.
The `AVM1Movie` is no `InteractiveObject`: hits on its noninteractive
artwork go to its `Loader` (the corpus's `mouse_pick_loader_avm1`). Its
AVM1 buttons and selectable fields take mouse input themselves, without
AS3 mouse events on the Loader. `input/avm1.ts` joins their picks into
the AS3 display-list search, respecting transforms, masks, scrolls,
overlays and `mouseChildren`. Global AVM1 mouse listeners run before the
pick, even in a hidden or detached loaded movie; button events go only
to the winning movie, with hover and capture reconciled as the display
list changes. Each loaded movie reuses `Avm1Pointer`, and unloading drops
its input state. Ordinary AS3 content creates no such input manager.
These rules follow an authored native Flash Player 32 probe.
The movie's timeline plays at the stage's
frame rate as an AVM1 main SWF's does, and, as an AVM1 timeline, has as
many frames as its ShowFrame tags end, whatever its header says, and stays
on its last without an End tag. The loaded movie now runs its AVM1
actions in its own realm, using the parent player's codegen and host
services. A movie from bytes runs its first-frame script after the
following frame's AS3 ENTER_FRAME; a URL-loaded movie runs it in the load
frame. Subsequent frames tick that VM once, and the AS3 timeline walker
skips its subtree. Timeline sounds
and script-driven playback run with the child, under the parent's mixer:
its global `Sound` reads and sets `SoundMixer.soundTransform`, either
side's stop stops both, and they share the 32 channels. It has the
parent's stage, `Stage`'s scale mode, align and menu, `onResize` after
`RESIZE` in noScale, and `_quality`; one from bytes has the loading SWF's
URL as its `_url`, for its SharedObjects and relative loads. Unloading
lets the child VM go at the frame's end, as Flash Player 32 does, its
LocalConnections' names and its sounds' channels taken until then: one
unloaded in `ENTER_FRAME`, before its AVM1 has played, still plays that
frame unless an interval or a timeout of its is to come, its unload
handlers never running; one unloaded after its frame runs its clips'
`onUnload`, children first, as the frame ends, or, between frames, as the
next starts. `unloadAndStop` stops its sounds and timers at once. A movie
with no unload handler anywhere in it is kept, stopped, while its
LocalConnections listen or send (below); one with a handler goes whole,
its names free from the next frame, though only once what it sent, its
onUnload's sends among them, is delivered, their onStatus no longer told
it (measured in adl and the projector). An onUnload's send arrives the
next frame, as adl delivers it and as the host's queue delivers any send
made at a frame's end; the projector delivers it in the same frame. A kept movie's LocalConnection
handlers still run: a sound one starts plays and holds its channel until
the movie goes, its onSoundComplete never told, as no frame of it plays;
Flash keeps such a movie running, sounds and all.
Flash also keeps such a movie's intervals, sounds and Key and Mouse
listeners running after `unload()`, its sounds and its Key and Mouse
listeners after `unloadAndStop` too; these stop here. The parent's audio
device stays open. Keys and focus
reach these loaded movies as Flash Player 32 sends them (input.md,
"Keyboard and focus"). Wheel routing into them remains incomplete.
`AVM1Movie`'s `call` and `addCallback` throw #2014 as Flash Player 32's
do with any movie it loads (the `avm1-movie` player case), after its
argument counts, whose #1063 names `flash.display::AVM1Movie/call()` as
Flash's debugger player does. The movie's root is at the depth Flash puts
it under its Loader, -0xf000 (`getDepth()` -77824), and a root of SWF 10
or later refuses to move it to another container (#2180).

While `Security.disableAVM1Loading` is true (it is false until a script
sets it, and may be set back), a `Loader` takes no AVM1 SWF; AS3 SWFs,
images, the AVM1 movies that play and what those load themselves go on.
Flash tells such a SWF by its first tag, which here too refuses one whose
FileAttributes come later, though without the setting it plays as AS3.
`loadBytes` throws SecurityError #2111 from the call, after the `PROGRESS`
of none, whose listeners may still change the setting. A `load` of a URL
hears `OPEN` and that `PROGRESS`, then, in place of the one of the bytes
that told it an AVM1 SWF, `HTTP_STATUS` and `SECURITY_ERROR`, #2111: the
setting counts as it is then, the rest is not fetched, and the error comes
even where a listener of the status loads anew. The `LoaderInfo` has the
bytes, decompressed, and how many came, and no URL, type, domain or header
(Flash Player 32's and 11's debug projectors and adl; the
`disable-avm1-loading` case). Each player has its own setting, a Worker's
too. Flash lets only a SWF of the main one's domain, or one it allowed,
set it (#2110); here any may, as `allowDomain` allows every domain. Flash
gives a part that came the whole file's length of bytes, zeros where none
came; here the bytes are empty until all have come, as they are in any
load.

`LocalConnection` uses one native broker (`player/src/localconnection.ts`)
shared by a player's AS3 and loaded AVM1 movies. A standalone AVM1 player
has its own broker; an embedding may explicitly share a `LocalConnections`
instance across players. Connections live in a map keyed by ASCII-folded
names, prefixed with the SWF's domain unless the name starts with `_`.
Messages snapshot arguments as bounded bytes (40 KiB) and wait on one
queue where the frame's host events are, which delivers up to 16 a frame,
first in first out, so that a message a handler sends arrives in the same
frame unless a chain keeps sending, as Flash's real-time delivery has it
(`HostEvents.deferLocal`). AVM1 sends AMF0; AS3 sends AMF3 to preserve
ByteArray, XML, Vector and class aliases, converting the snapshot to AMF0
only when an AVM1 receiver needs it. AMF3 scratch buffers are reused
except for externalizable streams that may escape the call. A broker with
no messages does no frame work. Receiver methods, domain permissions and
sender status events enter the appropriate VM, never sharing live script
objects. A method a receiver lacks, or a property that is no function, is
passed over in silence, as in Flash. Closing or destroying a receiver
frees its name; an AVM1 movie an AS3 Loader unloads with no unload
handler in it keeps its names, and stays while it listens or has a send
to deliver, as Flash keeps it (avm1.md, "AVM1 and AVM2"); one with a
handler frees them as the frame ends. This is in-process messaging, not Flash's
machine-wide transport: browser tabs and desktop processes do not share
connections.

Downloads report their progress as their bytes come. A host's fetch may
take a third argument, a `FetchProgress`, and tell it the response's head
(`open`, with the length its headers give, 0 where they give none or the
body was decoded from another length) and then each piece of the body
(`data`); `responseBytes` reads a fetch `Response` that way, and the web
element's, the test pages' and the desktop app's fetches do (the desktop
app's main process sends the pieces over IPC). One that takes a body by
its pieces alone, as a `NetStream` does its file, says so (`piecesOnly`),
and the result's bytes are then empty, so that a long file is held once. The loads cut each piece
into reads of at most 8 KB (`piecesOf`, `pieces.ts`), each told in the
frame after it comes, in the order it came, so that a response that stays
open, as a server pushing messages keeps one, is heard as each comes: a
`Loader`'s `LoaderInfo` hears `OPEN` and `PROGRESS` of none at the head and
`PROGRESS` at each read, its query parameters from the first on, and its
bytes and SWF header with the last where the response has all come by the
frame that read is told, as it most often has, else from the frame after;
a `URLStream` (and the `URLLoader` over
it) `OPEN` at the head and `PROGRESS` at each read with the read already
readable, so `bytesAvailable` is what came; a `Sound` as a `Loader`.
`bytesTotal` is the length the headers told until more comes than that,
then 0. Once all has come, where the last read's total was not all that
came (no length, or more than it told), one more `PROGRESS` tells all of
all. Flash told a `PROGRESS` at
each network read of up to 8 KB, whatever the frame rate, a 64 KB piece as
8 in the same millisecond (adl, and Flash Player 32's projector over HTTP,
against a server sending a piece every 2 to 300 ms), and its total was
the headers' length to the end: 0 without one, and in adl, whose network
decodes a body a server compressed unasked, the compressed length below
the bytes decoded (262144 of 4703 at `COMPLETE`); the projector's did not
decode it. Here a load ends with `bytesLoaded` and `bytesTotal` equal,
without a length too, where Flash keeps 0: a deliberate difference, so
that a preloader waiting for them to meet finishes, as it did before
progress was told as it came. AVM1's
`MovieClipLoader` empties its target and tells `onLoadStart` at the head,
then `onLoadProgress` at each read, the target's `getBytesLoaded` and
`getBytesTotal` those bytes and the SWF's length as its header gives it
(adl), for the first load into a clip and by a loader; those after it
arrive told all at once, in their order. Flash told a compressed SWF's
bytes as they decompress (adl and the projector); here they are the same
share of its header's length as came of the response's. All of all is told
only as the movie takes its clip, as in Flash, where a clip with all its
bytes has all its frames ([avm1.md](../avm1.md), "Loading movies"). A
`LoadVars`' or `XML`'s `getBytesLoaded` grows the same way. A host
that tells none of this has the body told as come at once, `OPEN` and the
two `PROGRESS` together. What arrives is still compiled and played only
once all of it has: a `Loader`'s content, which Flash would start from its
first frame while the rest streamed in, comes after the last `PROGRESS`,
and a `Sound`'s `length` stays 0 until `COMPLETE`.

`URLStream` uses the same host fetch, which gives bytes (or a failure), HTTP
status and headers. A `URLRequest`'s GET string or URLVariables data is appended to the query;
GET ByteArray data is currently left out and has not been checked against Flash;
other methods send its string, URLVariables or ByteArray data as the body.
A POST with nothing to send, its data null or empty, goes as a GET, as Flash
Player 32 sends it, without the request's headers where the data is null; an
AIR application's stays a POST, as in adl. A page navigateToURL opens keeps its
method, which has not been checked against Flash.
Only POST forwards custom headers in the browser player, as Flash Player does;
the host's fetch decides which requests its environment permits. Each
request says what it is for (`purpose`), as Flash's security model told
them apart: a Loader's or Sound's `content`, which Flash let a SWF load
from any domain, a URLStream's `data`, which it let a SWF read from
another domain only as that domain's policy file allowed, and
sendToURL's `send`; a browser's fetch ignores it, and a host that judges
requests as Flash did (the desktop app) reads it. Such a host also gets
the policy files `Security.loadPolicyFile` names, resolved against the
SWF (`loadPolicyFile`), and names the sandbox `Security.sandboxType`
reports (`sandboxType`, "remote" by default). The getter answers for the
SWF whose code calls it: one loaded from the network is "remote", the
main SWF and any other in the host's sandbox (`loadedSandbox` in
`urls.ts`). It reports and gates nothing; a check that must
hold asks `Code.securityUrls`, which fails closed. The result
arrives on the player thread in a later frame.
A successful stream reports `OPEN`, `PROGRESS`, `HTTP_STATUS`, `COMPLETE`;
a failed one reports `HTTP_STATUS` before `IO_ERROR`. A URL load through
`Loader` reports status on its `LoaderInfo` between `INIT` and `COMPLETE`,
or before `IO_ERROR` on failure. A local file reports status 0 and no
response headers. `HTTP_STATUS` tells of the response its status and
whether a redirect led to it (`redirected`), never its URL or headers,
in AIR either. An AIR application (`air`) gets those from
`HTTP_RESPONSE_STATUS`, which a `URLStream`, the `URLLoader` over it and
an upload dispatch as adl does: for an http or https response alone, as
its headers come, after `OPEN` and before `PROGRESS` (an upload's after
its `PROGRESS`), with the status, `redirected`, `responseURL`, where
redirects took it, and `responseHeaders`, the host's headers as
`URLRequestHeader`s in the host's order and case. adl has the server's
own: a browser's fetch gives the names in lower case, sorted and merged,
and no `Set-Cookie`; the desktop app's are as sent, without the cookies.
A `Loader`'s `LoaderInfo`, a file and a failed connection have no
`HTTP_RESPONSE_STATUS`, and Flash Player content never.

A response whose status tells an HTTP error (400 or more) fails in Flash
Player: `HTTP_STATUS`, then `IO_ERROR` #2032, and no data. An AIR
application gets its body all the same, as adl (AIR 51.3) does for 400,
403, 404, 500 and 503, by GET and POST: `OPEN`, `HTTP_RESPONSE_STATUS`,
`PROGRESS` (none for an empty body, of any status) and `HTTP_STATUS` as
for any response, the bytes in the stream, which stays connected, and in
the loader's `data`. It then goes on to `COMPLETE` if the stream had a
listener for `HTTP_RESPONSE_STATUS` when `load` was called, as an
application that reads the status itself has, and to `IO_ERROR` #2032
otherwise, the body still there to read. A `URLLoader` listens to its
stream for it from the first time a listener for it is added to the
loader, and from then on, so one added and removed again still counts,
and one added after `load` hears the response and changes nothing. So an
application's `URLStream` asks its host for an error's body
(`FetchRequest.errorBody`): the browser's fetch and the desktop app's
network read it then, the desktop app for an application alone, and give
no bytes for an error otherwise, as an embedder's fetch that does not
know of it does. A `Loader` and a `Sound` fail on such a response in AIR
too (#2036 and #2032 in adl; a `Loader`'s is #2035 here, Flash Player's),
and do not ask; nor does an application's `app:` file a page loads from
beside it on its server, where an error means there is no such file.
Stream fetches are independent of Loader's ordered preparation, so a
stalled stream cannot hold up a later Loader; `settled()` waits for both
when a host explicitly asks it to. A new load or `close` aborts the old
request, and `close` without one throws IOError #2029 as Flash does; reads use the
runtime's ByteArray DataInput implementation. Relative
URLs resolve against the main SWF until the runtime tracks the creator of
each stream.

`navigateToURL` hands the request, taken and resolved as `URLStream`'s is,
and the window name (null when none is given, "blank" in any case and
with or without its underscore as `_blank`, as Ruffle's corpus records
Flash doing) to `Scripting`'s `navigate` host; an empty URL is ignored, as
Ruffle's navigators ignore it. `sendToURL` sends its request through the
host fetch and drops the response, as Flash ignores it. Both throw
TypeError #2007 for a null request, then for a null `url`, as adl does.

A browser navigates only by GET or POST, so a request with any other
method goes as a GET, its data appended to the query, as Flash's does from
a browser.

The browser's default `navigate` is deliberately conservative, since a SWF
is not to be trusted by the page that embeds it. Only `http:` and `https:`
URLs open, so a `javascript:` URL cannot run script in the page. The
targets that would replace the page or a frame around it, `_self`,
`_parent`, `_top` and an empty name, are dropped, as Ruffle's web navigator
drops them without script access. Every other target, a name included,
opens a new window (`_blank`): a name reaches an existing window or frame
of that name, the page's own among them, even with `noopener`, so naming a
window to reuse it does not work. A GET opens with `window.open` and
`noopener`; a POST goes as a hidden form with `rel="noopener"` into a new
window, the only way a browser posts into one, its body read as form data
whatever it is, as Ruffle sends a string's, so a JSON or ByteArray body is
sent form-encoded. A host that trusts its SWFs further, or models
`allowScriptAccess` and `allowNetworking`, gives a `navigate` of its own.
Without a window, as in node, nothing opens; the test page gives none.

`Socket` uses an optional host transport supplied to `Scripting`. The host
opens the TCP connection and reports open, bytes, close and failure; the
player delivers those reports on its next frame. ActionScript's reads and
buffered writes use ByteArray's DataInput/DataOutput implementation; `flush`
sends the pending bytes. A local close invalidates late host reports and
does not dispatch `CLOSE`, while a remote close does. Without a socket host,
connect fails on a later frame; reads, writes and close on an invalid socket
throw IOError #2002. The browser player has no default raw TCP transport:
an embedding page must provide one through its own permitted bridge.
`@swf2es/player-hosts/node` supplies a direct Node TCP transport, each
connection made once the server's socket policy allows it, as Flash Player
asked, to the address it was read at (`ignorePolicyFiles` asks none of the
hosts it covers, and `sandboxType: "localTrusted"` none at all);
`@swf2es/player-hosts/websocket` sends binary frames through a WebSocket
relay whose URL the embedder chooses. They live outside `player` so its
browser entrypoint has no Node I/O dependency. WebSocket message boundaries
are only transport chunks; ActionScript reads the resulting byte stream.
AIR's `localAddress`, `localPort`, `remoteAddress` and `remotePort` read as
adl's do: null and 0 before a connection and after `close()`, "" and 0
while one opens and after it fails, and once open the ends the host gives
with its open report, kept after the peer closes. The Node host gives its
socket's; a WebSocket relay's are not the script's, so they stay "" and 0,
what Flash reads while it does not know them.
AIR's `tcpNoDelay` reads as adl's: false until set, then what was set, at
any time and never refused. A connection takes it as `connect()` is
called, and a set after that waits for the next connect: adl's own
timing showed it, a write, write, read exchange waiting some 40 ms on
the peer's delayed acknowledgement each time (Nagle's algorithm, AIR's
default) unless `tcpNoDelay` was true when `connect()` ran. The host
gets it with the connect, as `options.noDelay`, absent where the script
never set it; then the host's default holds, which for the Node host and
the desktop app is to send at once, so a script's explicit false alone
turns Nagle's algorithm on. A WebSocket relay ignores it: the relay's
own TCP connection to the server is the relay's to configure.

The Flash cases use `loadBytes`, the inner SWF carried in the outer's
script as base64; the oracle runs under AIR, which refuses code from
bytes unless the `LoaderContext` has `allowCodeImport`, which Flash
Player does not need.

The player's application domains are the runtime's and the compiler's
(see [Application domains](runtime.md#application-domains) and [Parsing, linking and
verifying](compiler.md#parsing-linking-and-verifying)). The root is Flash's system
domain, the player's own classes; the main SWF loads into a child of it
(`Scripting.mainDomain`), so `new ApplicationDomain(null)` sees none of
the main SWF's classes, and the main SWF's `parentDomain` is null, as
Flash hides the system domain. A Loader loads into its `LoaderContext`'s
`applicationDomain`, or by default into a new child of the domain of the
code that asked: the parent cannot see the loaded SWF's classes by name,
a class it defines again is ignored for the one its domain's chain has,
and `LoaderInfo.applicationDomain.getDefinition` finds its own
(`loader_duplicate_class`). The domain of the code that asks, for
`ApplicationDomain.currentDomain`, `getDefinitionByName` and a load's
default, is `Runtime.codeDomain`'s, so each module is evaluated under a
`sourceURL` of its own, or as a script of its own (`scripting/evaluate.ts`), and the player's own modules load as builtin,
whose frames do not count, as avmplus skips builtin code. SymbolClass
binds a character to the class its name finds in the SWF's domain, by
the module that defines it, so the same name in another domain is
another class; a class keeps the symbol first bound to it, so another
SWF binding a parent's class makes its own timeline's instances of the
class, but `new` makes the first's. `ApplicationDomain.getDefinition`
lets the error of a lazy script's initializer through, running it again
at each call, where `hasDefinition` says false and a lookup by code keeps
the script as run, as avmplus does (`Runtime.definitionNamed`, the
`definitions` case). Both look a name up at the version of user code
(`Runtime.apiVersion`, which the player resets the compiler with too), as
avmplus' public namespace is the caller's: a name of AIR's series or the
VM's own is not defined to them, as it is not to the code itself, so on
the web `hasDefinition("flash.desktop.NativeApplication")` is false, as
in Flash Player's plugin (`air-only.test.ts`). A name in no package is
looked up at every version, as Flash does: a SWF 9 root's
`getDefinitionByName("JSON")` finds JSON, of SWF 13, though its code does
not see it (the corpus's `avm2/appdomain_lookup_edge_cases`).

ImportAssets and ImportAssets2 (`scripting/imports.ts`) take characters
another SWF exports. Before an AS3 SWF's first frame, each SWF it
imports, and what those import in turn, is fetched once a URL while it
is held, and linked into the importer's domain: its scripts run and its
symbols are bound, but no root of it is made. The importer's ids then
name the characters it exports, which construct and draw as their own
SWF's. An import already linked into the domain or one above it is
shared, and an import that reaches back up its chain is left out, so a
cycle of imports neither fetches twice nor waits on itself. One that
fails to come, to verify or to run is left out, its error reported, and
the importer plays on. A background worker is handed the main domain's
imported SWFs, as it fetches nothing ([workers.md](../workers.md)).
Two gaps are left as they are:
- a class that the importer's SymbolClass binds to its own id of an
  imported character is ignored, and the exporter's binding is used;
- an import linked into a child domain is linked again, its scripts run
  again, when a SWF of the parent domain later imports it.

A SWF the player loads is in the position the oracle's harness puts
every SWF in, so what the harness could not judge for a main movie, the
document class's `stage` in its constructor among it, compares exactly
once the case loads its SWF.
