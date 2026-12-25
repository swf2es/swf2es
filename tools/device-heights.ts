// The line heights Flash gives device fonts on Windows, as the player's
// table of them (docs/architecture/text.md): GDI takes a font's ascent and
// descent at a size from the font's own list of them (its VDMX table),
// which a browser neither uses on Windows nor lets a page read. So they are
// measured in Flash, and only what Flash said is kept here.
//
//   node tools/device-heights.ts [--update]
//
// fails if packages/player/src/text/device-heights.generated.ts is not what
// the measurements in tools/device-heights/*.txt give; --update writes it.
//
//   node tools/device-heights.ts --probe file.swf [font...]
//
// writes the SWF that measures them (Probe.as.template), of the fonts named,
// or of the ones Windows comes with. To add a font, play it in Flash Player
// on a Windows machine that has the font, copy its text into a new file
// beside core-fonts.txt with a line starting # that says where it was
// measured, and run --update. Fonts Flash did not find are left out.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const MEASUREMENTS = join(root, "tools/device-heights");
const GENERATED = "packages/player/src/text/device-heights.generated.ts";

const STYLES = ["regular", "bold", "italic", "bold italic"];

/** The probe's LARGEST. */
const SIZES = 127;

/** Flash's own names and those of the fonts Windows has, the last under their Chinese, Japanese and Korean names too. */
const FONTS = [
  "_sans",
  "_serif",
  "_typewriter",
  "Arial",
  "Arial Black",
  "Calibri",
  "Comic Sans MS",
  "Consolas",
  "Courier New",
  "Georgia",
  "Helvetica",
  "Impact",
  "Lucida Console",
  "MS Sans Serif",
  "Microsoft Sans Serif",
  "Segoe UI",
  "Tahoma",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
  "Webdings",
  "Microsoft YaHei",
  "\u5fae\u8f6f\u96c5\u9ed1",
  "Microsoft YaHei UI",
  "SimSun",
  "\u5b8b\u4f53",
  "NSimSun",
  "\u65b0\u5b8b\u4f53",
  "SimHei",
  "\u9ed1\u4f53",
  "KaiTi",
  "\u6977\u4f53",
  "FangSong",
  "\u4eff\u5b8b",
  "Microsoft JhengHei",
  "\u5fae\u8edf\u6b63\u9ed1\u9ad4",
  "MS Gothic",
  "\uff2d\uff33 \u30b4\u30b7\u30c3\u30af",
  "MS PGothic",
  "\uff2d\uff33 \uff30\u30b4\u30b7\u30c3\u30af",
  "Meiryo",
  "\u30e1\u30a4\u30ea\u30aa",
  "Malgun Gothic",
  "\ub9d1\uc740 \uace0\ub515",
  "Gulim",
  "\uad74\ub9bc",
];

/**
 * Other names of a font measured. Times is as wide as what Flash draws a
 * font it cannot find in, Times New Roman, so the probe takes it for
 * missing. YaHei's own name is found on a Chinese Windows alone.
 */
const ALIASES: Record<string, string> = {
  times: "times new roman",
  "\u5fae\u8f6f\u96c5\u9ed1": "microsoft yahei",
};

/** A font's ascents and descents, [ascent, descent] at each size from 1. */
export type Heights = [number, number][];

/** The heights in a probe's output, by font in lower case, then by style in STYLES' order; `source` names it in errors. */
export function parse(text: string, source: string): Map<string, Heights[]> {
  const fonts = new Map<string, Heights[]>();
  // The rest is comments, what the probe says besides and, among traces, the player's own lines.
  for (const line of text.split(/\r\n|\r|\n/)) {
    const [, font, style, series] =
      /^heights\|([^|]+)\|([^|]+)\|(.*)$/.exec(line.trim()) ?? ([] as string[]);
    if (font === undefined) {
      continue;
    }

    const name = font.toLowerCase();
    const styles = fonts.get(name) ?? [];
    fonts.set(name, styles);
    if (STYLES[styles.length] !== style) {
      throw new Error(`${source}: ${font} ${style} is not where its style belongs`);
    }

    if (series.startsWith("as ")) {
      const same = styles[STYLES.indexOf(series.slice(3))];
      if (!same) {
        throw new Error(`${source}: ${font} ${style} is "${series}", which is not before it`);
      }

      styles.push(same);
      continue;
    }

    const heights = series.split(" ").map((entry): [number, number] => {
      const [, ascent, descent] = /^(\d+)\+(\d+)$/.exec(entry) ?? [];
      if (ascent === undefined) {
        throw new Error(`${source}: ${font} ${style} has "${entry}", not an ascent and descent`);
      }

      return [Number(ascent), Number(descent)];
    });
    if (heights.length !== SIZES) {
      throw new Error(`${source}: ${font} ${style} has ${heights.length} sizes, not ${SIZES}`);
    }

    styles.push(heights);
  }

  for (const [font, styles] of fonts) {
    if (styles.length !== STYLES.length) {
      throw new Error(`${source}: ${font} has ${styles.length} styles, not ${STYLES.length}`);
    }
  }

  return fonts;
}

