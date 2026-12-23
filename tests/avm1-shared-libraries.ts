// SWFs that import from libraries, and what the names of the characters in
// them find: attachMovie, attachSound and BitmapData.loadBitmap called on
// clips and by code of the importer, of its library and of the one that
// imports from in turn, by names the importer imports and by others. The
// widths, durations and pixels tell the characters apart. The player's
// cases of them are traced and drawn in Flash.
import { deflateSync } from "node:zlib";
import { imports } from "./avm1-imported-clips.ts";
import { flashAssembler, script } from "./avm1-script.ts";
import * as w from "./swf-writer.ts";

const actions = (source: string, version: number) => [
  ...script(source, version)(flashAssembler()).end().bytes(),
];

const act = (source: string, version: number) => w.doAction(actions(source, version));

/** A SWF and the files beside it that it loads. */
interface Movie {
  swf: Uint8Array;
  files: Record<string, Uint8Array>;
}

/**
 * What a library or an importer has under a name: a sprite, of `source`'s
 * actions, or a bitmap `size` pixels wide, or a sound of `size` tenths of
 * a second.
 */
type Named = [name: string, kind: "sprite" | "bitmap" | "sound", size: number, source?: string];

const box = (id: number, width: number, color: number) =>
  w.shape({
    id,
    bounds: [0, width * 20, 0, 200],
    fills: [color],
    paths: [
      {
        fill1: 1,
        commands: [
          { move: [0, 0] },
          { line: [width * 20, 0] },
          { line: [width * 20, 200] },
          { line: [0, 200] },
          { line: [0, 0] },
        ],
      },
    ],
  });

/** A lossless bitmap `width` pixels by 4, of one colour that tells its width. */
function bitmap(id: number, width: number): Uint8Array {
  const pixel = [255, width * 8, 255 - width * 8, 64];
  const body = deflateSync(Uint8Array.from(Array.from({ length: width * 4 }, () => pixel).flat()));

  return w.tag(20, Uint8Array.from([id & 0xff, id >> 8, 5, width, 0, 4, 0, ...body]), true);
}

/** `named`'s characters, their ids from `first` on in turn, and the shapes in the sprites 500 on from theirs. */
function define(named: Named[], version: number, first = 1): Uint8Array[] {
  return named.flatMap(([, kind, size, source], i) => {
    const id = first + i;
    if (kind === "bitmap") {
      return [bitmap(id, size)];
    }

    if (kind === "sound") {
      const samples = Math.round(551.25 * size);

      return [w.defineSound(id, { rate: 0, samples }, new Uint8Array(samples).fill(128))];
    }

    return [
      box(id + 500, size, size * 0x070503),
      w.sprite(id, 1, [
        w.place({ depth: 1, character: id + 500 }),
        ...(source === undefined ? [] : [act(source, version)]),
        w.showFrame(),
        w.end(),
      ]),
    ];
  });
}

const exported = (named: Named[], first = 1) =>
  w.exportAssets(named.map(([name], i) => [first + i, name]));

const movie = (version: number, frames: Uint8Array[][]) =>
  w.swf({
    version,
    width: 120,
    height: 80,
    frameRate: 24,
    frameCount: frames.length,
    tags: [
      ...(version >= 8 ? [w.fileAttributes(false)] : []),
      w.backgroundColor(0xffffff),
      ...frames.flatMap((tags) => [...tags, w.showFrame()]),
      w.end(),
    ],
  });

/**
 * `find`, which traces what each of `names` finds from a clip: the width
 * of what attachMovie makes, "-" for none, and of each of `sounds` the
 * duration of what attachSound does, in tenths of a second.
 */
