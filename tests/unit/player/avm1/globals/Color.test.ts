// AS2's Color in node, as Flash Player 32 has it (and the corpus's
// `color_get_transform_properties`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { play, take } from "../network.ts";

test("getTransform lists each colour's percentage and offset, the object's own past an inherited setter", async () => {
  const played = await play(`
var c = new Color(_root.createEmptyMovieClip("c", 1));
c.setTransform({ ra: 50, rb: 1, ga: 25, gb: 2, ba: 75, bb: 3, aa: 100, ab: 4 });
Object.prototype.addProperty("ra", function () { return "inherited"; }, function () { trace("set"); });
var t = c.getTransform(), names = "";
for (var n in t) { if (t.hasOwnProperty(n)) { names += n + "=" + t[n] + " "; } }
trace(names); trace(t.ra);`);
  // for..in lists the last first.
  assert.deepEqual(take(played), ["ab=4 aa=100 bb=3 ba=75 gb=2 ga=25 rb=1 ra=50 ", "50"]);
});
