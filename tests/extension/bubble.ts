// The bubble at the extension's button, as Chrome opens it: Playwright has no page for it, so this
// speaks the DevTools protocol to it, through a page of the same browser.
import { writeFileSync } from "node:fs";
import type { CDPSession, Page } from "playwright-core";

export interface Bubble {
  url: string;
  /** What `script`, an expression, comes to in it. */
  evaluate<T>(script: string): Promise<T>;
  /** Presses what `selector` finds, with the mouse. */
  click(selector: string): Promise<void>;
  screenshot(path: string): Promise<void>;
}

const sessions = new WeakMap<Page, Promise<CDPSession>>();

/** The bubble open now, or null. */
export async function findBubble(page: Page, extension: string): Promise<Bubble | null> {
  const session = sessions.get(page) ?? page.context().newCDPSession(page);
  sessions.set(page, session);
  const browser = await session;
  const { targetInfos } = await browser.send("Target.getTargets");
  const its = targetInfos.find(({ url }) =>
    url.startsWith(`chrome-extension://${extension}/popup/`),
  );
  if (!its) {
    return null;
  }

  // It may have closed since.
  const attached = await browser
    .send("Target.attachToTarget", { targetId: its.targetId })
    .catch(() => null);
  if (!attached) {
    return null;
  }

  const { sessionId } = attached;
  let last = 0;
  const send = (method: string, params: object = {}) =>
    // biome-ignore lint/suspicious/noExplicitAny: whatever the protocol answers with.
    new Promise<any>((resolve, reject) => {
      const id = ++last;
      const end = () => {
        browser.off("Target.receivedMessageFromTarget", hear);
        browser.off("Target.detachedFromTarget", gone);
      };
      const hear = (told: { sessionId: string; message: string }) => {
        const answer = JSON.parse(told.message);
        if (told.sessionId === sessionId && answer.id === id) {
          end();
          resolve(answer.result);
        }
      };
      const gone = (told: { sessionId: string }) => {
        if (told.sessionId === sessionId) {
          end();
          reject(new Error("the bubble closed"));
        }
      };
      browser.on("Target.receivedMessageFromTarget", hear);
      browser.on("Target.detachedFromTarget", gone);
      browser
        .send("Target.sendMessageToTarget", {
          sessionId,
          message: JSON.stringify({ id, method, params }),
        })
        .catch(reject);
    });
  const evaluate = async <T>(expression: string): Promise<T> => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }

    return result.value;
  };

  return {
    url: its.url,
    evaluate,
    async click(selector) {
      const [x, y] = await evaluate<[number, number]>(`(() => {
        const { x, y, width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return [x + width / 2, y + height / 2];
      })()`);
      const at = { x, y, button: "left", clickCount: 1 };
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...at });
      // It may close under the press.
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }).catch(() => {});
    },
    async screenshot(path) {
      const { data } = await send("Page.captureScreenshot");
      writeFileSync(path, Buffer.from(data, "base64"));
    },
  };
}
