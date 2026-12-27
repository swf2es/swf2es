#!/usr/bin/env node
import { parseArgs } from "node:util";
import { PORT, startRelay } from "./relay.ts";

const HELP = `swf2es-relay: lets online Flash games in the swf2es extension reach their servers.

  --extension <id>   answer this extension; chrome://extensions shows its id
  --allow <host>     reach only this server, or "*.example.com"; repeat for more
  --port <port>      listen here instead of ${PORT}
  --token <secret>   ask for ?token=<secret> after the address
  --help             show this`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function options() {
  try {
    return parseArgs({
      options: {
        allow: { type: "string", multiple: true, default: [] },
        extension: { type: "string", multiple: true, default: [] },
        port: { type: "string", default: String(PORT) },
        token: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    }).values;
  } catch (error) {
    return fail(`${(error as Error).message}\n\n${HELP}`);
  }
}

const values = options();
if (values.help) {
  console.log(HELP);
  process.exit();
}

const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  fail(`"${values.port}" is not a port`);
}

if (values.extension.length === 0) {
  fail(`Which extension is it for? Give its id with --extension.\n\n${HELP}`);
}

const noId = values.extension.find((id) => !/^[a-p]{32}$/.test(id));
if (noId !== undefined) {
  fail(`"${noId}" is not an extension's id: 32 letters from a to p`);
}

const { server } = startRelay({
  port,
  allow: values.allow,
  extensions: values.extension,
  token: values.token,
});

server.on("listening", () => {
  console.log("Ready. Leave this running while you play; Ctrl+C stops it.");
  if (port !== PORT || values.token) {
    const token = values.token ? "?token=<your token>" : "";
    console.log(`In the extension, set the relay to ws://localhost:${port}/{host}/{port}${token}`);
  }
});

server.on("error", (error: NodeJS.ErrnoException) => {
  fail(
    error.code === "EADDRINUSE"
      ? `Port ${port} is taken. Is the relay running already?`
      : `Could not start: ${error.message}`,
  );
});
