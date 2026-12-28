// The SWFs the tests play, in ActionScript 1 but for three. What one does is told by what it then
// asks of the test server.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { as1, square } from "../player/cases/common.ts";
import { compileScripts } from "../player/scripts.ts";
import * as w from "../swf-writer.ts";

/** 200 by 150, blue where nothing is drawn. */
const movie = (source: string, ...tags: Uint8Array[]) =>
  Buffer.from(
    w.swf({
      version: 8,
      width: 200,
      height: 150,
      frameCount: 1,
      tags: [w.backgroundColor(0x0033cc), ...tags, as1(source, 8), w.showFrame(), w.end()],
    }),
  );

const orange = [square(1, 0xff6600, 2000), w.place({ depth: 1, character: 1 })];

/** An orange square on blue that counts its plays in a SharedObject and loads child.swf. */
export const main = movie(
  `var so = SharedObject.getLocal("plays");
  so.data.n = (so.data.n || 0) + 1;
  so.flush();
  loadMovieNum("child.swf", 1);`,
  ...orange,
);

/** The same, but it leaves it to Flash to write the count, and tells it by child.swf?(count). */
export const unflushed = movie(
  `var so = SharedObject.getLocal("plays");
  so.data.n = (so.data.n || 0) + 1;
  loadMovieNum("child.swf?" + so.data.n, 1);`,
  ...orange,
);

/** Loads child.swf?(the count that it had), and counts and saves on three times a second. */
export const saver = movie(
  `var so = SharedObject.getLocal("plays");
  loadMovieNum("child.swf?" + (so.data.n || 0), 1);
  setInterval(function() {
    so.data.n = (so.data.n || 0) + 1;
    so.flush();
  }, 300);`,
  ...orange,
);

export const child = movie("");

/** Saves 100 KB, then 2 MB, which are too much, and loads child.swf?saved=true,false as told. */
export const hoarder = movie(
  `var text = "0123456789";
  while (text.length < 100000) { text += text; }
  var little = SharedObject.getLocal("little");
  little.data.text = text;
  var first = little.flush();
  while (text.length < 2000000) { text += text; }
  var much = SharedObject.getLocal("much");
  much.data.text = text;
  var second = much.flush();
  loadMovieNum("child.swf?saved=" + first + "," + second, 1);`,
  ...orange,
);

/** Plays four seconds of silence at 5.5 kHz as it starts. */
export const sound = movie(
  "",
  ...orange,
  w.defineSound(2, { rate: 0, samples: 22050 }, new Uint8Array(22050).fill(128)),
  w.startSound(2),
);

/** Loads the SWF its FlashVars' `child` names. */
export const loader = movie("loadMovieNum(child, 1);");

/** Loads variables from its FlashVars' `vars`, then the SWF that `next` among them names. */
export const reader = movie(
  `var read = new LoadVars();
  read.onLoad = function(ok) { if (ok && read.next) { loadMovieNum(read.next, 2); } };
  read.load(vars);`,
);

/**
 * Reads what its FlashVars' `first` tells, its "save" or its site's "data", then loads the SWF
 * `child` names. A little after that came, or did not, it reads both, and loads child.swf?data=(what it read)&saved=(what
 * SharedObject.flush() said).
 */
export const keeper = movie(
  `var secret = "";
  var so;
  function reads(then) {
    var got = new LoadVars();
    got.onLoad = function(ok) { _level0.secret += ok ? got.ok : ""; then(ok); };
    got.load("/vars.txt");
  }
  function save() {
    so = SharedObject.getLocal("kept");
    _level0.secret += so.data.n;
    so.data.n = (so.data.n || 0) + 1;
    return so.flush();
  }
  var settled = false;
  function next() {
    var loader = new MovieClipLoader();
    loader.addListener({
      onLoadInit: function() { _level0.settled = true; },
      onLoadError: function() { _level0.settled = true; }
    });
    loader.loadClip(child, 1);
  }
  if (first == "save") { save(); next(); }
  if (first == "data") { reads(next); }
  if (first == "child") { next(); }
  var waited = 0;
  onEnterFrame = function() {
    if (settled) { waited = waited + 1; }
    if (waited == 30) {
      settled = false;
      waited = 0;
      reads(function(ok) { loadMovieNum("child.swf?data=" + ok + "&saved=" + save(), 2); });
    }
  };`,
  ...orange,
);

