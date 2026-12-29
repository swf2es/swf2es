import type { MenuItem } from "../input/context-menu.js";
import type { Player } from "../player.js";
import { VERSION } from "../version.js";

const SITE = "https://swf2es.dev/";

const openMenus = new WeakMap<Document, () => void>();

/**
 * The last item's caption: swf2es's version, and the host's build where it
 * gives one. A build that starts with the version, as "0.1.66 (e33d2e3c5007)"
 * does, is the whole label, and the version is not said twice.
 */
export function aboutCaption(build: string | null): string {
  const label =
    !build || build === VERSION
      ? VERSION
      : build.startsWith(`${VERSION} `)
        ? build
        : `${VERSION} (${build})`;

  return `About swf2es ${label}`;
}

/**
 * DOM menus stay outside the canvas and exist only while open.
 * `shown` is what the canvas shows in stage coordinates, which may reach
 * past the stage into the margins, as Flash takes the pointer there too;
 * the stage where it is not given. `client` takes a point on the stage to
 * the page, where NativeMenu.display's menu shows; without it none does.
 */
export function bindContextMenu(
  canvas: HTMLCanvasElement,
  player: Player,
  point: (event: MouseEvent) => [number, number],
  shown: () => { x: number; y: number; width: number; height: number } | null = () => null,
  client: ((x: number, y: number) => [number, number]) | null = null,
): () => void {
  const document = canvas.ownerDocument;
  const window = document.defaultView;
  const root = canvas.getRootNode();
  const focusTarget = root instanceof ShadowRoot ? root.host : canvas;
  const keyboardEvents = new WeakSet<MouseEvent>();
  let dismiss: (() => void) | null = null;

  const open = (event: MouseEvent) => {
    if (event.defaultPrevented || player.destroyed) {
      return;
    }

    const keyboard = keyboardEvents.has(event);
    const [x, y] = keyboard
      ? [
          player.scripting?.mouseStageX ?? player.originX + player.width / 2,
          player.scripting?.mouseStageY ?? player.originY + player.height / 2,
        ]
      : point(event);
    const area = shown() ?? {
      x: player.originX,
      y: player.originY,
      width: player.width,
      height: player.height,
    };
    if (x < area.x || y < area.y || x >= area.x + area.width || y >= area.y + area.height) {
      return;
    }

    event.preventDefault();
    // A right press the SWF heard is its own: no menu, Flash's or the browser's. Only the
    // right button's menu over the stage, where the press reached the player: a touch's long
    // press or the keyboard's still opens it.
    if (!keyboard && event.button === 2 && player.pointer?.taken(2)) {
      return;
    }

    openMenus.get(document)?.();
    dismiss?.();
    const items = player.contextMenu({
      x,
      y,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
    });
    if (player.destroyed) {
      return;
    }

    // The host's items and About, in a group of their own below the SWF's and Flash's.
    const own = player.hostMenu?.() ?? [];
    const group = items.length;
    for (let i = 0; i < own.length; i++) {
      items.push({ ...own[i], separatorBefore: i === 0 && group > 0 });
    }

    items.push({
      caption: aboutCaption(player.build),
      enabled: true,
      separatorBefore: own.length === 0 && group > 0,
      select: () =>
        player.openPage
          ? player.openPage({ url: SITE, form: null })
          : window?.open(SITE, "_blank", "noopener"),
    });
    present(items, keyboard, event.clientX, event.clientY);
  };
  // The menu at a point in the page, or from the keyboard at the canvas's middle.
  const present = (items: MenuItem[], keyboard: boolean, atX: number, atY: number) => {
    const lifetime = new AbortController();
    const options = { capture: true, signal: lifetime.signal };
    const prior = document.activeElement as HTMLElement | null;
    const host = document.createElement("div");
    host.dataset.swf2esContextMenu = "";
    host.setAttribute("popover", "manual");
    host.style.cssText =
      "position:fixed;inset:auto;margin:0;padding:0;border:0;background:none;z-index:2147483647";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
      :host { color-scheme: light dark; }
      [role=menu] { box-sizing:border-box; min-width:190px; max-width:calc(100vw - 8px);
        max-height:calc(100dvh - 8px); overflow:auto; padding:4px; border:1px solid #777;
        border-radius:6px; background:Canvas; color:CanvasText;
        box-shadow:0 4px 16px #0006; font:13px system-ui,sans-serif; }
      [role=menu]:focus { outline:none; }
      button { display:block; width:100%; box-sizing:border-box; padding:6px 18px;
        border:0; border-radius:3px; background:transparent; color:inherit;
        text-align:left; font:inherit; white-space:pre-wrap; overflow-wrap:anywhere; cursor:default; }
      button:focus-visible, button:focus, button:hover:not(:disabled) {
        outline:none; background:Highlight; color:HighlightText; }
      button:disabled { color:GrayText; }
      button[aria-checked=true]::before { content:"✓ "; }
      hr { border:0; border-top:1px solid GrayText; margin:4px; }
    `;
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "SWF context menu");
    menu.tabIndex = -1;
    const buttons: HTMLButtonElement[] = [];
    let closed = false;
    const close = (restore = false) => {
      if (closed) {
        return;
      }

      closed = true;
      lifetime.abort();
      host.remove();
      dismiss = null;
      if (openMenus.get(document) === close) {
        openMenus.delete(document);
      }
      if (restore && prior?.isConnected) {
        prior.focus({ preventScroll: true });
      }
    };
    dismiss = close;
    openMenus.set(document, close);
    const select = (item: MenuItem) => {
      if (closed) {
        return;
      }

      close(true);
      if (!player.destroyed) {
        item.select();
      }
    };
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.separatorBefore && i > 0) {
        const separator = document.createElement("hr");
        separator.setAttribute("role", "separator");
        menu.append(separator);
      }

      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", item.checked === undefined ? "menuitem" : "menuitemradio");
      if (item.checked !== undefined) {
        button.setAttribute("aria-checked", String(item.checked));
      }

      button.textContent = item.caption;
      button.disabled = !item.enabled;
      button.tabIndex = -1;
      button.addEventListener("click", () => select(item));
      if (item.enabled) {
        buttons.push(button);
      }

      menu.append(button);
    }

    shadow.append(style, menu);
    // The top layer escapes the embedding element's overflow and keeps menus in full screen.
    const parent =
      root instanceof ShadowRoot ? root : (document.fullscreenElement ?? document.body);
    parent.append(host);
    host.showPopover?.();
    const rect = host.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    const clientX = keyboard ? canvasRect.left + canvasRect.width / 2 : atX;
    const clientY = keyboard ? canvasRect.top + canvasRect.height / 2 : atY;
    host.style.left = `${Math.max(4, Math.min(clientX, (window?.innerWidth ?? 0) - rect.width - 4))}px`;
    host.style.top = `${Math.max(4, Math.min(clientY, (window?.innerHeight ?? 0) - rect.height - 4))}px`;
    // From the keyboard the first item takes focus; from the pointer none does, as in a native
    // menu, so no item looks chosen before the pointer reaches it.
    (keyboard ? (buttons[0] ?? menu) : menu).focus({ preventScroll: true });

    const inside = (e: Event) => e.composedPath().includes(host);
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!inside(e)) {
          close();
        }
      },
      options,
    );
    host.addEventListener("pointerdown", (e) => e.stopPropagation());
    document.addEventListener(
      "focusin",
      (e) => {
        if (!inside(e)) {
          close();
        }
      },
      options,
    );
    host.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    window?.addEventListener("blur", () => close(), options);
    window?.addEventListener("resize", () => close(), options);
    document.addEventListener(
      "scroll",
      (e) => {
        if (!inside(e)) {
          close();
        }
      },
      options,
    );
    document.addEventListener("keyup", (e) => e.stopPropagation(), options);
    document.addEventListener(
      "keydown",
      (e) => {
        e.stopPropagation();
        const index = buttons.indexOf(shadow.activeElement as HTMLButtonElement);
        let next = index;
        switch (e.key) {
          case "ArrowDown":
            next = (index + 1) % buttons.length;
            break;
          case "ArrowUp":
            next = index < 0 ? buttons.length - 1 : (index - 1 + buttons.length) % buttons.length;
            break;
          case "Home":
            next = 0;
            break;
          case "End":
            next = buttons.length - 1;
            break;
          case "Enter":
          case " ":
            e.preventDefault();
            buttons[index]?.click();
            return;
          case "Escape":
            e.preventDefault();
            close(true);
            return;
          case "Tab":
            close(true);
            return;
          default:
            return;
        }

        e.preventDefault();
        buttons[next]?.focus({ preventScroll: true });
      },
      options,
    );
  };
  const keyboardMenu = (event: Event) => {
    const e = event as KeyboardEvent;
    if (e.defaultPrevented || (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey))) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    const menu = new MouseEvent("contextmenu", { bubbles: true, composed: true, cancelable: true });
    keyboardEvents.add(menu);
    canvas.dispatchEvent(menu);
  };
  // NativeMenu.display's menu, at its point on the stage, where it is in the page.
  const scripting = player.scripting;
  let unbound = false;
  const showMenu = (items: MenuItem[], x: number, y: number) => {
    if (player.destroyed || !client) {
      return;
    }

    // After the event the script ran in, whose pointerdown would close it at once.
    window?.setTimeout(() => {
      if (player.destroyed || unbound) {
        return;
      }

      openMenus.get(document)?.();
      dismiss?.();
      const [atX, atY] = client(x, y);
      present(items, false, atX, atY);
    }, 0);
  };
  if (scripting && client) {
    scripting.showMenu = showMenu;
  }

  canvas.addEventListener("contextmenu", open);
  focusTarget.addEventListener("keydown", keyboardMenu, { capture: true });
  if (focusTarget !== canvas) {
    focusTarget.addEventListener("contextmenu", open as EventListener);
  }

  return () => {
    unbound = true;
    dismiss?.();
    if (scripting?.showMenu === showMenu) {
      scripting.showMenu = null;
    }

    canvas.removeEventListener("contextmenu", open);
    focusTarget.removeEventListener("contextmenu", open as EventListener);
    focusTarget.removeEventListener("keydown", keyboardMenu, { capture: true });
  };
}
