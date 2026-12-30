// What the element asks of the DOM for itself, past the names a SWF's
// callbacks may take on it.

/**
 * The DOM's own methods, taken as the module loads and called on the
 * element, never looked up on it: a SWF's callbacks live on the element,
 * and must not reach what it does for itself.
 */
const dom = globalThis.HTMLElement
  ? {
      getAttribute: Element.prototype.getAttribute,
      hasAttribute: Element.prototype.hasAttribute,
      setAttribute: Element.prototype.setAttribute,
      dispatchEvent: EventTarget.prototype.dispatchEvent,
      focus: HTMLElement.prototype.focus,
      requestFullscreen: Element.prototype.requestFullscreen,
      isConnected: Object.getOwnPropertyDescriptor(Node.prototype, "isConnected")?.get,
      id: Object.getOwnPropertyDescriptor(Element.prototype, "id")?.get,
    }
  : null;
export const attribute = (e: HTMLElement, name: string): string | null =>
  dom?.getAttribute.call(e, name) ?? null;
export const hasAttribute = (e: HTMLElement, name: string) =>
  dom?.hasAttribute.call(e, name) ?? false;
export const setAttribute = (e: HTMLElement, name: string, value: string) =>
  dom?.setAttribute.call(e, name, value);
export const dispatch = (e: HTMLElement, event: Event) => dom?.dispatchEvent.call(e, event);
export const focus = (e: HTMLElement) => dom?.focus.call(e, { preventScroll: true });
export const requestFullscreen = (e: HTMLElement): Promise<void> | undefined =>
  dom?.requestFullscreen.call(e);
export const connected = (e: HTMLElement): boolean => Boolean(dom?.isConnected?.call(e));
export const idOf = (e: HTMLElement): string => String(dom?.id?.call(e) ?? "");
