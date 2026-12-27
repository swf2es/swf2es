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
  sites and the sockets, by its host permissions, after judging each.
- **Page scripts**, among the page's own (`world: "MAIN"`): the browser
  build's `plugin.js`, which lists the Flash plug-in, and
  `src/page/ruffle.ts`, which notes what Ruffle is asked to play. The worker
  registers each only while its switch is on, so a page is told that Flash
  is there only when it will be played.

The frame talks to the content script over one MessagePort, and the content
script to the worker over a `chrome.runtime` port for each request or socket,
closed with it. The frame passes what the player asks: a load, a save, a
socket. It never names who it is; the content script knows which movie it
made the frame for, and Chrome tells the worker which page a port is from.

## Taking a tag's place

The frame is inside a closed shadow root on a plain `<div>`. It was once a
custom element of its own name, which a page can define first, and an
element's class can reach even a closed root (`attachInternals`): the page
then pointed the frame at a document of its own, was handed the port, and
with it other sites' saves and files. `attachInternals` refuses a `<div>`,
and the port goes only to the frame's first document. A test has a page try.

A page's rules may name the tag that is gone. Homestar Runner's lay
`ruffle-embed` over a cover that otherwise hides it. So the `<div>` takes the
layout the element had as computed (`computedStyleMap`, percentages kept),
and its `id`, `class`, `style` and size, which are followed as scripts
change them.

A page that calls `player.load({ url })` names its SWF nowhere in the
document. `src/page/ruffle.ts` wraps the `load` of Ruffle's elements as they
are defined, notes the options in an attribute, and leaves Ruffle idle; if
the content script has not come for it in five seconds, Ruffle plays it. The
page can write that attribute too, which gains it nothing: it could have
written a Flash tag.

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
  read. A game spread over two domains whose policy files do not name both
  breaks on this. Were the player to give the asking SWF's URL with a
  request, each could be judged by itself.
- **A redirect is judged where it ends**, before the answer is handed over,
  and a request the worker has sent is never sent again by the page.
- **Local addresses are refused.** An extension's requests pass Chrome's
  Local Network Access by, so the worker makes each with
  `targetAddressSpace: "public"`, which has Chrome refuse a private address
  before it connects, a redirect's and a rebinding name's included. That
  came with Chrome 142, and the worker makes no request where it is missing.
- **A movie's origin is kept by the worker** (`chrome.storage.session`),
  from the answer it fetched itself. The content script's word is taken only
  where it names the page Chrome says it is on.

## Saves

Local SharedObjects are in `chrome.storage.local`, by the host the movie
came from after redirects. The player wants them at once and
`chrome.storage` answers later, so they go to the frame with the movie,
before it starts. A `data:` movie, which is no site's, has none.

## Sockets

`flash.net.Socket` and `XMLSocket` go through a WebSocket relay
([the guide](../guide.md#tcp-over-websocket-relays)). The worker opens it, so
the page neither sees the relay's address nor needs to allow it in its
policy. The address may hold a password, so it is in the extension's own
IndexedDB, which content scripts cannot open.

Where the user set no relay, the worker looks for one on 127.0.0.1:8390 and
uses it if `GET /` answers `{"relay":"swf2es"}`. That relay connects wherever
it is told, so **the worker asks the user** before a game first reaches a
server:

- in a window of its own, which no page can cover or click, whose Allow
  wakes 0.7 s after it opens, so that a click meant for the game does not
  land on it;
- the answer holds for the page's origin, the origins its SWFs came from and
  the server's host, any port. A SWF from somewhere new asks again;
- after a No, a page asks nothing more until it is loaded again.

Hosts that are local need a rule that names them, ports below 1024 that
belong to mail, shells and the like are refused, and a page without an
origin of its own (a sandboxed frame) gets no sockets, since all of them
share the name `null`.

Chrome stops an extension's worker 30 seconds after its last event, a slow
server or a quiet game or not. While a request or a socket is open the
worker calls a cheap API every 20 seconds. A debugger attached to the worker
hides this, and Playwright attaches one, so the tests do not show it; it was
checked without one, with a server that took 38 seconds to answer and a
socket quiet for 43.

## Known limits

- Behind an HTTP proxy Chrome may not learn the address a name has. The
  worker still refuses names and addresses that are plainly local. Not
  tested.
- Content scripts read `chrome.storage.local`, so a page that took over its
  own renderer process could read every site's saves.

## Building it

Vite and CRXJS bundle the popup, the content script and the worker, and
reload them in development. CRXJS would serve the frame's page from its dev
server, which a sandboxed frame cannot reach, and a page script may not be a
module, so both are plain files: `prepare.ts` strips their types and puts
them with the browser build of `packages/swf2es` in `dist/public`, which
Vite copies as it is. `vite.config.ts` adds the sandboxed page to the
manifest once CRXJS is done with it.

`tests/extension` plays pages in the forms sites have in the pinned Chrome,
as several sites: `*.test` names this machine, and
`--ip-address-space-overrides` has Chrome take some of its ports for public
ones. Its SWFs are written byte by byte (`movies.ts`), and the relay and game
server are its own.
