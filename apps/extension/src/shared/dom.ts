/** An element the extension's own page is known to have. */
export function find<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`no ${selector} on the page`);
  }

  return element;
}
