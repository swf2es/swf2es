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
- **The frame** (`src/player`, `static/player`) is two pages, one in the
  other. The inner, `player.html`, holds the player. It is one of the
  manifest's sandboxed pages, so it has an origin of its own, no extension
  API and no storage, and may compile code (`'unsafe-eval'`) where the
  extension's other pages may not and whatever the page's
  Content-Security-Policy says. The outer, `frame.html`, is of the
  extension's own origin and runs in the extension's process, which neither
  the page nor the player has a part in. It loads and saves for the player,
  and keeps what decides whose saves and whose data that may have: where
  each SWF came from (`loader.ts`). It also keeps the player from leaving,
  and opens what it opens in new windows.
- **The background worker** (`src/background`) makes the requests to other
  sites, by its host permissions, after judging each, and has SWFs' sockets
  relayed. It keeps the saves, and tells the content script what of a page to
  play.
- **Page scripts**, among the page's own (`world: "MAIN"`): the browser
  build's `plugin.js`, which lists the Flash plug-in, and
  `src/page/ruffle.ts`, which notes what Ruffle is asked to play. The worker
  registers each only while its switch is on, so a page is told that Flash
  is there only when it will be played.

The player talks to the frame over one MessagePort, and one more for each
socket, and the frame to the worker by messages, a `chrome.runtime` port for
each request to another site and each socket among them, closed with it. What
the player says is a load, a save, a socket, and never who it is. The frame
talks to the content script over another MessagePort, which that gives it with
what the tag told, and only to have it fetch what is the page's: files of the
page's own site, with its cookies, and the bytes a page made itself.

The content script runs in the page's process, and a page may take over its
own. So nothing of another site's goes that way:

- **The worker answers a content script one question**: what of its page is
  to be played. Saves, sockets, policy files and requests to other sites are
  for the frame alone. The worker knows it by the address Chrome gives with
  each message, and Chrome ends a process that names one it cannot have. (Its
  origin would not do: it has none in a page whose sandbox took its origin
  away.)
- **Whose page it is, the frame has from Chrome**: from the window above it
  (`location.ancestorOrigins`) and from the message that brings the port
  (`MessageEvent.origin`), which must agree. Both are right whatever the
  page's `Referrer-Policy`, and in a frame of another site's page,
  `about:blank` and `srcdoc` among them. In a page without an origin, as in a
  sandbox or at a `data:` address, both are `null`, and that is nobody's.
  Chrome holds a process to its site, not to its origin: a page that took
  over its own could speak for another subdomain of its site, as it could
  without us.
- **What the content script fetched is the page's own or nobody's**, whatever
  address it gives with it. A SWF of another site's comes from the worker, and
  goes to the frame and the player alone.

In a sandboxed page `frame.html` has no origin, but still the extension's API
and its process, so a movie plays there by the same way.