/** Tells what the keeper it was loaded by has read, by loading told.swf?(that) from its own site. */
export const teller = movie(`loadMovieNum(to + "?" + _level0.secret, 3);`);

/**
 * Counts its plays in a SharedObject that all of its site's movies may have, and then loads the SWF
 * its FlashVars' `child` names, if any; or the other way round where `late` is not told. At last it
 * loads child.swf?(what it had, whether flush() wrote it, what another getLocal has, whether the
 * SWF came).
 */
export const counter = movie(
  `var had;
  var said;
  var came = false;
  function count() {
    var so = SharedObject.getLocal("plays", "/");
    had = so.data.n || 0;
    so.data.n = had + 1;
    said = so.flush();
  }
  function help() {
    if (child) {
      var loader = new MovieClipLoader();
      waiting = true;
      loader.addListener({
        onLoadInit: function() { _level0.came = true; _level0.waiting = false; },
        onLoadError: function() { _level0.waiting = false; }
      });
      loader.loadClip(child, 1);
    }
  }
  var waiting = false;
  var step = 0;
  function next() {
    if (waiting) { return; }
    step = step + 1;
    if (step == 3) {
      clearInterval(timer);
      var again = SharedObject.getLocal("plays", "/").data.n;
      loadMovieNum("child.swf?" + [had, said, again, came], 2);
    } else if ((step == 1) == (late == "true")) {
      count();
    } else {
      help();
    }
  }
  var timer = setInterval(next, 700);
  next();`,
  ...orange,
);

/** The same in ActionScript 3 (scripts/Counter.as), compiled in a folder that is `group`'s. */
export const counter3 = (group: string) => compiled("Counter", `${group}/Counter`);

/** Opens a page and loads child.swf at each press. */
export const opener = movie(
  `onMouseDown = function() { this.getURL("/opened", "_blank"); loadMovieNum("child.swf", 1); };`,
  ...orange,
);

/** Opens a page at each press by posting variables to it, two of them named as a form's methods. */
export const postOpener = movie(
  `onMouseDown = function() {
    var sent = new LoadVars();
    sent.a = "b c";
    sent.append = "d";
    sent.submit = "e";
    sent.send("/opened", "_blank", "POST");
  };`,
  ...orange,
);

/** Posts a variable to its FlashVars' `vars`. */
export const poster = movie(
  `var sent = new LoadVars();
  sent.a = "1";
  sent.sendAndLoad(vars, new LoadVars(), "POST");`,
);

/**
 * Connects an XMLSocket to its FlashVars' `host` and `port` and sends `say`, or if they give a
 * `size` that repeated to as much, after which it closes at once. Loads got.swf?failed, ?pong for
 * that answer, and ?heard=(how much text came) as the server closes.
 */
export const socket = movie(
  `var heard = 0;
  var line = new XMLSocket();
  function tell(what) { loadMovieNum("/got.swf?" + what, 2); }
  line.onConnect = function(ok) {
    if (!ok) { tell("failed"); return; }
    var text = say;
    while (text.length < size) { text += text; }
    this.send(text);
    if (size > 0) { this.close(); }
  };
  line.onData = function(text) {
    _level0.heard += text.length;
    if (text == "pong") { tell(text); }
  };
  line.onClose = function() { tell("heard=" + _level0.heard); };
  line.connect(host, port);`,
  ...orange,
);

/**
 * scripts/Input.as, which does what AVM1 here cannot yet, full screen and the clipboard. Compiled
 * when asked for, in a folder of its own, as two groups at once would be in each other's way.
 */
export const input = () => compiled("Input");

/** Has a Stage3D context and a background worker (scripts/Threads.as). */
export const threads = () => compiled("Threads");

function compiled(name: string, folder = name): Buffer {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const source = readFileSync(`${here}scripts/${name}.as`, "utf8");
  const abc = compileScripts([{ name, source }], `${here}out/${folder}`).get(name) as Uint8Array;
  return Buffer.from(
    w.swf({
      width: 200,
      height: 150,
      frameCount: 1,
      tags: [
        w.fileAttributes(true),
        w.backgroundColor(0x0033cc),
        w.doAbc(abc),
        w.symbolClass([[0, name]]),
        w.showFrame(),
        w.end(),
      ],
    }),
  );
}
