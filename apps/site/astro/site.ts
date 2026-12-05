// What the pages share: the path the site is served under (facts.ts's BASE,
// from SITE_BASE), the facts of the build, the compatibility page's figures
// and the home page's against Flash Player, from astro.config.ts, and how
// the pages write their figures.
import races from "virtual:swf2es/benchmarks";
import scores from "virtual:swf2es/compatibility";
import facts from "virtual:swf2es/facts";
import type { Benchmarks } from "../benchmarks.ts";
import type { Compatibility } from "../compatibility.ts";

export { facts };

/** The compatibility page's figures, from compatibility.ts. */
export const compatibility: Compatibility = scores;

/** swf2es against Flash Player, from benchmarks.ts. */
export const benchmarks: Benchmarks = races;

/** The site's base path, with its slashes. */
export const base: string = facts.base;

/** A path under the site, as a link takes it. */
export const url = (path = "") => `${base}${path}`;

/** The guide's first page, where its links lead rather than through docs/'s redirect. */
export const guide: string = url(`${facts.guide}/`);

/** The repository, from facts.ts. */
export const REPOSITORY: string = facts.repository;

/** To a tenth, as docs/coverage.md rounds, but never 100% short of complete. */
export const percent = (done: number, of: number) => {
  if (of === 0) {
    return "–";
  }

  const tenths = Math.round((1000 * done) / of);
  return `${((done < of ? Math.min(tenths, 999) : tenths) / 10).toFixed(1).replace(/\.0$/, "")}%`;
};

/** With its thousands separated. */
export const number = (n: number) => n.toLocaleString("en-US");
