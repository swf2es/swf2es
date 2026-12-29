// Test pages with Flash in the forms sites have it, for run.ts, or to look at with the extension:
//   node tests/extension/server.ts [movie.swf]
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { detection } from "../web/detection.ts";
import {
  child,
  counter,
  counter3,
  hoarder,
  keeper,
  loader,
  main,
  opener,
  poster,
  postOpener,
  reader,
  saver,
  socket,
  sound,
  teller,
  unflushed,
} from "./movies.ts";
import { ruffleScript } from "./ruffle.ts";

/** A folder with a self-hosted build of Ruffle's, in place of ours (ruffle.ts). */
const RUFFLE = process.env.SWF2ES_RUFFLE;
const FLASH = "application/x-shockwave-flash";
const embed = (src: string, more = "") =>
  `<embed type="${FLASH}" src="${src}" width="400" height="300" ${more}>`;

/** A page's body, and its Content-Security-Policy if it has one. */
type Page = [body: string, policy?: string];

export interface Seen {
  path: string;
  query: string;
  host: string;
  method: string;
  cookie: string;
  body: string;
  /** Whether the browser broke off the answer. */
  isCutOff: boolean;
}

/** A public address, which this machine answers for in the tests. */
export const ADDRESS = "1.1.1.1";

/** Other sites: one whose policy file grants page.test, one with none, and one on a local address. */
export const sites = (port: number) => ({
  page: `http://page.test:${port}`,
  granting: `http://granting.test:${port + 1}`,
  address: `http://${ADDRESS}:${port + 1}`,
  closed: `http://closed.test:${port + 1}`,
  local: `http://local.test:${port + 2}`,
});
const read = (movie: string, vars: string): Page => [
  embed(movie, `flashvars="vars=${encodeURIComponent(vars)}"`),
];

const loads = (child: string): Page => [
  embed("/media/loader.swf", `flashvars="child=${encodeURIComponent(child)}"`),
];

const keeps = (first: string, child: string): Page => [
  embed("/media/keeper.swf", `flashvars="first=${first}&amp;child=${encodeURIComponent(child)}"`),
];

const counts = (movie: string, child = "", isLate = false): Page => [
  embed(movie, `flashvars="late=${isLate}&amp;child=${encodeURIComponent(child)}"`),
];

