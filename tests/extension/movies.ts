// The SWFs the tests play, in ActionScript 1. What one does is told by what it then asks of the
// test server.
import { as1, square } from "../player/cases/common.ts";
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

export const child = movie("");

/** Loads the SWF its FlashVars' `child` names. */
export const loader = movie("loadMovieNum(child, 1);");

/** Loads variables from its FlashVars' `vars`, then the SWF that `next` among them names. */
export const reader = movie(
  `var read = new LoadVars();
  read.onLoad = function(ok) { if (ok && read.next) { loadMovieNum(read.next, 2); } };
  read.load(vars);`,
);

/** Opens a page and loads child.swf at each press. */
export const opener = movie(
  `onMouseDown = function() { this.getURL("/opened", "_blank"); loadMovieNum("child.swf", 1); };`,
  ...orange,
);

/** Posts a variable to its FlashVars' `vars`. */
export const poster = movie(
  `var sent = new LoadVars();
  sent.a = "1";
  sent.sendAndLoad(vars, new LoadVars(), "POST");`,
);
