# The browser extension

`apps/extension` plays the Flash on websites in place of dead Flash tags or
of Ruffle. Its [README](../../apps/extension/README.md) says how to use and
build it. This is how it is put together, and why.

It runs beside pages nobody vetted, plays SWFs nobody vetted, and holds the
permission to read every site. So each part gets only what it needs, and
what a part is told by a less trusted one is checked again.

## The parts

- **The content script** (`src/content`) runs beside every page, in every
  frame, where the page's scripts cannot reach it. It finds Flash tags and
  Ruffle's players, now and as the page changes, and puts a player in their
  place. It stays small, as every page loads it; swf2es is loaded by a
  player's frame alone.
- **The frame** (`src/player`, `static/player/player.html`) holds the
  player. It is one of the manifest's sandboxed pages, so it has an origin
  of its own, no extension API and no storage, and may compile code
  (`'unsafe-eval'`) where the extension's other pages may not and whatever
  the page's Content-Security-Policy says.
- **The background worker** (`src/background`) makes the requests to other
  sites, by its host permissions, after judging each.
- **Page scripts**, among the page's own (`world: "MAIN"`): the browser
  build's `plugin.js`, which lists the Flash plug-in, and
  `src/page/ruffle.ts`, which notes what Ruffle is asked to play. The worker
  registers each only while its switch is on, so a page is told that Flash
  is there only when it will be played.

The frame talks to the content script over one MessagePort, and the content
script to the worker over a `chrome.runtime` port for each request, closed
with it. The frame passes what the player asks: a load, a save. It never
names who it is; the content script knows which movie it made the frame for,
and Chrome tells the worker which page a port is from. A SWF that found a way
out of the player would have the port, and so tests speak on it in the
player's place: such a frame plays the one movie its tag names, has that
one's saves and room, and asks the page's site by GET and POST alone.

## Which pages

Two switches hold everywhere, for Flash tags and for Ruffle's players, and
the popup turns one site off, kept as a list of host names: Chrome's match
patterns, `*://server.example/*`, take a host on any port and over either
scheme, and so does the extension. For a site that is off, the worker leaves
the page scripts out (`excludeMatches`), so its pages find no Flash plug-in
and show what they have for a visitor without one, and the content script
leaves the tags alone. A frame is judged by the page in the address bar, its
outermost ancestor, and by its own address: either being off leaves it alone.
Chrome judges a page script by the frame's own address only, so a frame of
another site in a page that is off is still told of a plug-in.

The popup's Play button reaches the page alone and is stored nowhere: it sends
one message to the content scripts of the tab's frames, which play what they
have, tags Ruffle swapped among it, until the page is left. A frame that
comes later asks the page's top one, by way of the worker. It cannot bring
back what the page never wrote: one that looked for Flash as it loaded and
found none has no tag to play, nor can the extension tell what a page gave
Ruffle by `player.load()`. For those the site is turned on and the page
loaded again.

None of this takes a permission more than reading every site does: that one
already tells the popup the tab's address.

## Taking a tag's place

The frame is inside a closed shadow root on a plain `<div>`. It was once a
custom element of its own name, which a page can define first, and an
element's class can reach even a closed root (`attachInternals`): the page
then pointed the frame at a document of its own, was handed the port, and
with it other sites' saves and files. `attachInternals` refuses a `<div>`,
and the port goes only to the frame's first document. A test has a page try.

A page's rules may name the tag that is gone: one that lays `ruffle-embed`,
by that name, over a cover, which otherwise hides it. So the `<div>` takes the
layout the element had as computed (`computedStyleMap`, percentages kept),
and its `id`, `class`, `style` and size, which are followed as scripts
change them.

What the tag told goes to the player whole, by the reading that
`replaceFlash` has (`@swf2es/web/tags`, which imports nothing): FlashVars,
`base`, `wmode`, `scale` and the rest, and `allowNetworking`, by which a page
keeps a SWF from opening pages (`internal`) or from the network altogether
(`none`). Two are the extension's to say. `allowScriptAccess` is `never`, as
the page is out of the frame's reach, so that a SWF is told there is no
`ExternalInterface` rather than calling into nothing; and `allowCapture` is
`false`, as the frame has no camera or microphone to give.

A page that calls `player.load({ url })` names its SWF nowhere in the
document. `src/page/ruffle.ts` wraps the `load` of Ruffle's elements as they
are defined, notes the options in an attribute, and leaves Ruffle idle; if
the content script has not come for it in five seconds, Ruffle plays it. The
page can write that attribute too, which gains it nothing: it could have
written a Flash tag.

## What the browser gives the frame

Being sandboxed, the frame has an origin that no list names, so its `allow`
gives a feature to any (`fullscreen *`), or it would have none: sound without
a press once the page may, full screen, gamepads. Chrome refuses such a frame
the async Clipboard API whatever `allow` says, and the player then copies with
`document.execCommand("copy")`. Full screen still takes the tag's
`allowfullscreen="true"`, as Flash's did. A page that calls `focus()` on its
movie, to give it the keys, reaches the player: the shadow root delegates its
focus to the frame, and the frame's window to the element.

