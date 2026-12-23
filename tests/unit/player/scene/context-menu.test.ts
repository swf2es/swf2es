// The context menu's own last item, which names swf2es's version, and the host's build where it
// gives one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { aboutCaption } from "../../../../packages/player/dist/scene/context-menu.js";
import { VERSION } from "../../../../packages/player/dist/version.js";

test("About names the version, and the host's build where it gives one", () => {
  for (const [build, label] of [
    [null, VERSION],
    ["", VERSION],
    // A build that is the version, or the version and a commit, is the label itself.
    [VERSION, VERSION],
    [`${VERSION} (0123456789ab)`, `${VERSION} (0123456789ab)`],
    // Any other is the host's own: a commit, its own version, one that only starts alike.
    ["0123456789ab", `${VERSION} (0123456789ab)`],
    ["2.4.0", `${VERSION} (2.4.0)`],
    [`${VERSION}0`, `${VERSION} (${VERSION}0)`],
  ] as const) {
    assert.equal(aboutCaption(build), `About swf2es ${label}`, String(build));
  }
});