const FIND = `function find(label, clip, names, sounds) {
  var out = label + ":";
  for (var i = 0; i < names.length; i++) {
    clip.attachMovie(names[i], "z" + i, 50 + i);
    var made = clip["z" + i];
    out += " " + names[i] + "=" + (made == undefined ? "-" : made._width);
    made.removeMovieClip();
  }
  for (i = 0; i < sounds.length; i++) {
    var s = new Sound(clip);
    s.attachSound(sounds[i]);
    out += " " + sounds[i] + "=" + (s.duration == undefined ? "-" : Math.round(s.duration / 100));
  }
  trace(out);
}`;

/** `art`, which traces the width and colour of what each of `names` finds by loadBitmap in the code of the clip that has it. */
const ART = `this.art = function (label, names) {
  var out = label + ":";
  for (var i = 0; i < names.length; i++) {
    var b = flash.display.BitmapData.loadBitmap(names[i]);
    out += " " + names[i] + "=" + (b == undefined ? "-" : b.width + "/" + b.getPixel(0, 0).toString(16));
  }
  trace(out);
};`;

const list = (names: string[]) => `"${names.join()}".split(",")`;

/**
 * An importer whose library imports from another: it names some of the
 * characters there, one in another case, one no library has, two that only
 * its library's library has, one of them imported by its library and one
 * not, and one whose name an export of its own takes after it. It exports
 * some of them again under other names. Each name is asked for on clips of
 * all three SWFs, and in SWF 8 by code of all three, but for the bitmap
 * the library imports by the importer's: Flash finds it or not as it asks
 * the library's library or the library first, in no order of theirs.
 */
export function sharedNames(version: number, prefix: string): Movie {
  const art = version >= 8 ? ART : undefined;
  const two: Named[] = [
    ["Deep", "sprite", 21, art],
    ["Deeper", "sprite", 22],
    ["DeepArt", "bitmap", 23],
    ["DeeperArt", "bitmap", 24],
    ["DeepTone", "sound", 3],
    ["DeeperTone", "sound", 4],
  ];
  const one: Named[] = [
    ["Box", "sprite", 11, art],
    ["Extra", "sprite", 12],
    ["BoxArt", "bitmap", 13],
    ["ExtraArt", "bitmap", 14],
    ["BoxTone", "sound", 1],
    ["ExtraTone", "sound", 2],
    ["Taken", "sprite", 15],
  ];
  const own: Named[] = [
    ["Own", "sprite", 7],
    ["OwnArt", "bitmap", 8],
    ["OwnTone", "sound", 5],
    ["Taken", "sprite", 9],
  ];
  const init = (sprite: number, name: string) =>
    version >= 6 ? [w.doInitAction(sprite, actions(`trace("${name} init");`, version))] : [];
  const library = movie(version, [
    [
      imports(version, `${prefix}-two.swf`, [
        [201, "Deep"],
        [202, "DeepArt"],
        [203, "DeepTone"],
      ]),
      ...define(one, version),
      w.sprite(30, 1, [
        w.place({ depth: 1, character: 201, name: "deep" }),
        w.showFrame(),
        w.end(),
      ]),
      exported(one),
      w.exportAssets([[30, "Wrap"]]),
      ...init(2, "library"),
    ],
  ]);
  const names = [
    ["Box", "BOX", "Extra", "extra", "Nope", "Deep", "Deeper"],
    ["Wrap", "Taken", "Own", "Alias"],
  ].flat();
  const sounds = [
    ["BoxTone", "ExtraTone", "DeepTone", "DeeperTone"],
    ["OwnTone", "AliasTone"],
  ].flat();
  const arts = ["BoxArt", "ExtraArt", "DeeperArt", "OwnArt", "AliasArt", "Nope"];
  const swf = movie(version, [
    [
      imports(version, `${prefix}-one.swf`, [
        [101, "box"],
        [102, "BoxArt"],
        [103, "BoxTone"],
        [104, "Nope"],
        [105, "Deep"],
        [106, "Deeper"],
        [107, "DeeperTone"],
        [108, "Taken"],
        [109, "Wrap"],
      ]),
      imports(version, `${prefix}-none.swf`, [[110, "Nope"]]),
      // A sound of no name, with the id ExtraTone has in the library.
      ...define([["", "sound", 9]], version, 6),
      ...define(own, version, 40),
      exported(own, 40),
      w.exportAssets([
        [101, "Alias"],
        [102, "AliasArt"],
        [103, "AliasTone"],
      ]),
      ...[101, 105, 106, 109, 40].map((character, i) =>
        w.place({ depth: i + 1, character, name: `p${character}`, matrix: { ty: 200 * i } }),
      ),
      act(`${FIND}\n${art ?? ""}`, version),
    ],
    [
      act(
        `trace("placed " + p101._width + " " + p105._width + " " + p106._width + " " + p109.deep._width);
var names = ${list(names)}, sounds = ${list(sounds)}, arts = ${list(arts)};
find("the importer", this, names, sounds);
find("a sprite of its own", p40, names, sounds);
find("a clip of the library", p101, names, sounds);
find("a clip of the library's library", p109.deep, names, sounds);${
          version >= 8
            ? `
art("the importer's code", arts);
arts.push("DeepArt");
p101.art("the library's", arts);
p109.deep.art("the library's library's", arts);`
            : ""
        }
stop();`,
        version,
      ),
    ],
  ]);

  return {
    swf,
    files: {
      [`${prefix}-one.swf`]: library,
      [`${prefix}-two.swf`]: movie(version, [[...define(two, version), exported(two)]]),
      [`${prefix}-none.swf`]: movie(version, [
        [...define(one.slice(0, 2), version), exported(one.slice(0, 2)), ...init(1, "none")],
      ]),
    },
  };
}

