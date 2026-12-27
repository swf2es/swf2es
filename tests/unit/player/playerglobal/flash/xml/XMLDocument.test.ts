// The legacy XML's strings: Flash Player 32's traces of XmlStrings.as.
import assert from "node:assert/strict";
import { test } from "node:test";
import { as3Traces, skip } from "../../../../as3-traces.ts";

test("a document is its declarations and its children, read by their siblings, or <>", {
  skip,
}, async () => {
  assert.deepEqual(await as3Traces(import.meta.url, "XmlStrings"), [
    "empty <>",
    'declared <?xml version="1.0"?><!DOCTYPE r><>',
    'of text <?xml version="1.0"?><!DOCTYPE r>a&lt;b',
    "reversed <r><a /><b /><c /></r> <c />,<b />,<a />",
    "skipped <r><a /><c /></r> 3",
    "no first <r /> false 3",
    "no name t&lt;t",
    "text of null []",
  ]);
});
