// Runs among the page's scripts (MAIN world) while "Replace Ruffle" is on. A page that calls
// player.load(...) names its SWF nowhere in the document, so this notes on the element what Ruffle
// was asked to play and leaves Ruffle idle; the content script then swaps the element.
//
// Not bundled, as it is no module: prepare.ts strips its types. So it neither imports nor exports.
(() => {
  type Options = Record<string, unknown> & {
    url?: string;
    data?: BlobPart;
    parameters?: string | Record<string, string>;
  };
  type Given = string | Options | undefined;
  type Load = (...args: [Given, ...unknown[]]) => Promise<void>;
  /** An element of Ruffle's, of either API: `load` itself, or `ruffle()` for one that has it. */
  type RuffleElement = HTMLElement & {
    config?: Options;
    load?: Load;
    ruffle?: (...args: unknown[]) => { load: Load };
  };

  const MARK = "data-swf2es-ruffle";
  const NAME = /^ruffle-(player|embed|object)(-\d+)?$/;
  /** How long the content script has before Ruffle plays the movie after all. */
  const PATIENCE = 5000;
  const patched = new WeakSet<object>();

  /** The options as a Flash tag's attributes, or null where there is no movie. */
  function describe(element: RuffleElement, given: Given): Record<string, string> | null {
    const { RufflePlayer } = window as { RufflePlayer?: { config?: Options } };
    const options: Options = {
      ...RufflePlayer?.config,
      ...element.config,
      ...(typeof given === "string" ? { url: given } : given),
    };
    let src: string;
    if (options.data) {
      src = URL.createObjectURL(new Blob([options.data]));
    } else if (options.url) {
      src = new URL(options.url, document.baseURI).href;
    } else {
      return null;
    }

    const vars = options.parameters;
    const attributes = {
      src,
      flashvars:
        vars &&
        (typeof vars === "string" ? vars.replace(/^\?/, "") : `${new URLSearchParams(vars)}`),
      base: options.base,
      scale: options.scale,
      salign: options.salign,
      wmode: options.wmode,
      quality: options.quality,
      bgcolor: options.backgroundColor,
      menu: options.menu,
    };
    return Object.fromEntries(
      Object.entries(attributes)
        .filter(([, value]) => value !== undefined && value !== null && value !== "")
        .map(([name, value]) => [name, String(value)]),
    );
  }

  /** Marks the element for the content script, or lets Ruffle load as it would. */
  function take(element: RuffleElement, options: Given, original: () => Promise<void>) {
    let attributes: Record<string, string> | null = null;
    try {
      attributes = element.isConnected ? describe(element, options) : null;
    } catch {
      // An address that cannot be read is Ruffle's to complain about.
    }

    if (!attributes) {
      return original();
    }

    const mark = JSON.stringify(attributes);
    element.setAttribute(MARK, mark);
    setTimeout(() => {
      if (element.isConnected && element.getAttribute(MARK) === mark) {
        element.removeAttribute(MARK);
        original();
      }
    }, PATIENCE);
    return Promise.resolve();
  }

  function patch(from: RuffleElement): void {
    for (
      let prototype = from;
      prototype && prototype !== HTMLElement.prototype;
      prototype = Object.getPrototypeOf(prototype)
    ) {
      if (!patched.has(prototype)) {
        patched.add(prototype);
        const { load, ruffle } = prototype;
        if (load && Object.hasOwn(prototype, "load")) {
          prototype.load = function (this: RuffleElement, ...args) {
            return take(this, args[0], () => load.apply(this, args));
          };
        }

        if (ruffle && Object.hasOwn(prototype, "ruffle")) {
          prototype.ruffle = function (this: RuffleElement, ...args) {
            const api = ruffle.apply(this, args);
            const original = api.load;
            api.load = (...given) => take(this, given[0], () => original.apply(api, given));
            return api;
          };
        }
      }
    }
  }

  const define = customElements.define;
  customElements.define = function (name, element, options) {
    if (NAME.test(name)) {
      patch(element.prototype);
    }

    return define.call(this, name, element, options);
  };

  // Ruffle's extension may have run first.
  for (const name of ["ruffle-player", "ruffle-embed", "ruffle-object"]) {
    const element = customElements.get(name);
    if (element) {
      patch(element.prototype);
    }
  }
})();