/** An importer whose third frame imports, reached by playing or by a goto past it, asked for the names on each frame. */
export function sharedLate(skipping: boolean, prefix: string): Movie {
  const version = 8;
  const named: Named[] = [
    ["Box", "sprite", 11],
    ["Extra", "sprite", 12],
    ["ExtraArt", "bitmap", 14],
    ["BoxTone", "sound", 1],
  ];
  const ask = (frame: number) =>
    act(
      `find("frame ${frame}", this, ["Box", "Extra"], ["BoxTone"]); art("frame ${frame}", ["ExtraArt"]);`,
      version,
    );
  const swf = movie(version, [
    [
      act(`${FIND}\n${ART}`, version),
      ask(1),
      ...(skipping ? [act("gotoAndPlay(4);", version)] : []),
    ],
    [ask(2)],
    [
      imports(version, `${prefix}-library.swf`, [
        [101, "Box"],
        [102, "BoxTone"],
      ]),
      ask(3),
    ],
    [ask(4), act("stop();", version)],
  ]);

  // The library names half of them on a frame of its own past the first, which never plays.
  const library = movie(version, [
    [...define(named.slice(0, 1), version), exported(named.slice(0, 1))],
    [...define(named.slice(1), version, 2), exported(named.slice(1), 2)],
  ]);

  return { swf, files: { [`${prefix}-library.swf`]: library } };
}

/**
 * An importer that loads another into a clip: neither, nor a clip of
 * either's library, finds what the other's exports and library have. Each
 * library's sprite of the name `Same` is its own importer's.
 */