const pages = ({
  page,
  granting,
  address,
  closed,
  local,
}: ReturnType<typeof sites>): Record<string, Page> => ({
  embed: [embed("/media/movie.swf", 'id="movie"')],
  object: [
    `<object classid="clsid:D27CDB6E-AE6D-11cf-96B8-444553540000" width="400" height="300">
      <param name="movie" value="/media/movie.swf"><param name="base" value=".">
      ${embed("/media/movie.swf")}</object>`,
  ],
  // The page's own bytes, and the same in a frame whose sandbox takes the site's origin away.
  blob: [
    `<script>
      fetch("/cors/movie.swf").then((response) => response.blob()).then((movie) => {
        const tag = document.createElement("embed");
        tag.type = "${FLASH}";
        tag.src = URL.createObjectURL(movie);
        tag.width = 400;
        tag.height = 300;
        document.body.append(tag);
      });
    </script>`,
  ],
  "blob-sandboxed": [`<iframe sandbox="allow-scripts" src="/blob"></iframe>`],
  strict: [
    embed("/media/movie.swf"),
    "default-src 'self'; script-src 'self'; object-src 'none'; frame-src 'none'",
  ],
  strictest: [embed("/media/movie.swf"), "default-src 'none'; frame-ancestors 'none'"],
  late: [
    `<script>setTimeout(() => {
      const tag = document.createElement("embed");
      tag.type = "${FLASH}"; tag.src = "/media/movie.swf"; tag.width = 400; tag.height = 300;
      document.body.append(tag);
      setTimeout(() => { tag.width = 320; }, 300);
    }, 300)</script>`,
  ],
  detect: [
    `<script>${detection}
      document.write(flashVersion()[0] ? '${embed("/media/movie.swf")}' : "no Flash")</script>`,
  ],
  framed: [`${embed("/media/movie.swf")}<iframe src="${closed}/embed"></iframe>`],
  // It takes its own origin away, and with it what its frames are told of it.
  "framed-hidden": [`<iframe src="${closed}/embed"></iframe>`, "sandbox allow-scripts"],
  transparent: [
    `<style>:root { color-scheme: dark; background: #008000; }</style>
    ${embed("/media/movie.swf", 'wmode="transparent"')}`,
  ],
  missing: [embed("/media/missing.swf")],
  // One that never comes to its end.
  loading: [embed("/slow/endless")],
  "loading-transparent": [embed("/slow/endless", 'wmode="transparent"')],
  // Every attribute the player takes, none of them as it is by itself.
  attributes: [
    embed(
      "/media/movie.swf",
      `flashvars="a=1&amp;b=2" wmode="opaque" scale="noborder" salign="tl" base="/media/"
      allowscriptaccess="always" allownetworking="all" allowcapture="true" allowfullscreen="true"
      allowfullscreeninteractive="true" quality="low" bgcolor="#123456" menu="false"`,
    ),
  ],
  keys: [`<p><input id="before"></p>${embed("/media/movie.swf", 'id="movie"')}`],
  full: [embed("/media/movie.swf", 'flashvars="act=full" allowfullscreen="true"')],
  "full-interactive": [embed("/media/movie.swf", 'allowfullscreeninteractive="TRUE"')],
  copy: [embed("/media/movie.swf", 'flashvars="act=copy"')],
  sound: [embed("/media/sound.swf")],
  hoarder: [embed("/media/hoarder.swf")],
  unflushed: [embed("/media/unflushed.swf")],
  saver: [embed("/media/saver.swf")],
  "networking-all": [embed("/media/opener.swf", 'allownetworking="all"')],
  "opens-post": [embed("/media/post-opener.swf")],
  "networking-internal": [embed("/media/opener.swf", 'allowNetworking="internal"')],
  "networking-none": [
    `<object type="${FLASH}" data="/media/opener.swf" width="400" height="300">
      <param name="allowNetworking" value="none"></object>`,
  ],
  "other-site": [embed(`${closed}/media/movie.swf`)],
  "other-site-cors": [embed(`${local}/cors/movie.swf`)],
  "other-site-local": [embed(`${local}/media/movie.swf`)],
  "read-own": read("/media/reader.swf", "/vars.txt"),
  "read-own-redirected": read("/media/reader.swf", "/to-closed"),
  "read-granted": read("/media/reader.swf", `${granting}/vars.txt`),
  "read-address": read("/media/reader.swf", `${address}/vars.txt`),
  "read-closed": read("/media/reader.swf", `${closed}/vars.txt`),
  "read-redirected": read("/media/reader.swf", `${granting}/to-closed`),
  "read-redirected-local": read("/media/reader.swf", `${granting}/to-local`),
  "read-local": read("/media/reader.swf", `${local}/vars.txt`),
  "read-endless": read("/media/reader.swf", "/slow/endless"),
  // One the site serves to be downloaded, as it does its visitors' uploads.
  download: [embed("/download/movie.swf")],
  "read-own-download": read("/download/reader.swf", "/vars.txt"),
  "read-own-download-child": loads(
    `/download/reader.swf?vars=${encodeURIComponent(`${page}/vars.txt`)}`,
  ),
  // Bytes of a SWF that the site serves as something else, as one of its endpoints may a visitor's:
  // the page's movie, a SWF its movie loads, and the movie of another site.
  "read-own-json": read("/json/reader.swf", "/vars.txt"),
  "read-own-json-child": loads(`/json/reader.swf?vars=${encodeURIComponent(`${page}/vars.txt`)}`),
  "read-its-own-json": read(`${closed}/json/reader.swf`, `${closed}/vars.txt`),
  // The page's movie, which reads its save or its site's data, and one of another site's beside it.
  ...Object.fromEntries(
    ["save", "data", "child"].flatMap((first) => [
      [`keeps-${first}`, keeps(first, `${closed}/media/teller.swf?to=${closed}/told.swf`)],
      // On granting.test, whose policy file lets page.test read it.
      [`keeps-${first}-granted`, keeps(first, `${page}/media/teller.swf?to=${page}/told.swf`)],
    ]),
  ),
  // Movies of the page's that count their plays, by themselves and with a log-in helper of another
  // site, which comes before the movie counts or after; and one of nobody's.
  ...Object.fromEntries(
    ["counter", "counter3"].flatMap((name) => [
      [name, counts(`/media/${name}.swf`)],
      [`${name}-other`, counts(`/media/other/${name}.swf`)],
      [`${name}-helped`, counts(`/media/${name}.swf`, `${closed}/media/child.swf`)],
      [`${name}-helped-late`, counts(`/media/${name}.swf`, `${closed}/media/child.swf`, true)],
      [`${name}-nobodys`, counts(`/download/${name}.swf`)],
    ]),
  ),
  "keeps-alone": keeps("save", "/media/child.swf"),
  // A movie of another site is that site's, wherever it is shown.
  "read-page": read(`${closed}/media/reader.swf`, `/vars.txt`),
  "read-granted-foreign": read(`${closed}/media/reader.swf`, `${granting}/vars.txt`),
  "read-its-own": read(`${closed}/media/reader.swf`, `${closed}/vars.txt`),
  // The same in a frame of the site it is of, as portals have theirs.
  "framed-reading": [`<iframe src="${closed}/read-granted"></iframe>`],
  // SWFs the page's own movie loads: one of the page's site, one of another.
  "read-own-child": loads(`/media/reader.swf?vars=${encodeURIComponent(`${page}/vars.txt`)}`),
  "read-other-child": loads(
    `${closed}/media/reader.swf?vars=${encodeURIComponent(`${page}/vars.txt`)}`,
  ),
  "post-redirected": [
    embed(
      "/media/poster.swf",
      `flashvars="vars=${encodeURIComponent(`${granting}/again-closed`)}"`,
    ),
  ],
  "movie-redirected": [embed(`${granting}/movie-closed`)],
  // Its query is the FlashVars.
  socket: [
    `<script>document.write('${embed("/media/socket.swf", 'flashvars="VARS"')}'
      .replace("VARS", location.search.slice(1)))</script>`,
  ],
  "socket-sandboxed": [
    `<iframe sandbox="allow-scripts" src="/socket?host=server.test&amp;port=8340&amp;say=ping"></iframe>`,
  ],
  // A page that lies in wait for the player's channel, by the frame's old name and by its element.
  hostile: [
    `<script>
      window.caught = [];
      const seize = (element) => {
        try {
          const frame = element.attachInternals().shadowRoot?.querySelector("iframe");
          if (frame) { caught.push("frame"); frame.src = "/none"; }
        } catch {}
      };
      customElements.define("swf2es-frame", class extends HTMLElement { connectedCallback() { seize(this); } });
      new MutationObserver((all) => all.forEach((m) => m.addedNodes.forEach((n) => {
        if (n.attachInternals) seize(n);
        if (n.shadowRoot) caught.push("root");
      }))).observe(document, { childList: true, subtree: true });
      setInterval(() => { if (window.length) caught.push("window"); }, 50);
    </script>${embed("/media/movie.swf")}`,
  ],
  "ruffle-tag": [`<script src="/ruffle/ruffle.js"></script>${embed("/media/movie.swf")}`],
  "ruffle-object": [
    `<script src="/ruffle/ruffle.js"></script>
    <object type="${FLASH}" data="/media/movie.swf" width="400" height="300">
      <param name="base" value="."><param name="FlashVars" value="a=1">
      ${embed("/media/movie.swf")}<p>No Flash.</p></object>`,
  ],
  "ruffle-activex": [
    `<script src="/ruffle/ruffle.js"></script>
    <object classid="clsid:D27CDB6E-AE6D-11cf-96B8-444553540000" width="400" height="300">
      <param name="movie" value="/media/movie.swf">${embed("/media/movie.swf")}</object>`,
  ],
  // The site's rules name Ruffle's tag, and lay it over a cover.
  "ruffle-styled": [
    `<style>#box { position: relative; width: 400px; height: 300px; }
      #cover { position: absolute; inset: 0; background: #000; z-index: 1; }
      ruffle-embed { position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: 2; }</style>
    <script src="/ruffle/ruffle.js"></script>
    <div id="box"><div id="cover"></div>${embed("/media/movie.swf").replace(/ (width|height)="\d+"/g, "")}</div>`,
  ],
  "ruffle-api": [
    `<script src="/ruffle/ruffle.js"></script><div id="box" style="width:400px;height:300px"></div><script>
      const player = window.RufflePlayer.newest().createPlayer();
      player.style.width = "100%"; player.style.height = "100%";
      box.append(player);
      player.load({ url: "/media/movie.swf", parameters: { a: "1" } });
    </script>`,
  ],
  "ruffle-api-v1": [
    `<script src="/ruffle/ruffle.js"></script><script>
      const player = window.RufflePlayer.newest().createPlayer();
      player.style.width = "400px"; player.style.height = "300px";
      document.body.append(player);
      player.ruffle().load("/media/movie.swf");
    </script>`,
  ],
  "ruffle-networking": [
    `<script src="/ruffle/ruffle.js"></script><script>
      const player = window.RufflePlayer.newest().createPlayer();
      document.body.append(player);
      player.load({ url: "/media/opener.swf", allowNetworking: "none" });
    </script>`,
  ],
  none: ["<p>No Flash here.</p>"],
  "no-referrer": [`<meta name="referrer" content="no-referrer"><p>No Flash here.</p>`],
});

