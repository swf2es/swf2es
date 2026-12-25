// What SymbolClass binds and the libraries share: a sound's decode, made
// on first play and shared by the identical sounds of every library alive;
// the document class; and what a class bound to a character may be of.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createCodegen } from "@swf2es/codegen";
import { containerEngine } from "../../../../oracle/oracle.ts";
import { readSwf, type Sound, tags, zlibCompress } from "../../../../packages/format/dist/index.js";
import {
  readLibrary,
  type SoundCharacter,
} from "../../../../packages/player/dist/display/timeline.js";
import type { DecodedSound } from "../../../../packages/player/dist/media/audio.js";
import { Player } from "../../../../packages/player/dist/player.js";
import { Scripting } from "../../../../packages/player/dist/scripting.js";
import { square } from "../../../player/cases/common.ts";
import { libraryAbcs } from "../../../player/libraries.ts";
import { compiler } from "../../../player/scripts.ts";
import {
  BitWriter,
  binaryData,
  button2,
  defineSound,
  doAbc,
  editText,
  end,
  fileAttributes,
  font3,
  showFrame,
  sprite,
  swf,
  symbolClass,
  tag,
  videoStream,
} from "../../../swf-writer.ts";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

// This file's own out directory: the other test files compile at the same time.
const out = fileURLToPath(new URL("../../out/player-symbols/", import.meta.url));

let skip: string | false = false;
try {
  containerEngine();
} catch (e) {
  skip = (e as Error).message;
}

test("identical sounds in separate SWF libraries share one decode per player", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const clip: DecodedSound = { durationMs: 1000, play: () => null };
  let decodes = 0;
  const scripting = new Scripting(await createCodegen(wasm), {
    audio: {
      async decode() {
        decodes++;
        return clip;
      },
    },
  });
  const definition: Sound = {
    id: 1,
    format: 2,
    sampleRate: 11025,
    sampleSize: 16,
    channels: 1,
    sampleCount: 11025,
    seekSamples: 0,
    data: new Uint8Array([1, 2, 3]),
  };
  const first: SoundCharacter = { type: "sound", id: 1, definition };
  const second: SoundCharacter = {
    type: "sound",
    id: 8,
    definition: { ...definition, id: 8, data: definition.data.slice() },
  };
  assert.equal(await scripting.symbols.soundClip(first), clip);
  assert.equal(await scripting.symbols.soundClip(second), clip);
  assert.equal(decodes, 1);

  const changed: SoundCharacter = {
    type: "sound",
    id: 9,
    definition: { ...definition, data: new Uint8Array([1, 2, 4]) },
  };
  await scripting.symbols.soundClip(changed);
  assert.equal(decodes, 2);
});

test("a live sound keeps its decoded audio across garbage collection", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  let decodes = 0;
  const scripting = new Scripting(await createCodegen(wasm), {
    audio: {
      async decode() {
        decodes++;
        return { durationMs: 1000, play: () => null };
      },
    },
  });
  const character: SoundCharacter = {
    type: "sound",
    id: 1,
    definition: {
      id: 1,
      format: 2,
      sampleRate: 11025,
      sampleSize: 16,
      channels: 1,
      sampleCount: 11025,
      seekSamples: 0,
      data: new Uint8Array([1, 2, 3]),
    },
  };

  await scripting.symbols.soundClip(character);
  // The decoded clip's first promise must have settled before collection.
  await new Promise<void>((resolve) => setImmediate(resolve));
  for (let i = 0; i < 3; i++) {
    gc();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  await scripting.symbols.soundClip(character);
  assert.equal(decodes, 1);
});

test("a SWF with an unused embedded sound starts without decoding it", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  let decodes = 0;
  const scripting = new Scripting(await createCodegen(wasm), {
    audio: {
      async decode() {
        decodes++;
        return { durationMs: 1000, play: () => null };
      },
    },
  });
  const definition = new BitWriter()
    .u16(1)
    .u8(1 << 2)
    .u32(1)
    .raw([128])
    .done();
  const movie = readSwf(
    swf({
      width: 1,
      height: 1,
      frameRate: 24,
      frameCount: 1,
      tags: [tag(tags.DefineSound, definition), showFrame(), end()],
    }),
  );
  const library = readLibrary(movie);
  await scripting.code.loadSwf(movie, library);
  assert.equal(decodes, 0);

  const character = library.characters.get(1);
  assert.equal(character?.type, "sound");
  await scripting.symbols.soundClip(character as SoundCharacter);
  assert.equal(decodes, 1);
});

