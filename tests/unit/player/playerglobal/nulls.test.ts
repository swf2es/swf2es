// What playerglobal's setters and methods say of null and of strings that
// name nothing: Flash Player 32's traces of Nulls.as.
import assert from "node:assert/strict";
import { test } from "node:test";
import { as3Traces, skip } from "../../as3-traces.ts";

const missing = (name: string, parameter = name) =>
  `${name} Error #2007: Parameter ${parameter} must be non-null.`;
const unknown = (name: string, parameter = name) =>
  `${name} Error #2008: Parameter ${parameter} must be one of the accepted values.`;

test("null is an error where Flash has it one, and a path's winding and triangles' culling take it", {
  skip,
}, async () => {
  assert.deepEqual(await as3Traces(import.meta.url, "Nulls"), [
    missing("autoSize"),
    missing("type"),
    missing("antiAliasType"),
    missing("gridFitType"),
    missing("text"),
    missing("htmlText", "text"),
    missing("appendText", "text"),
    missing("replaceText", "text"),
    missing("replaceSelectedText", "text"),
    "ab normal pixel",
    missing("pixelSnapping"),
    missing("colors", "colors Array"),
    missing("alphas", "alphas Array"),
    missing("ratios"),
    missing("mapBitmap"),
    missing("mapPoint"),
    missing("mode"),
    missing("projectionCenter", "point"),
    unknown("type"),
    unknown("spreadMethod"),
    unknown("interpolationMethod"),
    unknown("fill", "type"),
    unknown("fill", "spreadMethod"),
    unknown("stroke", "scaleMode"),
    missing("null type", "type"),
    missing("null colors", "colors"),
    unknown("type"),
    "null winding taken",
    "null culling taken",
    unknown("winding"),
    "null",
    "ja",
  ]);
});
