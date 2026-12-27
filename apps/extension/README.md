# @swf2es/extension

A Chrome extension that plays the Flash on websites with swf2es. Chrome 142
or later.

Its popup has two switches:

- **Replace Flash objects** (on at first) plays a page's own `<object>` and
  `<embed>` tags, those its scripts add later too. Pages that look for the
  Flash plug-in find it.
- **Replace Ruffle** (off at first) takes over the players that a site's own
  Ruffle, or Ruffle's extension, makes, from tags or by `player.load()`.

With the first on, a site's Flash tags are played by swf2es even where the
site has Ruffle, which leaves them alone once it finds a Flash plug-in. A
change applies to pages loaded after it. Games save as they did in Flash.

## Install

It is in no store yet. From a checkout:

```sh
pnpm install && pnpm build
pnpm --filter @swf2es/extension build
```

Then open `chrome://extensions`, turn on Developer mode, choose Load
unpacked, and pick `apps/extension/dist/extension`. After building again,
reload the extension there.

## Online games

Online games talk to their servers over TCP, which a browser cannot open, so
they need a small relay beside it. The one the extension looks for is
`apps/relay`; run it on the same computer and leave it open while you play:

```sh
pnpm --filter @swf2es/relay start
```

There is nothing to set up. The popup, under Online games, says whether the
relay runs. The first time a game wants a server, a window asks you; the
answer is remembered for that game and server, and the popup lists the
answers and forgets them.

To use another relay, name it in the popup under Use another relay:

- `{host}` and `{port}` in its address become the game server's:
  `wss://relay.example/{host}/{port}`. It speaks as
  [`webSocketSocketHost`](../../docs/guide.md#tcp-over-websocket-relays)
  expects: a WebSocket for a connection, binary messages for its bytes.
- One game can have a relay of its own, one a line:
  `*.game.example wss://other.example/{host}/{port}`.
- It must be `wss://`, or `ws://` on your own computer or network.
- A game server on your local network needs a line that names it.
- **Whoever runs a relay sees what the game sends**, passwords too.

## What does not work yet

- The page and the SWF cannot call each other (`ExternalInterface`).
- `SecureSocket` (TLS sockets).
- Full screen, sound and the keyboard are the player's own and have no test
  here.
- Firefox, and a switch for a single site.

## Develop

```sh
pnpm --filter @swf2es/extension dev     # then load dist/extension unpacked, once
pnpm --filter ./tests/extension test    # build, then play the test pages in Chrome
node tests/extension/run.ts sockets     # one group of them, once built
node tests/extension/server.ts [movie.swf]   # the test pages, to look at yourself
```

With `dev` running, the popup, the content script and the background worker
update as you save (Vite, with CRXJS). `static/`, `src/player` and
`src/page` are gathered when it starts: restart it after a change there. The
dev server is on port 5188.

| | |
| --- | --- |
| `src/content` | finds Flash, puts the frame in its place, loads and saves for it |
| `src/player` | in the sandboxed frame: the player and nothing else |
| `src/background` | loads from other sites, opens sockets, registers the page scripts |
| `src/page` | among the page's scripts: notes what Ruffle is asked to play |
| `src/popup`, `src/prompt` | the popup, and the window that asks about a server |
| `prepare.ts` | gathers what Vite serves as plain files, the browser build among it |

How it holds together, and what each part may be trusted with, is in
[docs/architecture/extension.md](../../docs/architecture/extension.md).

## Releasing

Nothing packs or publishes it yet: a release is a zip of `dist/extension`.
`key` in `manifest.config.ts` gives every unpacked copy one id, which the
relay answers alone (`EXTENSION` in `apps/relay/src/relay.ts`). The Chrome
Web Store gives an item an id of its own: put that item's public key, from
its dashboard, in `key`, and its id in `EXTENSION`, before people save
games, since an extension's storage goes with its id. No private key for
the present `key` was kept.
