# @swf2es/extension

A Chrome extension that plays the Flash on websites with swf2es. Chrome 142
or later.

Its popup has two switches for the site of the page you are on, and three for
every site:

- **Play Flash** (on at first): turned off, the site's pages stay as they are.
  A site is its host's name, on any port, over http and https alike:
  `www.server.example` is another than `server.example`. What other sites show
  in frames of a page goes with the page; and a site turned off stays off in
  other sites' pages too.
- **Ignore policy files** (off at first) lets the SWFs on the site's pages read
  other sites' data, and send them headers, without the `crossdomain.xml` that
  Flash asked for: for an old Flash app you trust, whose servers no longer have
  one. They reach public addresses alone and without your cookies, but may pass
  on what they read. It holds from the next request on.
- **Replace Flash objects** (on at first) plays a page's own `<object>` and
  `<embed>` tags, those its scripts add later too. Pages that look for the
  Flash plug-in find it.
- **Replace Ruffle** (off at first) takes over the players that a site's own
  Ruffle, or Ruffle's extension, makes, from tags or by `player.load()`.
- **Smooth Animation (2×)** (off at first) shows small moves at up to twice the
  SWF's frame rate, as on [the website](https://swf2es.dev/play/). It takes
  effect at once, in open pages too.

While Flash is off, for the site or for all of them, **Play this page once**
plays what the page has until you leave it, and changes no switch.

With Flash on, a site's Flash tags are played by swf2es even where the site
has Ruffle, which leaves them alone once it finds a Flash plug-in. A change to
what is played applies to pages loaded after it. What a SWF saves is kept as
Flash kept it, up to a megabyte for a site; in an incognito window, where
Chrome lets extensions in if you say so, until that window is closed.

## Settings

The cog in the popup opens the settings in a tab, as does Options in Chrome's
own list of extensions. They have the popup's switches for every site, and:

- **Sharp Bitmaps** (off at first) keeps what a SWF draws into a bitmap as
  sharp as your screen, as on [the website](https://swf2es.dev/play/).
- **Drawing into bitmaps**: by itself (**Automatic**) the player draws them
  on the CPU where a SWF reads back what it drew, and otherwise on the
  **GPU**, which you can have it always do.
- **Sites** that you turned off, or whose policy files are ignored, each to
  be removed from its list.
- **Saves**: what each site has saved, and Delete. An app of that site that
  is open meanwhile saves nothing more until you load its page again.
- **Cache** (on at first): the code that swf2es made of a SWF's scripts is
  kept, up to 64 MB, so that a large app starts sooner on your next visit.
  Clear lets go of it. None is kept where Chrome blocks third-party cookies.
- **Connections**, as in the popup.
- **Reset** has every switch as it was at first and takes every site off the
  lists. Saves, the cache and your answers about servers stay.

Sharp Bitmaps, Drawing into bitmaps and what is played hold for pages you load
from then on.

## Connections

Some Flash apps talk to a server of their own (`Socket`, `XMLSocket`), which a
browser cannot reach for them. A [small relay](../relay/README.md) on your
computer does it for the extension. **Connections** in the popup tells
whether it runs and how many are open, and has the command that starts it, with
this copy's id in it, to run in a checkout:

```sh
pnpm --filter @swf2es/relay start --extension <id>
```

The first time an app wants to reach a server, you are asked in the bubble at
the extension's button. If that closes, the app goes on waiting: press Answer over
it, or the button, which has a mark. The answer
holds for all Flash on that site whose files come from the same places, and for
every port of that server. For an app with many servers, or with addresses that
change, tick **Allow any server for this app**: it then reaches every public
one unasked, except those you block by name. The popup lists each answer, to be
forgotten. A server on your own network is reached only if you name it to the
relay too: `--allow <host>`, which then reaches no other but those you name, and
you are always asked about it by itself.

## Install

It is in no store yet. From a checkout:

```sh
pnpm install && pnpm build
pnpm --filter @swf2es/extension build
```

Then open `chrome://extensions`, turn on Developer mode, choose Load
unpacked, and pick `apps/extension/dist/extension`. After building again,
reload the extension there.

## What does not work yet

- The page and the SWF cannot call each other (`ExternalInterface`).
- `SecureSocket`, and a relay at another address than the popup's.
- The camera and the microphone, which the player's frame is not given.
- A SWF on another machine of a local network than the page's own.
- SWFs of two sites in one movie, where the first has saves or data of yours
  from its site, which has no policy file for the other: the second is not
  loaded ([why](../../docs/architecture/extension.md#swfs-of-two-sites)).
- Firefox.

## Develop

```sh
pnpm --filter @swf2es/extension dev     # then load dist/extension unpacked, once
pnpm --filter ./tests/extension test    # build, then play the test pages in Chrome
node tests/extension/run.ts sites       # one group of them, once built
node tests/extension/server.ts [movie.swf]   # the test pages, to look at yourself
```

`dev` builds `dist/extension` again as its sources change, the same as
`build` does: there is no development build with looser settings. Reload the
extension at `chrome://extensions` and then the page to see a change. The
player is the browser build of `packages/swf2es`, copied when the build
starts and when that changes: `pnpm build` makes it.

| | |
| --- | --- |
| `src/content` | finds Flash, puts the frame in its place, and fetches the page's own files for it |
| `src/player` | in the frame: the player, sandboxed, and what stands around it, which loads, saves and has sockets for it, and keeps the compiled code |
| `src/background` | loads from other sites, has sockets relayed, keeps the saves, registers the page scripts |
| `src/page` | among the page's scripts: notes what Ruffle is asked to play |
| `src/popup` | the popup, and what asks about a server in its place |
| `src/settings` | the settings page |
| `static` | copied as it is: the manifest, the icon, the pages and their styles |
| `build.ts` | puts it all together, with the browser build, by Rspack |

How it holds together, and what each part may be trusted with, is in
[docs/architecture/extension.md](../../docs/architecture/extension.md).

## Releasing

Nothing packs or publishes it yet: a release is a zip of `dist/extension`.
An extension's storage, what SWFs saved in it, goes with its id, and so does
the relay's `--extension`: an unpacked copy's comes from its folder's path, and
the Chrome Web Store gives an item one of its own.