test("the first class bound to 0 or to an id the first frame does not define is the document class", async () => {
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const scripting = new Scripting(await createCodegen(wasm), {});
  /** The classes a SWF's SymbolClass tags bind, with sprite 5 defined first. */
  const bound = (...symbols: [number, string][][]) =>
    classesOf([sprite(5, 1, [showFrame(), end()]), ...symbols.map(symbolClass), showFrame()]);
  const classesOf = (body: Uint8Array[]) => {
    const bytes = swf({
      version: 15,
      width: 10,
      height: 10,
      frameCount: 1,
      tags: [fileAttributes(true), ...body, end()],
    });
    const parsed = readSwf(bytes);
    const library = readLibrary(parsed);
    scripting.symbols.bind(parsed, library);
    return [...library.classes].sort((a, b) => a[0] - b[0]);
  };

  // As Flash Player 32's debug projector and adl construct the root.
  assert.deepEqual(bound([[2, "A"]]), [
    [0, "A"],
    [2, "A"],
  ]);
  assert.deepEqual(bound([[5, "A"]]), [[5, "A"]]);
  const root = (classes: [number, string][]) => new Map(classes).get(0);
  const two: [number, string][] = [
    [3, "B"],
    [0, "A"],
  ];
  assert.equal(root(bound(two)), "B");
  assert.equal(root(bound([...two].reverse())), "A");
  assert.equal(root(bound([[3, "B"]], [[0, "A"]])), "B");
  assert.equal(
    root(
      bound([
        [5, "A"],
        [3, "B"],
      ]),
    ),
    "B",
  );

  // A video the player reads none of in an AS3 SWF, and an import, define their ids.
  const symbols = symbolClass([
    [5, "A"],
    [0, "Main"],
  ]);
  assert.equal(root(classesOf([videoStream(5, 20, 20), symbols, showFrame()])), "Main");
  // ImportAssets2 of "x" as 5 from "m.swf".
  const imported = tag(71, new Uint8Array([...Buffer.from("m.swf\0"), 1, 0, 1, 0, 5, 0, 0x78, 0]));
  assert.equal(root(classesOf([imported, symbols, showFrame()])), "Main");

  // A definition after the tag counts in the first frame, not in a later one.
  const five = sprite(5, 1, [showFrame(), end()]);
  assert.equal(root(classesOf([symbols, five, showFrame()])), "Main");
  assert.equal(root(classesOf([symbols, showFrame(), five, showFrame()])), "A");
});

/** A character of each kind a class can be bound to. */
const KINDS: Record<string, (id: number) => Uint8Array> = {
  shape: (id) => square(id, 0xff0000),
  sprite: (id) => sprite(id, 1, [showFrame(), end()]),
  // A DefineBitsLossless2 of 3 by 2 pixels of 32 bits.
  bitmap: (id) => {
    const pixels = zlibCompress(new Uint8Array(24).fill(255));
    return tag(36, Uint8Array.from([id, id >> 8, 5, 3, 0, 2, 0, ...pixels]), true);
  },
  binary: (id) => binaryData(id, new Uint8Array(5)),
  sound: (id) => defineSound(id, { rate: 3, sixteen: true, samples: 4410 }, new Uint8Array(8820)),
  font: (id) =>
    font3({
      id,
      name: "Probe",
      ascent: 800,
      descent: 200,
      glyphs: [{ char: "A", advance: 500, boxes: [[0, -500, 400, 0]] }],
    }),
  video: (id) => videoStream(id, 40, 30),
  button: (id) => button2(id, 1),
  edit: (id) => editText(id, "abc", 400, 300),
};

