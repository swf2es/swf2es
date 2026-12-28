# @swf2es/relay

Some Flash apps talk to a server of their own over TCP, which a browser cannot
open. This small relay runs on the user's own computer and does it for the
swf2es browser extension: one WebSocket is one TCP connection.

After `pnpm install` and `pnpm build`, with the id that `chrome://extensions`
shows for the extension:

```sh
pnpm --filter @swf2es/relay start --extension <id>
```

Leave it running while you use them. It listens on `127.0.0.1:8390`.

`pnpm --filter @swf2es/relay build` makes one file of it, `dist/cli.js`, some
50 KB, which `node dist/cli.js` (22.18 or later) runs anywhere, with nothing
installed. It is not on npm yet: `package.json` is private.

## Options

| Option | |
| --- | --- |
| `--extension <id>` | Answer this extension; needed once, and may be repeated. |
| `--allow <host>` | Reach only this server, or `*.example.com` for a name and all under it. Repeat it for more. A server on the local network must be named so, in full. |
| `--port <port>` | Listen on another port, for another extension: swf2es's looks on 8390 alone. |

## Protocol

- `ws://127.0.0.1:8390/<host>/<port>` connects to that server. The WebSocket
  opens once the TCP connection has, and a refusal is an HTTP status: 400
  for an address that is none, 403 for one it may not reach, 502 for a
  server that did not answer, 503 for too many connections (256).
- Binary messages are the bytes, in both directions. Their boundaries mean
  nothing, as TCP has none. Either side closing closes the other, which
  still gets what was sent before.
- `GET /` answers
  `{"relay":"swf2es","extensions":[...],"allow":[...],"open":{"<id>":0}}`, by
  which the extension knows it from another program on that port, whether it
  is the one it answers, which servers were named to it, and how many
  connections are open for each extension. No web page may read that.

This is what `webSocketSocketHost` (`@swf2es/player-hosts/websocket`)
speaks, so a player of your own can use such a relay as well.

## What keeps it from being an open proxy

Any web page, and any other extension, may open a WebSocket to `localhost`.
A relay that answered them would let them reach whatever this computer can.

- **It listens on 127.0.0.1**, so nothing else on the network reaches it.
- **It answers the extensions it was told of**, by their origin,
  `chrome-extension://<id>`. Browsers set `Origin` themselves; a page cannot
  forge it. An unpacked extension's id follows from its folder,
  so there is none to go by until the extension is in a store.
- **It does not reach local addresses**, so that a SWF cannot probe a
  router: by `@swf2es/player-hosts/addresses`, as the desktop app and the
  extension have it. It resolves the name itself, judges the address and
  connects to that very address, so a name cannot give another one in between.
  `--allow` with a full name lifts this for that name; a pattern does not,
  since whoever owns a domain decides where its names point.
- **The extension asks its user** about each server. An answer holds for all
  Flash on one site whose files come from the same places, on every port of
  that server, or of every public one if the user ticks that.

**It trusts the programs on this computer.** An `Origin` tells one browser
extension from another, and is no proof of anything else: a program that runs
here can send any it likes, and use the relay. That gives it nothing it had
not, as it can open TCP connections itself, and local addresses stay refused to
it here too. Do not run the relay where that is not so, as for programs that
are kept from the network and yet reach `127.0.0.1`.

What a SWF sends passes through as it is, passwords too, and is not logged.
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
