// The home page's figures against Flash Player, read from docs/benchmarks.md as the site
// builds, so they are the ones the repository last published: AS3's benchmarks by their
// totals, AVM1's sections, each as swf2es' median against Flash's, the AS3 sections still
// behind, and the line that says how and when they were run. Anything that does not read as
// expected fails the build rather than putting wrong figures on the page.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** One row: medians in ms, and Flash's over swf2es'. */
export interface Race {
  name: string;
  swf2es: number;
  flash: number;
  ratio: number;
}

export interface Benchmarks {
  avm2: Race[];
  avm1: Race[];
  /** How many of AS3's sections, within those totals, are still behind Flash. */
  behind: number;
  /** How each set's runs were made: their count, date, machine and players. */
  run: { avm2: string; avm1: string };
}

const AVM2 = "## AVM2 against Flash";
const AVM1 = "## AVM1 against Flash";
/** The tables of a run against Flash, which are read by these names. */
const HEADER = "| Section | swf2es | Flash | Ruffle | Flash / swf2es |";

/** What each AS3 benchmark times, for its row, in the order the page shows them. */
const AVM2_NAMES: Record<string, string> = {
  primitives: "String and number methods",
  typed: "Typed calls and new",
  untyped: "Untyped names",
  "native-collections": "Array and Vector natives",
  enumeration: "for-in and for each",
  dictionary: "Dictionaries",
  vector: "Vector and Array indexing",
  pixels: "BitmapData pixels",
  display: "The display list",
  "display-frames": "10,000 Sprites a frame",
  as3pb: "Protobuf, AMF3 and JSON",
  lz4: "LZ4 by Crossbridge",
};

const fail = (why: string): never => {
  throw new Error(`docs/benchmarks.md no longer reads as the home page expects: ${why}`);
};

/** The lines of the section headed `heading`, up to the next heading of its level. */
function section(text: string, heading: string): string[] {
  const lines = text.split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) {
    fail(`it has no "${heading}"`);
  }

  const end = lines.findIndex((line, i) => i > start && line.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

const cellsOf = (line: string) =>
  line
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());

/**
 * The rows of the run that `lines` dates first ("Medians of …"), each by its header's names:
 * the table that follows that paragraph, and those after it that a paragraph says are "In the
 * same run". A table of another run, or of anything else, ends them.
 */
function runRows(lines: string[]): Record<string, string>[] {
  const start = lines.findIndex((line) => line.startsWith("Medians of"));
  if (start < 0) {
    fail("a run against Flash has no paragraph that starts with Medians of");
  }

  const rows: Record<string, string>[] = [];
  let paragraph = lines[start];
  let tables = 0;

  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith("|")) {
      if (line.trim() !== "" && lines[i - 1].trim() === "") {
        paragraph = line;
      }
      continue;
    }

    // A table: the run's first, or one the paragraph before it puts in the same run.
    if (tables > 0 && !paragraph.startsWith("In the same run")) {
      break;
    }
    if (line !== HEADER) {
      fail(`a table's header is "${line}", not "${HEADER}"`);
    }

    tables++;
    const names = cellsOf(line);
    // Past the header and its rule, to the table's end.
    for (i += 2; i < lines.length && lines[i].startsWith("|"); i++) {
      const cells = cellsOf(lines[i]);
      if (cells.length !== names.length) {
        fail(`the row "${lines[i]}" has ${cells.length} cells, not ${names.length}`);
      }
      rows.push(Object.fromEntries(names.map((name, j) => [name, cells[j]])));
    }
    paragraph = "";
  }

  return rows;
}

/** A row's medians and ratio, its ratio checked against the medians to its printed places. */
function race(name: string, row: Record<string, string>): Race {
  const figure = (cell: string) => Number(cell.replace(/[,×]/g, ""));
  const result = {
    name,
    swf2es: figure(row.swf2es),
    flash: figure(row.Flash),
    ratio: figure(row["Flash / swf2es"]),
  };
  if (!(result.swf2es > 0 && result.flash > 0 && result.ratio > 0)) {
    fail(`"${row.Section}" has no figures to read`);
  }

  const places = row["Flash / swf2es"].replace("×", "").split(".")[1]?.length ?? 0;
  if ((result.flash / result.swf2es).toFixed(places) !== result.ratio.toFixed(places)) {
    fail(`"${row.Section}" says ${row["Flash / swf2es"]}, not Flash over swf2es`);
  }

  return result;
}

/** A total's row, by itself under its benchmark's bold heading, or named for the benchmark. */
const TOTAL = /^(?:(\S+?),? )?total$/;

/**
 * AS3's benchmarks by their totals: a group's "total" under its bold heading, or a row
 * named for the benchmark and "total"; and its sections behind Flash, which every other
 * row is.
 */
function avm2(rows: Record<string, string>[]): { races: Race[]; behind: number } {
  const totals = new Map<string, Race>();
  let behind = 0;
  let group = "";

  for (const row of rows) {
    const heading = /^\*\*(.+)\*\*$/.exec(row.Section);
    const total = TOTAL.exec(row.Section);
    if (heading) {
      group = heading[1];
    } else if (total) {
      const name = total[1] ?? group;
      if (!(name in AVM2_NAMES)) {
        fail(`its AS3 total "${row.Section}" is of a benchmark the home page does not name`);
      }
      if (totals.has(name)) {
        fail(`it has two totals of ${name}`);
      }
      totals.set(name, race(AVM2_NAMES[name], row));
    } else if (race(row.Section, row).ratio < 1) {
      behind++;
    }
  }

  const missing = Object.keys(AVM2_NAMES).filter((name) => !totals.has(name));
  if (missing.length > 0) {
    fail(`it has no total of ${missing.join(", ")}`);
  }

  return { races: Object.keys(AVM2_NAMES).map((name) => totals.get(name) as Race), behind };
}

/** AVM1's sections, each a bar of its own; a total, if one came, is not one of them. */
function avm1(rows: Record<string, string>[]): Race[] {
  const races = rows.filter((row) => !TOTAL.test(row.Section)).map((row) => race(row.Section, row));
  if (races.length === 0) {
    fail("its run of AVM1 has no sections");
  }

  return races;
}

/** The paragraph that starts "Medians of", on one line, up to its first sentence's end. */
function run(lines: string[]): string {
  const start = lines.findIndex((line) => line.startsWith("Medians of"));
  const end = lines.findIndex((line, i) => i > start && line.trim() === "");
  const said = lines
    .slice(start, end)
    .join(" ")
    .replace(/:$/, "")
    .replace(/\s+/g, " ")
    .split(/\. /)[0]
    .replace(/, in ms\.?$/, "")
    // The page shows swf2es and Flash alone.
    .replace(/, Ruffle [\d.]+/, "");
  if (!/\d{4}-\d{2}-\d{2}/.test(said)) {
    fail(`its run "${said}" has no date`);
  }

  return said;
}

export function benchmarks(root: string): Benchmarks {
  const text = readFileSync(join(root, "docs/benchmarks.md"), "utf8");
  const avm2Lines = section(text, AVM2);
  const avm1Lines = section(text, AVM1);
  const { races, behind } = avm2(runRows(avm2Lines));

  return {
    avm2: races,
    avm1: avm1(runRows(avm1Lines)),
    behind,
    run: { avm2: run(avm2Lines), avm1: run(avm1Lines) },
  };
}
