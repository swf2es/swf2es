// The page of a text field's link, opened by the context menu's Open under
// Chrome's real mouse: in a new window, though the link's target is the
// page's own. In a page of its own, as run.ts's check of the wheel fails on
// one that has been through this.
import assert from "node:assert/strict";
import { withPage } from "../player/chrome.ts";
import * as w from "../swf-writer.ts";

/** A field with a link, in an SWF of each kind, with no script. */
const linkSwf = (as3: boolean) =>
  w.swf({
    width: 160,
    height: 120,
    frameCount: 1,
    tags: [
      w.fileAttributes(as3),
      w.editText(
        1,
        "<a href='linked.html?from=link' target='_self'>a link of some length</a>",
        2800,
        400,
        0,
        { html: true, readOnly: true },
      ),
      w.place({ depth: 1, character: 1 }),
      w.showFrame(),
      w.end(),
    ],
  });

await withPage("runSwf", async (evaluate, send) => {
  const call = async <T>(expression: string): Promise<T> => {
    const { value, exception } = await evaluate<T>(expression);
    assert.equal(exception, null, exception ?? "");
    return value as T;
  };
  const click = async (x: number, y: number, button: "left" | "right") => {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, x, y, button, clickCount: 1 });
    }
  };
  /** The pages opened since, each closed again. */
  const opened = async () => {
    await new Promise((done) => setTimeout(done, 500));
    const { targetInfos } = await send<{ targetInfos: { targetId: string; url: string }[] }>(
      "Target.getTargets",
    );
    const pages = targetInfos.filter(({ url }) => url.includes("linked.html"));
    for (const { targetId } of pages) {
      await send("Target.closeTarget", { targetId });
    }

    await send("Page.bringToFront");
    return pages.map(({ url }) => url.slice(url.indexOf("linked.html")));
  };

  for (const vm of ["AS3", "AVM1"]) {
    await call(`(async () => {
      const {configure} = await import("@swf2es/web");
      configure({cache: false, loadingScreen: false});
      window.p = document.createElement("swf2es-player");
      p.style.cssText = "position:fixed;left:0;top:0";
      document.body.append(p);
      await p.load(new Uint8Array(${JSON.stringify([...linkSwf(vm === "AS3")])}));
      return true;
    })()`);

    await click(20, 10, "right");
    const entries =
      '[...p.shadowRoot.querySelector("[data-swf2es-context-menu]").shadowRoot.querySelectorAll("button")]';
    assert.deepEqual(
      (await call<string[]>(`${entries}.map((b) => b.textContent)`)).slice(0, 2),
      ["Open", "Copy link location"],
      vm,
    );
    const [x, y] = await call<[number, number]>(
      `(({ x, y, width, height }) => [x + width / 2, y + height / 2])(${entries}[0].getBoundingClientRect())`,
    );
    await click(x, y, "left");
    assert.deepEqual(await opened(), ["linked.html?from=link"], vm);
    await call("(p.remove(), true)");
  }
});
console.log("a text field's link: its page opened in a new window, in AS3 and AVM1");