## Loading

Flash's rules decide, by `@swf2es/player-hosts`' policy code, as in the
desktop app: a SWF or an image may come from anywhere, what a script reads
as data only from the movie's own site or where a `crossdomain.xml` grants
it.

| What | How | Cookies |
| --- | --- | --- |
| the page's own site, for its own movie | the content script's fetch | the page's |
| the movie itself, on the page's site | the content script's fetch | the page's |
| everything else | the worker, after judging | none |
| what the worker's rules refuse, for the page's own movie | the content script's fetch, by CORS | none |

- **A movie of another site is that site's**, wherever it is shown. It
  neither reads the page's site nor uses what that was granted.
- **A movie is judged with what it loaded.** swf2es runs every SWF of a
  player in one security domain, and a request does not say which SWF asked.
  So once a SWF of another site has loaded, the player no longer gets the
  page's cookies, and reads only what every site its SWFs came from may
  read. SWFs spread over two domains whose policy files do not name both
  break on this. Were the player to give the asking SWF's URL with a
  request, each could be judged by itself.
- **A SWF served to be downloaded is nobody's.** Sites that take uploads give
  them out with `Content-Disposition: attachment`, so that none runs as
  theirs, and Flash Player since 10 played no such SWF. Here it plays, as it
  does in Ruffle, but its site is none: it reads nothing with the page's
  cookies, and only what a policy file grants everyone.
- **A redirect is judged where it ends**, before the answer is handed over,
  and a request the worker has sent is never sent again by the page.
- **Local addresses are refused.** An extension's requests pass Chrome's
  Local Network Access by, so the worker makes each with
  `targetAddressSpace: "public"`, which has Chrome refuse a private address
  before it connects, a redirect's and a rebinding name's included. That
  came with Chrome 142, and the worker makes no request where it is missing.
  What the content script asks of another site, by CORS, it asks so too: the
  user may have let the page itself reach the local network, which says
  nothing of a SWF on it. A page that is on that network plays its own site's
  SWFs, but none of another machine there.
- **A movie's origin is kept by the worker** (`chrome.storage.session`),
  from the answer it fetched itself. The content script's word is taken only
  where it names the page Chrome says it is on.

## Saves

Local SharedObjects are in `chrome.storage.local`, by the host the movie
came from after redirects. The player wants them at once and
`chrome.storage` answers later, so they go to the frame with the movie,
before it starts. Bytes a page gave Ruffle, or as a `blob:`, are at the
page's address to the SWF, and save with its site. A movie of no site has no
saves: a `data:` one, a download, or one given as bytes in a frame whose
sandbox took its origin away.

A site's saves take a megabyte at most. `chrome.storage` has ten for every
site and the popup's switches together, which one SWF could fill and so keep
all others from saving. The player refuses more with the error Flash gave a
SWF whose user allowed no more, and the content script holds to it.

## Sockets

There are none yet: an extension has no raw TCP, and `flash.net.Socket` and
`XMLSocket` fail as in the web player without a relay.

Chrome stops an extension's worker 30 seconds after its last event, a slow
server or not. While a request is open the worker calls a cheap API every 20
seconds. A debugger attached to the worker hides this, and Playwright attaches
one, so the tests do not show it; it was checked without one, with a server
that took 38 seconds to answer.

## Known limits

- Behind an HTTP proxy Chrome may not learn the address a name has. The
  worker still refuses names and addresses that are plainly local. Not
  tested.
- The player says whether it asks for something to show, which may come from
  anywhere, or for data. A SWF that took its frame over could so read any
  public file, as somebody without cookies would.
- Content scripts read `chrome.storage.local`, so a page that took over its
  own renderer process could read every site's saves.

## Its looks

The popup, and what a frame says of a SWF that cannot be played, wear the
website's colours, switches and buttons, light or dark as the browser is,
in the reader's own Inter or the system's font: `static/player/colors.css`
has the site's variables, copied, as no app uses another's files, and a unit
test holds them, the logo and the contrast of text on them.

## Building it

`apps/extension/build.ts` bundles the scripts by Rspack, as the browser build
is (`packages/swf2es/build.ts`), into `dist/extension`: the worker, the
content script and `page/ruffle.js` as classic scripts, as a script run among
a page's own may not be a module, the popup's and the frame's as modules.
`static/` is copied as it is, `manifest.json` among it, which is given the
package's version, and so is the browser build without its source maps, as
`swf2es/`: Manifest V3 has everything a player may load ship with it.
`--watch` makes the same build again and again. There is no development build
with looser settings, a server's address or a wider content security policy
among them, that could be shipped by mistake.

`tests/extension` plays pages in the forms sites have in the pinned Chrome,
as several sites: `*.test` names this machine, and
`--ip-address-space-overrides` has Chrome take some of its ports for public
ones. Its SWFs are written byte by byte (`movies.ts`), but for one in AS3
that ASC compiles in the oracle's container.
