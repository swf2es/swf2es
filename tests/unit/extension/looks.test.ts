// The extension's pages wear the website's colours and logo, which are copied, as no app uses
// another's files: held here to the site's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const file = (path: string) =>
  readFileSync(new URL(`../../../apps/${path}`, import.meta.url), "utf8");

/** The custom properties a block of `css` that begins with `selector` sets. */
function properties(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, selector);
  const block = css.slice(start, css.indexOf("\n}", start));
  return new Map([...block.matchAll(/^ {2}(--[\w-]+): (.+);$/gm)].map((m) => [m[1], m[2]]));
}

const site = file("site/astro/styles/site.css");
const dark = properties(site, ":root");
const light = properties(site, ':root[data-theme="light"]');
const ours = properties(file("extension/static/player/colors.css"), ":root");

/** A colour of ours by day and by night. */
function pair(name: string): [string, string] {
  const value = ours.get(name) ?? "";
  const [, day, night] = /^light-dark\((.+), (.+)\)$/.exec(value) ?? [null, value, value];
  return [day, night];
}

/** WCAG's contrast of two #rgb or #rrggbb colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const long = hex.length === 4 ? hex.replace(/[^#]/g, "$&$&") : hex;
    const [r, g, b] = [1, 3, 5].map((at) => {
      const c = Number.parseInt(long.slice(at, at + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

test("the extension's colours are the website's", () => {
  assert.ok(ours.size > 5);
  for (const name of ours.keys()) {
    const expected =
      name === "--swf2es-on"
        ? [light.get("--sl-color-accent"), dark.get("--sl-color-accent-high")]
        : [light.get(name) ?? dark.get(name), dark.get(name)];
    assert.deepEqual(pair(name), expected, name);
  }
});

test("and text on them has contrast enough: 4.5 to 1, and 3 to 1 for a switch and the focus", () => {
  for (const [least, front, ...backs] of [
    [4.5, "--swf2es-text", "--swf2es-bg", "--swf2es-panel", "--swf2es-card"],
    [4.5, "--swf2es-muted", "--swf2es-bg", "--swf2es-panel"],
    [3, "--swf2es-on", "--swf2es-bg", "--swf2es-panel"],
    [3, "--swf2es-link", "--swf2es-bg", "--swf2es-panel"],
  ] as const) {
    for (const back of backs) {
      for (const at of [0, 1]) {
        const got = contrast(pair(front)[at], pair(back)[at]);
        assert.ok(got >= least, `${front} on ${back}, ${["light", "dark"][at]}: ${got}`);
      }
    }
  }

  for (const back of ["--swf2es-button", "--swf2es-button-hover"]) {
    assert.ok(contrast("#fff", pair(back)[0]) >= 4.5, `white on ${back}`);
  }
});

test("the loading screen's by night, given outright, are among them", () => {
  const page = file("extension/static/player/player.html");
  for (const [given, name] of [
    ["--swf2es-stage", "--swf2es-bg"],
    ["--swf2es-stage-ink", "--swf2es-text"],
  ]) {
    assert.equal(new RegExp(`${given}: (#\\w+);`).exec(page)?.[1], pair(name)[1], given);
  }
});

test("its logo is the website's", () => {
  assert.equal(file("extension/static/icon.svg"), file("site/static/icon.svg"));
});