/**
 * Serves the pages on `port`, and the same files as other sites on the next two, the last of which
 * the tests leave at a local address; `seen` is told each request.
 */
export function serve(
  port: number,
  {
    movie = main,
    compiledFor,
    seen = () => {},
  }: {
    movie?: Buffer;
    /** The group that asks for the SWFs that ASC compiles, which takes its container. */
    compiledFor?: string;
    seen?: (request: Seen) => void;
  } = {},
): () => void {
  const all = pages(sites(port));
  const movies: Record<string, Buffer> = {
    "media/reader.swf": reader,
    "media/loader.swf": loader,
    "media/keeper.swf": keeper,
    "media/counter.swf": counter,
    ...(compiledFor && { "media/counter3.swf": counter3(compiledFor) }),
    "media/teller.swf": teller,
    "media/socket.swf": socket,
    "media/sound.swf": sound,
    "media/hoarder.swf": hoarder,
    "media/unflushed.swf": unflushed,
    "media/saver.swf": saver,
    "media/poster.swf": poster,
    "media/opener.swf": opener,
    "media/post-opener.swf": postOpener,
  };
  /** Tells of a request, whose body comes a little later. */
  const see = (request: IncomingMessage): Seen => {
    const { pathname, search } = new URL(request.url ?? "", "http://localhost");
    const told: Seen = {
      path: pathname,
      query: search,
      host: (request.headers.host ?? "").replace(/:.*/, ""),
      method: request.method ?? "",
      cookie: request.headers.cookie ?? "",
      body: "",
      isCutOff: false,
    };
    request.on("data", (part) => {
      told.body += part;
    });
    seen(told);
    return told;
  };
  /** Sends slow/vars.txt, which waits until slow/release is asked for. */
  let release = () => {};
  const listener = (request: IncomingMessage, response: ServerResponse) => {
    const told = see(request);
    const { path: pathname, host } = told;
    response.on("close", () => {
      told.isCutOff = !response.writableFinished;
    });
    const name = pathname.slice(1);
    const send = (type: string, body: string | Buffer, headers: Record<string, string> = {}) => {
      response.writeHead(200, { "content-type": type, ...headers });
      response.end(body);
    };
    const download = { "content-disposition": 'attachment; filename="a.swf"' };
    const counting = /^(media\/other|download)\/(counter3?\.swf)$/.exec(name);
    if (counting) {
      send(FLASH, movies[`media/${counting[2]}`], counting[1] === "download" ? download : {});
    } else if (name === "download/reader.swf" || name === "download/movie.swf") {
      send(FLASH, name.endsWith("/movie.swf") ? movie : reader, download);
    } else if (name === "json/reader.swf") {
      send("application/json", reader, { "x-content-type-options": "nosniff" });
    } else if (pathname.endsWith("/movie.swf") || pathname.endsWith("/child.swf")) {
      const cors: Record<string, string> = pathname.startsWith("/cors/")
        ? { "access-control-allow-origin": "*" }
        : {};
      send(FLASH, pathname.endsWith("/movie.swf") ? movie : child, cors);
    } else if (Object.hasOwn(movies, name)) {
      send(FLASH, movies[name]);
    } else if (name === "again-closed" || name === "movie-closed") {
      const to = name === "again-closed" ? "/vars.txt" : "/media/movie.swf";
      response.writeHead(307, { location: sites(port).closed + to }).end();
    } else if (name === "endless") {
      response.writeHead(200, { "access-control-allow-origin": "*" });
      const more = Buffer.alloc(4 * 1024 * 1024);
      const go = () => {
        while (!response.destroyed && response.write(more)) {}
      };
      response.on("drain", go);
      go();
    } else if (name === "slow/endless") {
      response.writeHead(200).write("ok=");
    } else if (name === "slow/vars.txt") {
      release = () => send("text/plain", "ok=1");
    } else if (name === "slow/release") {
      release();
      response.writeHead(204).end();
    } else if (name === "vars.txt") {
      send("text/plain", "next=/got.swf&ok=1");
    } else if (name === "got.swf" || name === "told.swf") {
      send(FLASH, child);
    } else if (name === "to-closed" || name === "to-local") {
      response
        .writeHead(302, {
          location: `${name === "to-local" ? sites(port).local : sites(port).closed}/vars.txt`,
        })
        .end();
    } else if (name === "open/policy.xml") {
      send(
        "text/xml",
        '<cross-domain-policy><allow-access-from domain="*"/></cross-domain-policy>',
      );
    } else if (name === "open/vars.txt" || name === "private/vars.txt") {
      send("text/plain", "ok=1");
    } else if (name === "open/to-private") {
      response.writeHead(302, { location: "/private/vars.txt" }).end();
    } else if (name === "crossdomain.xml" && host === "closed.test") {
      // Grants nothing itself, and lets other files of the site.
      send(
        "text/xml",
        '<cross-domain-policy><site-control permitted-cross-domain-policies="all"/></cross-domain-policy>',
      );
    } else if (
      name === "crossdomain.xml" &&
      ["granting.test", ADDRESS, "local.test"].includes(host)
    ) {
      const domain = host === "local.test" ? "*" : "page.test";
      send(
        "text/xml",
        `<cross-domain-policy><allow-access-from domain="${domain}"/></cross-domain-policy>`,
      );
    } else if (name === "ruffle/ruffle.js" && !RUFFLE) {
      send("text/javascript", ruffleScript);
    } else if (RUFFLE && /^ruffle\/[\w.-]+$/.test(name)) {
      try {
        send(
          name.endsWith(".wasm") ? "application/wasm" : "text/javascript",
          readFileSync(join(RUFFLE, name.slice(7))),
        );
      } catch {
        response.writeHead(404).end();
      }
    } else if (Object.hasOwn(all, name)) {
      const [body, policy] = all[name];
      send("text/html; charset=utf-8", `<!doctype html><title>${name}</title><body>${body}`, {
        "set-cookie": "session=secret; Path=/",
        ...(policy && { "content-security-policy": policy }),
      });
    } else if (name === "") {
      send(
        "text/html; charset=utf-8",
        Object.keys(all)
          .map((p) => `<p><a href="/${p}">${p}</a>`)
          .join(""),
      );
    } else {
      response.writeHead(404).end();
    }
  };
  const servers = [port, port + 1, port + 2].map((port) =>
    createServer(listener)
      // A WebSocket's, which no page here is to open.
      .on("upgrade", (request, socket) => {
        see(request);
        socket.destroy();
      })
      .listen(port),
  );
  return () => {
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  serve(8200, file ? { movie: readFileSync(file) } : {});
  // The pages of other sites need *.test to name this machine, which Chrome then treats as local.
  console.log("http://localhost:8200/");
}