What each could do once taken over is listed [below](#what-is-left).

## Which pages

Two switches hold everywhere, for Flash tags and for Ruffle's players, and
the popup turns one site off, kept as a list of host names: Chrome's match
patterns, `*://server.example/*`, take a host on any port and over either
scheme, and so does the extension. For a site that is off, the worker leaves
the page scripts out (`excludeMatches`), so its pages find no Flash plug-in
and show what they have for a visitor without one, and the content script
leaves the tags alone. The content script asks the worker, once it has found
something to play, so that a page without Flash wakes no one. A frame is
judged by the page in the address bar and by its own address: either being
off leaves it alone. The worker goes by what Chrome tells it of the tab, as a
page can keep its address from its frames. Chrome judges a page script by the
frame's own address only, so a frame of another site in a page that is off is
still told of a plug-in.

A third switch, Smooth Animation, is not about pages: each player's frame
reads it as it starts and whenever a switch changes, so it takes effect in open
pages too.

A fourth, Ignore policy files, is a list of sites as the first one's is, off at
first ([below](#loading)).

The settings page (`src/settings`) has the popup's switches for every site, and
in a tab what a popup has no room for. It is the manifest's `options_ui`, and no
page can frame it, as it is not among the `web_accessible_resources`. Two
switches of its own, Sharp Bitmaps and what draws into bitmaps, go to a player
before it starts and stay as they were in an open one, as the renderer takes
them once.

The switches are in `chrome.storage.local`, which is closed to content
scripts (`setAccessLevel`): a page that took over its own renderer process
has whatever a content script has.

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
then pointed the frame at a document of its own and was handed the port,
which in those days had other sites' saves and files to give.
`attachInternals` refuses a `<div>`,
and the port goes to `frame.html` alone, named by its origin
(`postMessage`'s target), whatever page may have come to stand there. A test
has a page try. The extension's pages have an address that changes with each
session (`use_dynamic_url`), so a site cannot look for the extension by it.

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

Being sandboxed, the player has an origin that no list names, so `allow`
gives a feature to any (`gamepad *`), or it would have none: sound without a
press once the page may, gamepads, and full screen where the tag has
`allowfullscreen="true"` or `allowfullscreeninteractive="true"`, without
which Flash gave none either. Chrome refuses such a frame the async Clipboard
API whatever `allow` says, so there the player is left without one, copies
with `document.execCommand("copy")` and has the context menu's Paste
disabled, where Ctrl+V works; anywhere else, a page that keeps its
frames from the clipboard keeps the player from it. A page that calls
`focus()` on its movie, to give it the keys, reaches the player: the shadow
root delegates its focus to the frame, and each window in turn passes it on.

## What leaves the frame

All that a SWF loads is asked for over the port, and judged by the frame and
the worker. So that
a SWF that got out of the player finds no other way:

- The player's Content-Security-Policy starts from `default-src 'none'` and
  has what the player needs: its own scripts, workers and fonts, and
  `blob:` and `data:` for the pictures, sounds and films it decodes.
- `frame.html` may frame the extension's pages alone (`frame-src 'self'`),
  so the player cannot take its frame to an address that has what it knows
  in it. The sandbox is on the `<iframe>` too, and holds wherever it goes.
  Were it to go to `frame.html`, that would wait for a port nobody gives it.
- WebRTC, which no policy closes in Chrome, is taken away before a SWF is
  there. The frame has no other realm in reach to take it from.
- It opens no window and sends no form. For `navigateToURL`, `frame.html`
  does, after a press or a key, to `http:` and `https:` addresses, by way of
  a sandboxed page of its own (`open.html`): the extension has the right to
  every site, so what it opened itself would come with even the cookies that
  a site keeps from others (`SameSite=Strict`). A press or a key shows that
  somebody is there, not that they wanted this address, just as with a link on
  a web page.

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
- **A movie is judged with what it loaded.** A request does not say which of
  a player's SWFs asked, so once a SWF of another site has loaded, the player
  reads only what every site its SWFs came from may read. SWFs spread over
  two domains whose policy files do not name both break on this. Were the
  player to give the asking SWF's URL with a request, each could be judged by
  itself.
- **A SWF is its site's only where the site serves it as one**: as one of
  Flash's types, or as nothing in particular (no type,
  `application/octet-stream`, `text/plain`) without
  `X-Content-Type-Options: nosniff`. Its first three bytes are no proof, as
  a site also sends what its visitors wrote. Nor is it the site's where the
  answer says it is a download (`Content-Disposition: attachment`), as sites
  give out uploads, or has no origin (a `sandbox` policy). Any other plays
  too, but is nobody's: it has no saves, reads nothing with the page's
  cookies, and only what a policy file grants everyone.
- **Policy files can be ignored for a site**, by the popup's switch, as the
  desktop app has it (`--ignore-policy-files`): many an old Flash app's servers
  have lost theirs. For SWFs on a page of the site in the address bar, in
  another site's frame there too, the worker then asks for no `crossdomain.xml`
  before it hands over data or sends headers that need one. It goes by the
  switch as it is at each request. All else stays: no cookies, public addresses
  alone, a redirect's included. Whether another site's SWF counts as one of the
  movie's own ([below](#swfs-of-two-sites)) is still for the policy file.
- **A redirect is judged where it ends**, before the answer is handed over,
  and policy files are asked for again wherever it changed the address.
- **Nothing is sent twice.** The one exception is a picture, a SWF or a sound
  of the page's own site to which the browser gave no answer: its site may
  have sent the page on to another, which a page is not told of, so the
  worker asks once more, without cookies.
- **Local addresses are refused.** An extension's requests pass Chrome's
  Local Network Access by, so the worker makes each with
  `targetAddressSpace: "public"`, which has Chrome refuse a private address
  before it connects, a redirect's and a rebinding name's included. That
  came with Chrome 142, and the worker makes no request where it is missing.
  What the content script asks of another site, by CORS, it asks so too: the
  user may have let the page itself reach the local network, which says
  nothing of a SWF on it. A page that is on that network plays its own site's
  SWFs, but none of another machine there.
- **Where each SWF came from is kept by the frame**: what the worker loaded
  has the address its answer was from, and what the content script fetched is
  the page's own or nobody's. The worker judges by what the frame tells it.
  To keep a second record would protect nothing: whoever could have the frame
  lie would be in the extension's process, with its database.

## SWFs of two sites

Flash gave each SWF its site's security domain, and kept two apart unless one
let the other in. swf2es runs all of a player's in one, with one memory: an
advertisement beside a movie can read what the movie knows. The movie's
network rights are cut to what both may read (above), but not what it has
read already. So the extension keeps from another site's SWF what the movie's
site gives this user alone, by going by which came first:

- Once the movie was given a save that its site had, or data that was asked for
  with the user's cookies, such a SWF is not loaded, and the page's console
  says why.
- Once such a SWF is in, there are no cookies any more, and what was asked for
  with cookies and is still on its way is not delivered. Nor are the site's
  saves there any more: the movie has a box of its own.
- A SWF whose site the movie's lets read it, by its `crossdomain.xml`, is as
  one of the movie's own. So is one it loads as bytes and hands to
  `loadBytes`, which Flash ran as the movie's too.

A picture or a sound is no code, and loads as before.

**The box** is there because so many movies load a SWF of another site's, to log
in, to count visits or for advertisements, and would otherwise have no saves
that last. It is one movie's, by the site and the path it came from: no other
movie of the site reads it, and that one reads none of the site's other saves.
It takes of the site's room as they do.

Which of the two comes first, the other site's SWF or the movie's look for its
saves, changes from visit to visit, and what was saved must not seem to come and
go with it. So where a movie's saves are is settled once, and noted with them:

- A movie that has a box is given that from the start, and never its site's
  saves, so no SWF is kept from it for their sake.
- A movie that was given a save its site had, its own of an earlier visit or
  another movie's, keeps to its site's, and such SWFs stay out.
- One that looked for a save and found none was told nothing. A SWF that then
  comes is let in, and what the movie saved on this visit goes to the box.
  Nothing else of the site's ever does.

The frame has the player let go of the site's saves before it lets the SWF in,
and hears before that if the movie was given one meanwhile.

What this gives away: **another site's SWF that a movie loads can read all that
is in that movie's box**, what it kept on earlier visits too, and write it. Flash
kept that from it. And a movie whose first visit went by without the other
site's SWF, as where its server was down, has saves of its site's, and the SWF is
kept from it from then on.

This is a stopgap, and coarse. A movie that has its site's saves and loads a SWF
from a second host of its own, where Flash let the two run apart, needs a policy
file here. And what is not data to the player is not counted: a
picture or a SWF of the page's own site was asked for with cookies as well,
and another site's SWF may look at what the movie shows of them. The real
answer is a security domain for each SWF in the player. The box goes with that.

## Saves

Local SharedObjects are in the worker's IndexedDB, by the origin the movie
came from after redirects, its scheme and port included, as a browser keeps
a site's storage. The frame asks the worker for those of the movie's origin
as it knows it (above), if the movie is a SWF. The player wants the saves at
once and the worker answers later, so they go to it with the movie, before
it starts. Bytes a page gave Ruffle, or as a `blob:`, are at the page's
address to the SWF, and save with its site. Nobody's movie has none that are
kept, nor has any in a page whose sandbox took its origin away.

Where none are kept, `SharedObject` works all the same, from an empty start and
to the same limit, and what is saved is gone with the player: a SWF takes a
save for granted, and one that got an error for it stopped there.

What a SWF changed and did not flush, Flash wrote as the SWF closed. The
player does so too, but by then its frame may be gone, and with it the way to
the worker. So it does so as Chrome asks whether the page may be left
(`beforeunload`), and every five seconds, as a script that takes the player
away gives no notice.

A movie that shares its player with another site's SWF has them in
[a box of its own](#swfs-of-two-sites), under the same origin.

A site's saves take a megabyte at most, its movies' boxes included, past
which the player gives the error Flash gave a SWF whose user allowed no
more. All sites' together take half a gigabyte, so that one that has many
names cannot fill the disk; past that no new save is kept, and none is
dropped to make room. The worker holds to both.

The settings page asks the worker how much each site has, and to delete that,
which no other page may. The saves of a movie that is open are in its player
too, which would write them back within five seconds. So the worker counts how
often each site's were deleted, gives a movie the number with its saves, and
has the frame say it with each that it writes: with an old one nothing is
kept, not from a page that closes just then either. The movie goes on, and the
next visit starts anew. The count is in `chrome.storage.session`: it is to
outlive the worker, which Chrome stops when idle, but no page outlives the
browser.

A window in incognito has a worker of its own (`"incognito": "split"`), whose
IndexedDB is in memory: its saves are apart from the others' and gone with
the window. The switches are the same in both.

## Compiled code

What the compiler makes of a movie's scripts is kept for its next visit, as the
web player keeps it ([modules.md](modules.md#caching-modules)): the player asks
the cache that `configure({ cache })` gave it, which asks the frame
(`src/player/compiled.ts`). A large app's 14 MB take some 500 ms to compile and
45 to read, the two libraries 190 and 20. The frame opens the database itself:
5 MB are read in 8 ms and written in 16 that way, and by the worker, whose
messages carry JSON, in 80 and 120.

It is code that is run, and a SWF that got out of the player could have
anything kept as some other movie's. So each entry is found by four things: the
page's origin, the movie's, those of the other SWFs that are in the player by
then, and the player's key, which is a hash of the script, of what it is
compiled against and of the compiler. The first three are the frame's to say.
So what one site's SWF leaves is never given to another site's movie, nor to
the same movie on another site's page; and what a player kept with another
site's SWF in it, not to that movie by itself. Nothing is kept of nobody's
movie, or in a page without an origin.

- The two libraries are kept like the rest, some 6 MB for each pair of a page
  and a movie's site. To share them would be to share what any of them wrote.
- The player asks for its libraries as it starts, before the movie is here, and
  whose that is the frame knows only then. Where nothing is kept for the
  address that the tag names, it says so at once, and they are compiled as the
  movie loads. Else its answer waits for the movie, and is another's where the
  address led to another site.
- All of it takes 64 MB at most, the web player's limit, and what was used
  longest ago goes first. So does what an older version of the extension
  compiled, which the key no longer finds.
- Chrome does not part the extension's IndexedDB by the page its frame is in:
  the settings page sees all of it, to measure and clear.
- An incognito window has its own, in memory, gone with the window. Where the
  user has Chrome block third-party cookies, it denies a frame in a page its
  database too: movies play, and nothing is kept.

## Sockets

An extension has no raw TCP. `flash.net.Socket` and `XMLSocket` go through a
[relay](../../apps/relay/README.md) that the user runs on the same computer:
the worker opens one WebSocket to `ws://127.0.0.1:8390` for each, by
`webSocketSocketHost`, as the web player does with a relay of its page's. That
address is the only one the pages' Content-Security-Policy has for
WebSockets, and the only one looked at. The popup tells whether the relay
runs, by asking it, with how many connections it has open for this copy of the
extension, or the command that starts it for that. `SecureSocket` is not
supported.

The relay reaches any public server it is told to, by the extension or by
another program on the computer, which could do so without it
([its README](../../apps/relay/README.md)). So before each socket the
worker goes through these, and the SWF is told no more than that it failed:

1. The host is a name or an address and nothing else, and the port none of
   mail or shells.
2. The page has an origin of its own. `null` is every sandboxed page's, and
   one's answer would be all the others' too.
3. The relay runs, and for this extension.
4. A host that is plainly on a local network was named to the relay
   (`--allow`), which tells what was. What address a name has, the relay
   judges, as it is the one to connect.
5. The relay reaches that host: one started with `--allow` for some reaches no
   other, and tells which, so the user is not asked for nothing.
6. The user lets the SWF reach the host.

Where it is the relay that stands in the way, the player also says so over the
movie for a while, once, with a button that opens the popup: an app that waits
for its server for ever says nothing itself.

The user is asked once for the page's site, the sites the SWF and those it
loaded came from, and the host, on any port. So an answer is for every movie on
that site from the same places, and the question and the popup's list say so:
a SWF's address changes with each version, and many use several ports of one
server. The question comes in the bubble at the extension's button
(`chrome.action.openPopup`), which is the browser's own: no page can cover it or
click it. Allow works only after a moment, as a click or a key meant for the
movie may land there, and a click that comes too early has it wait again. Flash
Player asked the server instead, for a policy file: here the user's answer
stands in its place.

A click elsewhere closes a bubble, which is no answer. So while the movie
waits, the question is the popup of that tab, the button has a mark, and the
player shows a notice with a button that opens the bubble again. That notice
stands in the frame around the player, where a page could have it clicked, so
it does no more than that. The bubble opens by itself only over the tab in
sight, and once on a visit of a page until one of its questions is answered: no
page can have it open again and again. A tab has one question at a time; after
a no, its page asks no more until it is loaded again. Whose page it is, the
frame has from Chrome ([above](#the-parts)); where the SWFs came from, it saw
as they loaded. Both only say who asks: they limit no server, so an app may use
one of any domain, or an address without a name. The bubble writes the answer
itself, which every tab that waits for the same one goes by, into an IndexedDB
of the extension's own, where the popup lists it to be forgotten: the worker
may have been stopped, and a movie may have given up, as an XMLSocket does
after 20 seconds, but the next visit finds it. An incognito window asks for
itself, and its answers go with it.

Some apps use many servers, or addresses that change, and one question for each
only teaches people to press Allow. So the question has a box, not ticked at
first, by which a yes is for every public server, on any port, and for the same
site and places as any other. It is an answer of its own, listed and forgotten
as the others are. What was said of a server by name comes before it, so a
blocked one stays blocked, and Block is about the one server whether the box is
ticked or not. A host that is plainly on a local network is never covered by
it: that must be named to the relay, and is asked about by itself. One that
looks public but has a local address is refused by the relay as ever; if the
user named that very host to the relay, it counts as public here, as the
extension does not learn its address.

What a SWF sent before it closed its socket still goes out, to a slow server
too, and what the server sent before it closed comes in first.

Chrome stops an extension's worker 30 seconds after its last event, a slow
server or not. While a request or a socket is open the worker calls a cheap
API every 20 seconds. A debugger attached to the worker hides this, and
Playwright attaches one, so the tests do not show it; it was checked without
one, with a server that took 38 seconds to answer.

## What is left

**Before the extension is published**, the player needs a security domain for
each SWF. Until then SWFs of two sites share one memory, and pictures and SWFs
that were asked for with the user's cookies are not counted among what is kept
from another site's ([above](#swfs-of-two-sites)).

What a SWF could do that found a way out of the player, with its frame's
process or its port. Tests speak on the port in the player's place, and try
the ways out of the frame:

- It is still the one movie its tag names, with that one's saves and room,
  and asks the page's site by GET and POST alone; as the page's own movie,
  with the user's cookies.
- The player says whether it asks for something to show, which may come from
  anywhere, or for data. So it could read any public file, as somebody
  without cookies would, and pass on what the movie knows in the address.
- It reaches by sockets the servers that the user let this movie reach on this
  site, on any port, which is every public one where they ticked that, and may
  have the user asked about others until one is refused.
- It can leave code that is run on later visits, for the same movie's site on
  the same page's ([above](#compiled-code)), until the cache is cleared.
- `<link rel="preconnect">` opens a connection, and `<link rel="prerender">`
  has Chrome send a GET, with the cookies a link on another site would bring,
  to any address, a local one among them. Neither is closed by a policy, and
  neither's answer can be read.

What a page could do that took over its own renderer process, where its
content script runs: be its own content script. It can have any SWF played, as
with a tag, and say what its own site's files are, which is its site's to say:
so it can use the servers that the user let such SWFs reach.
It is told neither saves nor other sites' files, and a movie of another site's
in it has its saves without the page's process seeing them. Tests ask in its
place all that the worker and the frame know to answer.

Behind an HTTP proxy Chrome may not learn the address a name has. The worker
still refuses names and addresses that are plainly local. Not tested.

## Its looks

The popup, the settings page, and what a frame says of a SWF that cannot be
played, wear the website's colours, switches and buttons, light or dark as the
browser is, in the reader's own Inter or the system's font: `static/player/colors.css`
has the site's variables, copied, as no app uses another's files, and a unit
test holds them, the logo and the contrast of text on them.

## Building it

`apps/extension/build.ts` bundles the scripts by Rspack, as the browser build
is (`packages/swf2es/build.ts`), into `dist/extension`: the worker, the
content script and `page/ruffle.js` as classic scripts, as a script run among
a page's own may not be a module, those of the popup, the settings page and the
frame as modules. `static/` is copied as it is, `manifest.json` among it, which
is given the package's version, and so is the browser build without its source
maps, as `swf2es/`: Manifest V3 has everything a player may load ship with it.
`--watch` makes the same build again and again. There is no development build
with looser settings, a server's address or a wider content security policy
among them, that could be shipped by mistake.

`tests/extension` plays pages in the forms sites have in the pinned Chrome,
as several sites: `*.test` names this machine, and
`--ip-address-space-overrides` has Chrome take some of its ports for public
ones. Its SWFs are written byte by byte (`movies.ts`), but for one in AS3
that ASC compiles in the oracle's container. Its sockets go through the relay
itself, to a server of the tests'.
