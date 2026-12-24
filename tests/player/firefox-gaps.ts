// The cases Firefox does not play as Flash drew them, as run.ts --browser
// firefox finds them, each with why and with just what it then reports: a
// listed case must go on failing in the same words, so that one that is
// mended, or gets worse, is noticed. A gap of cases.ts is every browser's.

interface FirefoxGap {
  why: string;
  problems: string[];
}

/**
 * Drawn the same, pixel for pixel, by Chrome where Mesa's llvmpipe
 * rasterizes for it (ANGLE on lavapipe): the software renderer's, not
 * Firefox's nor the player's, and nothing one would see.
 */
const LLVMPIPE = "llvmpipe's rounding, where the tolerance was measured on Chrome's SwiftShader";

export const FIREFOX_GAPS: Record<string, FirefoxGap> = {
  // Half a colour's level rounded down, over a rectangle of one colour.
  "avm1-clip-properties": {
    why: LLVMPIPE,
    problems: ["frame 2: 600 outliers (allowed 0), max difference 1"],
  },
  "scripted-moves": {
    why: LLVMPIPE,
    problems: [
      "frame 3: 1200 outliers (allowed 0), max difference 1",
      "frame 4: 1200 outliers (allowed 0), max difference 1",
    ],
  },
  // Passes of filters, a level or two apart from SwiftShader's where they reach furthest.
  "filtered-colors": {
    why: LLVMPIPE,
    problems: [
      "frame 1: 62 outliers (allowed 52), max difference 38",
      "frame 2: 62 outliers (allowed 52), max difference 38",
    ],
  },
  "filters-draw-quality": {
    why: LLVMPIPE,
    problems: ["frame 1: 18 outliers (allowed 0), max difference 4"],
  },
  // Edges, whose samples llvmpipe covers otherwise.
  "blend-shared-antialias": {
    why: LLVMPIPE,
    problems: ["frame 2: 958 outliers (allowed 480), max difference 28"],
  },
  "three-d-nested-turn": {
    why: LLVMPIPE,
    problems: ["frame 4: 607 outliers (allowed 500), max difference 136"],
  },
  "filter-far": {
    why:
      "a shadow cast past what a texture holds takes a layer as large as the GL makes, " +
      "whatever the browser: 16384 a side on llvmpipe, 8192 on SwiftShader",
    problems: ["Error: a texture of 16384×16384, past 8192 a side", "frame 2: not drawn"],
  },
};

/**
 * What is wrong with `problems`, those the case `name` reported in Firefox:
 * each of them, or for a listed gap whatever is not as it is listed.
 */
export function firefoxProblems(name: string, problems: string[]): string[] {
  const gap = FIREFOX_GAPS[name];
  if (!gap) {
    return problems;
  }

  if (problems.length === 0) {
    return ["passes in Firefox: take it off FIREFOX_GAPS"];
  }

  const unlisted = problems.filter((p) => !gap.problems.includes(p));
  const missing = gap.problems.filter((p) => !problems.includes(p));

  return [
    ...unlisted.map((p) => `not as FIREFOX_GAPS has it: ${p}`),
    ...missing.map((p) => `in FIREFOX_GAPS, and no more so: ${p}`),
  ];
}
