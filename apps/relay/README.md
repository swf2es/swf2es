# @swf2es/relay

Online Flash games talk to their servers over TCP, which a browser cannot
open. This small relay runs on the player's own computer and does it for
the swf2es browser extension: one WebSocket is one TCP connection.

```sh
pnpm install
pnpm --filter @swf2es/relay start
```

Leave it running while you play. It needs Node 22.18 or later and no build:
node runs its TypeScript as it is. The extension finds it at
`127.0.0.1:8390` by itself, with nothing to set up, and asks before a game
reaches a server it has not reached before.

It is not on npm yet. `package.json` is private, and its `bin`,
`swf2es-relay`, is there for when it is; see [Publishing](#publishing).

## Options

They go after the command, as in
`pnpm --filter @swf2es/relay start --allow "*.example.com"`.

| Option | |
| --- | --- |
| `--allow <host>` | Reach only this server, or `*.example.com` for a name and all under it. Repeat it for more. A server on the local network must be named so, in full. |
| `--port <port>` | Listen on another port. The extension then needs `ws://localhost:<port>/{host}/{port}` as its relay. |
| `--extension <id>` | Answer this extension too, such as a build with another id. |
| `--token <secret>` | Ask for `?token=<secret>` at the end of the address. |

## Protocol

- `ws://127.0.0.1:8390/<host>/<port>` connects to that server. The WebSocket
  opens once the TCP connection has, and a refusal is an HTTP status: 400
  for an address that is none, 403 for one it may not reach, 502 for a
  server that did not answer, 503 for too many connections (256).
- Binary messages are the bytes, in both directions. Their boundaries mean
  nothing, as TCP has none. Either side closing closes the other.
- `GET /` answers `{"relay":"swf2es"}`, by which the extension knows it from
  another program on that port.

This is what `webSocketSocketHost` (`@swf2es/player-hosts/websocket`)
speaks, so a player of your own can use such a relay as well.

## What keeps it from being an open proxy

Any web page, and any other extension, may open a WebSocket to `localhost`.
A relay that answered them would let them reach whatever this computer can.

- **It listens on 127.0.0.1**, so nothing else on the network reaches it.
- **It answers one origin**, `chrome-extension://<the extension's id>`.
  Browsers set `Origin` themselves; a page cannot forge it. Another program
  on the computer can, but such a program can open TCP connections anyway.
  The id is `EXTENSION` in `src/relay.ts` and follows from `key` in the
  extension's manifest: the two must agree.
- **It does not reach local addresses**, so that a game cannot probe a
  router. It resolves the name itself, judges the address and connects to
  that very address, so a name cannot give another one in between.
  `--allow` with a full name lifts this for that name; a pattern does not,
  since whoever owns a domain decides where its names point.
- **The extension asks its user** about each server, once for each game.

What a game sends passes through as it is, passwords too, and is not logged.
The log has the host and port of each connection, and why one was refused.

## Tests

```sh
pnpm --filter ./tests/relay test
```

They need `@swf2es/player-hosts` built (`pnpm build`), to hold the relay's
idea of a local address to the one the other apps use. The relay does not
import that package: it brings the player with it, some 7 MB, for one
function.

## Publishing

For `npx` to run it: remove `private`, add it to `PUBLIC_APPS` in
`tools/notices.ts`, and give `package.json` the `files`, `repository` and
version the desktop app's has. `src/cli.ts` compiles to `dist/cli.js`, which
`bin` names. Then the extension's popup (`apps/extension`) can say `npx`
instead of the command above.