/**
 * Flash's classes, each with the kind it loads its symbol of and what an
 * instance of it tells, or with what one tells whatever it is bound to.
 */
const BASES: Record<string, { fits?: string; made: string }> = {
  "flash.utils::ByteArray": { fits: "binary", made: "5" },
  "flash.media::Sound": { fits: "sound", made: "8820" },
  "flash.text::Font": { fits: "font", made: "Probe" },
  "flash.display::BitmapData": { fits: "bitmap", made: "3 by 2" },
  "flash.display::Sprite": { fits: "sprite", made: "0 by 0" },
  "flash.display::MovieClip": { fits: "sprite", made: "0 by 0" },
  "flash.display::SimpleButton": { fits: "button", made: "50 by 50" },
  "flash.display::Bitmap": { fits: "bitmap", made: "3 by 2" },
  "flash.display::Shape": { made: "0 by 0" },
  "flash.display::Loader": { made: "0 by 0" },
  "flash.media::Video": { made: "320 by 240" },
  "flash.events::EventDispatcher": { made: "made" },
};

const MAIN = `package {
  import flash.display.*;
  import flash.media.Sound;
  import flash.text.Font;
  import flash.utils.*;

  public class Main extends Sprite {
    public function Main() {
      for each (var name:String in NAMES) {
        trace(name + ": " + made(getDefinitionByName(name) as Class));
      }
    }

    private function made(type:Class):String {
      try {
        var o:* = new type();
        return o is ByteArray ? o.length : o is Sound ? o.bytesTotal : o is Font ? o.fontName
          : o is BitmapData || o is DisplayObject ? o.width + " by " + o.height : "made";
      } catch (e:Error) {
        return e.message;
      }

      return null;
    }
  }
}
`;

// The expected lines are AIR's, the SWF run as adl's content: a refusal ends the playing
// of a SWF there and in Flash Player 32's projector, which prints "error: out of memory",
// so that the player cases' harness cannot record it.
test("a class bound to a character of another kind than its own is refused with #2136", {
  skip,
}, async () => {
  const characters = [square(1, 0xff0000)];
  const bound: [number, string][] = [[0, "Main"]];
  const expected: string[] = [];
  let classes = "";
  for (const [base, { fits, made }] of Object.entries(BASES)) {
    const [name, local] = base.split("::");
    for (const [kind, define] of Object.entries(KINDS)) {
      const id = bound.length + 1;
      const type = `${local}_${kind}`;
      // BitmapData's constructor alone asks for arguments.
      const body = local === "BitmapData" ? `public function ${type}() { super(7, 8); }` : "";
      characters.push(define(id));
      bound.push([id, type]);
      classes += `package { import ${name}.${local}; public class ${type} extends ${local} { ${body} } }\n`;
      expected.push(
        `${type}: ${
          fits === undefined || fits === kind
            ? made
            : "Error #2136: The SWF file file:///bound.swf contains invalid data."
        }`,
      );
    }
  }

  const compile = compiler(out);
  const names = JSON.stringify(bound.slice(1).map(([, type]) => type));
  const movie = swf({
    width: 100,
    height: 50,
    frameRate: 24,
    frameCount: 1,
    tags: [
      fileAttributes(true),
      ...characters,
      doAbc(compile("Classes", classes), "Classes"),
      doAbc(compile("Main", MAIN.replace("NAMES", names)), "Main"),
      symbolClass(bound),
      showFrame(),
      end(),
    ],
  });
  const wasm = await WebAssembly.compile(
    await readFile(fileURLToPath(import.meta.resolve("@swf2es/codegen/codegen.wasm"))),
  );
  const lines: string[] = [];
  const scripting = new Scripting(await createCodegen(wasm), {
    print: (line) => lines.push(line),
    realTime: null,
    debugger: true,
    url: "file:///bound.swf",
  });
  await scripting.loadLibraries(libraryAbcs(`${out}libraries/`));
  const player = new Player(movie, scripting);
  try {
    await player.start();
  } finally {
    player.destroy();
  }

  assert.deepEqual(lines, expected);
});