/** Every measurement kept, by font; two of one font must agree. */
export function measured(): Map<string, Heights[]> {
  const all = new Map<string, Heights[]>();
  const from = new Map<string, string>();
  for (const file of readdirSync(MEASUREMENTS).sort()) {
    if (!file.endsWith(".txt")) {
      continue;
    }

    for (const [font, styles] of parse(readFileSync(join(MEASUREMENTS, file), "utf8"), file)) {
      const before = all.get(font);
      if (before && JSON.stringify(before) !== JSON.stringify(styles)) {
        throw new Error(`${file} and ${from.get(font)} differ on ${font}`);
      }

      all.set(font, styles);
      from.set(font, file);
    }
  }

  for (const [alias, font] of Object.entries(ALIASES)) {
    const styles = all.get(font);
    if (styles && !all.has(alias)) {
      all.set(alias, styles);
    }
  }

  return all;
}

/**
 * A character a size: how much the ascent and descent grow from the size
 * before, -1 to 5 and -1 to 6, as device-heights.ts reads them.
 */
function encode(heights: Heights): string {
  let ascent = 0;
  let descent = 0;
  let series = "";
  for (const [a, d] of heights) {
    const up = a - ascent + 1;
    const down = d - descent + 1;
    if (up < 0 || up > 6 || down < 0 || down > 7) {
      throw new Error(`a step of ${up - 1} and ${down - 1} does not fit the table's characters`);
    }

    series += String.fromCharCode(35 + up * 8 + down);
    ascent = a;
    descent = d;
  }

  return series;
}

/** The generated module. */
function generated(): string {
  const series: string[] = [];
  const fonts = [...measured()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([font, styles]) => {
      const at = styles.map((heights) => {
        const encoded = encode(heights);
        const known = series.indexOf(encoded);
        return known >= 0 ? known : series.push(encoded) - 1;
      });
      // One for every style where all are the same.
      return `  [${JSON.stringify(font)}, [${(new Set(at).size === 1 ? at.slice(0, 1) : at).join(", ")}]],`;
    });

  return [
    "// Written by tools/device-heights.ts --update from what Flash measured",
    "// (tools/device-heights/*.txt): do not edit.",
    "",
    "/** The heights of a font in a style: a character a size from 1, how much each grows (device-heights.ts). */",
    "export const SERIES: readonly string[] = [",
    ...series.map((s) => `  ${JSON.stringify(s)},`),
    "];",
    "",
    "/** Each font's series: regular, bold, italic and bold italic, or one for all four. */",
    "export const FONTS: ReadonlyMap<string, readonly number[]> = new Map([",
    ...fonts,
    "]);",
    "",
  ].join("\n");
}

/** The generated module's path and what it should hold. */
export function table(): [path: string, text: string] {
  return [GENERATED, generated()];
}

/** The probe of `fonts` as a SWF; ASC, in the oracle's image, compiles it. */
async function probe(fonts: string[]): Promise<Uint8Array> {
  const { compileScripts } = await import("../tests/player/scripts.ts");
  const w = await import("../tests/swf-writer.ts");
  const names = JSON.stringify(fonts).replace(
    /[^ -~]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  const template = readFileSync(join(MEASUREMENTS, "Probe.as.template"), "utf8");
  const name = "DeviceHeightsProbe";
  const abc = compileScripts(
    [{ name, source: template.replace("= FONTS;", () => `= ${names};`) }],
    join(root, "tests/player/out/device-heights"),
  ).get(name) as Uint8Array;
  return w.swf({
    version: 11,
    width: 800,
    height: 600,
    frameRate: 30,
    frameCount: 1,
    tags: [
      w.fileAttributes(true),
      w.backgroundColor(0xffffff),
      w.doAbc(abc, "Main"),
      w.symbolClass([[0, "Main"]]),
      w.showFrame(),
      w.end(),
    ],
  });
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: { update: { type: "boolean" }, probe: { type: "string" } },
    allowPositionals: true,
  });
  if (values.probe) {
    const swf = await probe(positionals.length > 0 ? positionals : FONTS);
    writeFileSync(values.probe, swf);
    console.log(`${values.probe}: ${swf.length} bytes`);
  } else {
    const [path, text] = table();
    if (values.update) {
      writeFileSync(join(root, path), text);
      console.log(`${path}: ${text.length} bytes`);
    } else if (readFileSync(join(root, path), "utf8") !== text) {
      console.error(`${path} is stale: run node tools/device-heights.ts --update`);
      process.exitCode = 1;
    }
  }
}
