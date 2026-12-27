# @swf2es/relay

Online Flash games talk to their servers over TCP, which a browser cannot
open. This small relay runs on the player's own computer and does it for
the swf2es browser extension: one WebSocket is one TCP connection.

After `pnpm install` and `pnpm build`, with the id that `chrome://extensions`
shows for the extension:

```sh
pnpm --filter @swf2es/relay start --extension <id>
```

Leave it running while you play. It listens on `127.0.0.1:8390`.

`pnpm --filter @swf2es/relay build` makes one file of it, `dist/cli.js`, some
50 KB, which `node dist/cli.js` (22.18 or later) runs anywhere, with nothing
installed. It is not on npm yet: `package.json` is private.

## Options

| Option | |
| --- | --- |
| `--extension <id>` | Answer this extension; needed once, and may be repeated. |
| `--allow <host>` | Reach only this server, or `*.example.com` for a name and all under it. Repeat it for more. A server on the local network must be named so, in full. |
| `--port <port>` | Listen on another port, for another extension: swf2es's looks on 8390 alone. |
| `--token <secret>` | Ask for `?token=<secret>` at the end of the address, which swf2es's extension does not give. |

## Protocol

- `ws://127.0.0.1:8390/<host>/<port>` connects to that server. The WebSocket
  opens once the TCP connection has, and a refusal is an HTTP status: 400
  for an address that is none, 403 for one it may not reach, 502 for a
  server that did not answer, 503 for too many connections (256).
- Binary messages are the bytes, in both directions. Their boundaries mean
  nothing, as TCP has none. Either side closing closes the other, which
  still gets what was sent before.
- `GET /` answers `{"relay":"swf2es","extensions":[...],"allow":[...]}`, by
  which the extension knows it from another program on that port, whether it
  is the one it answers, and which servers were named to it. No web page may
  read that.

This is what `webSocketSocketHost` (`@swf2es/player-hosts/websocket`)
speaks, so a player of your own can use such a relay as well.

## What keeps it from being an open proxy

Any web page, and any other extension, may open a WebSocket to `localhost`.
A relay that answered them would let them reach whatever this computer can.

- **It listens on 127.0.0.1**, so nothing else on the network reaches it.
- **It answers the extensions it was told of**, by their origin,
  `chrome-extension://<id>`. Browsers set `Origin` themselves; a page cannot
  forge it. Another program on the computer can, but such a program can open
  TCP connections anyway. An unpacked extension's id follows from its folder,
  so there is none to go by until the extension is in a store.
- **It does not reach local addresses**, so that a game cannot probe a
  router: by `@swf2es/player-hosts/addresses`, as the desktop app and the
  extension have it. It resolves the name itself, judges the address and
  connects to that very address, so a name cannot give another one in between.
  `--allow` with a full name lifts this for that name; a pattern does not,
  since whoever owns a domain decides where its names point.
- **The extension asks its user** about each server, once for each game.

What a game sends passes through as it is, passwords too, and is not logged.
The log has the host and port of each connection, and why one was refused.

## Tests

```sh
pnpm --filter ./tests/relay test
```

They need `@swf2es/player-hosts` built (`pnpm build`), and build the relay.

## Publishing

For `npx` to run it: remove `private`, add it to `PUBLIC_APPS` in
`tools/notices.ts`, and give `package.json` the `files`, `repository` and
version the desktop app's has. `bin` names `dist/cli.js`, which has all it
needs in it, so its dependencies become `devDependencies`, and ws's licence
goes beside it.