export function sharedLoaded(version: number, prefix: string): Movie {
  const library = (first: number) => {
    const named: Named[] = [
      [`Box${first}`, "sprite", first],
      [`Extra${first}`, "sprite", first + 1],
      ["Same", "sprite", first + 2],
      [`Tone${first}`, "sound", first / 10],
    ];

    return movie(version, [[...define(named, version), exported(named)]]);
  };
  const importer = (first: number, source: string) => {
    const own: Named[] = [[`Own${first}`, "sprite", first + 3]];

    return movie(version, [
      [
        imports(version, `${prefix}-library${first}.swf`, [
          [101, `Box${first}`],
          [102, `Tone${first}`],
        ]),
        ...define(own, version),
        exported(own),
        w.place({ depth: 1, character: 101, name: "p" }),
        act(source, version),
      ],
    ]);
  };
  const names = ["Box10", "Extra10", "Own10", "Box20", "Extra20", "Own20", "Same"];
  const swf = importer(
    10,
    `${FIND}
createEmptyMovieClip("h", 1);
h.loadMovie("${prefix}-child.swf");
onEnterFrame = function () {
  if (h.here) {
    var names = ${list(names)}, sounds = ["Tone10", "Tone20"];
    find("the importer", this, names, sounds);
    find("a clip of its library", p, names, sounds);
    find("the loaded one", h, names, sounds);
    find("a clip of that one's library", h.p, names, sounds);
    delete onEnterFrame;
  }
};`,
  );

  return {
    swf,
    files: {
      [`${prefix}-library10.swf`]: library(10),
      [`${prefix}-library20.swf`]: library(20),
      [`${prefix}-child.swf`]: importer(20, "var here = true;"),
    },
  };
}

/**
 * Five libraries, each of a sprite and two bitmaps, of which the importer
 * names the sprite, it and one bitmap, it and the other, all three, and
 * the first bitmap alone: which of the bitmaps loadBitmap finds, shown one
 * under the other, and a sprite of each library the importer does not
 * name, whose bitmap, nested sprite and actions are its library's, beside
 * its duplicate.
 */
export function sharedBitmaps(prefix: string): Movie {
  const version = 8;
  const files: Record<string, Uint8Array> = {};
  const tags: Uint8Array[] = [];
  const rows: string[] = [];
  for (const [i, taken] of [
    ["Box"],
    ["Box", "One"],
    ["Box", "Two"],
    ["Box", "One", "Two"],
    ["One"],
  ].entries()) {
    const at = 10 * i;
    const named: Named[] = [
      [`Box${i}`, "sprite", 6],
      [`One${i}`, "bitmap", 10 + i],
      [`Two${i}`, "bitmap", 20 + i],
    ];
    files[`${prefix}-${i}.swf`] = movie(version, [
      [
        ...define(named, version),
        w.shape({
          id: 10,
          bounds: [0, 400, 0, 80],
          fills: [{ type: 0x43, bitmap: 3, matrix: { a: 20, d: 20 } }],
          paths: [
            {
              fill1: 1,
              commands: [
                { move: [0, 0] },
                { line: [400, 0] },
                { line: [400, 80] },
                { line: [0, 80] },
                { line: [0, 0] },
              ],
            },
          ],
        }),
        w.sprite(11, 1, [
          w.place({ depth: 1, character: 10 }),
          w.place({ depth: 2, character: 1, name: "inner", matrix: { tx: 40 * i, ty: 100 } }),
          act(`inner._yscale = 40; trace("scene ${i} " + this._name + " " + inner._x);`, version),
          w.showFrame(),
          w.end(),
        ]),
        exported(named),
        w.exportAssets([[11, `Scene${i}`]]),
      ],
    ]);
    tags.push(
      imports(
        version,
        `${prefix}-${i}.swf`,
        taken.map((name, k) => [101 + at + k, name + i]),
      ),
    );
    rows.push(`row(${i});`);
  }

  const swf = movie(version, [
    [
      ...tags,
      act(
        `${ART}
function show(name, depth, x, y) {
  var b = flash.display.BitmapData.loadBitmap(name);
  if (b != undefined) {
    var c = createEmptyMovieClip("b" + depth, depth);
    c._x = x;
    c._y = y;
    c.attachBitmap(b, 1);
  }
}
function row(i) {
  art("library " + i, ["One" + i, "Two" + i]);
  show("One" + i, 10 + i, 0, i * 15);
  show("Two" + i, 20 + i, 20, i * 15);
  var c = attachMovie("Scene" + i, "s" + i, 30 + i, {_x: 50, _y: i * 15});
  c.duplicateMovieClip("d" + i, 40 + i, {_x: 85});
}
${rows.join("\n")}
stop();`,
        version,
      ),
    ],
  ]);

  return { swf, files };
}
