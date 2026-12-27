// What a page here has for Ruffle: a stand-in of our own that defines the elements Ruffle does,
// swaps a page's Flash tags for them and has their `load`, both ways, as Ruffle's web build does,
// and plays nothing: it fetches the SWF it is asked for, which the server sees. Ruffle itself is
// not a dependency. To hold this to it, SWF2ES_RUFFLE names a folder with a self-hosted build,
// whose files the pages get instead; the tests must pass alike.
type Options = { url?: string };

/** Served as text (`ruffleScript`), so it stands alone. */
function ruffle(): void {
  const FLASH = "application/x-shockwave-flash";
  const size = (length: string | null, otherwise: string) =>
    length ? (/^\d+$/.test(length) ? `${length}px` : length) : otherwise;

  /** What all three elements and both APIs come to. One not in the document plays nothing. */
  async function start(element: Element, options: string | Options): Promise<void> {
    const url = typeof options === "string" ? options : options.url;
    if (element.isConnected && url) {
      await fetch(new URL(url, document.baseURI));
    }
  }

  /** What `ruffle()` gives, for a page that asks for the first version of its API. */
  class PlayerV1 {
    readonly #element: Element;

    constructor(element: Element) {
      this.#element = element;
    }

    async load(options: string | Options): Promise<void> {
      await start(this.#element, options);
    }
  }

  class Player extends HTMLElement {
    static observedAttributes = ["width", "height"];
    config: Options = {};
    readonly #style = document.createElement("style");

    constructor() {
      super();
      this.attachShadow({ mode: "open" }).append(this.#style);
    }

    connectedCallback(): void {
      this.#resize();
    }

    attributeChangedCallback(): void {
      this.#resize();
    }

    #resize(): void {
      this.#style.textContent = `:host { all: initial; display: inline-block; position: relative;
        width: ${size(this.getAttribute("width"), "550px")};
        height: ${size(this.getAttribute("height"), "400px")}; }`;
    }

    ruffle(): PlayerV1 {
      return new PlayerV1(this);
    }

    async load(options: string | Options): Promise<void> {
      await start(this, options);
    }
  }

  class RuffleEmbed extends Player {
    connectedCallback(): void {
      super.connectedCallback();
      const url = this.getAttribute("src");
      if (url) {
        void this.load({ url });
      }
    }
  }

  class RuffleObject extends Player {
    connectedCallback(): void {
      super.connectedCallback();
      const movie = [...this.children].find((child) => child.getAttribute("name") === "movie");
      const url = this.getAttribute("data") ?? movie?.getAttribute("value");
      if (url) {
        void this.load({ url });
      }
    }
  }

  const names = new Map<typeof Player, string>();
  /** Made as an element of `wanted`, or of its first name free: another Ruffle may be here too. */
  function make(wanted: string, element: typeof Player): Player {
    let name = names.get(element);
    for (let n = 0; !name; n++) {
      const free = n > 0 ? `${wanted}-${n}` : wanted;
      if (!customElements.get(free)) {
        customElements.define(free, element);
        names.set(element, free);
        name = free;
      }
    }

    return document.createElement(name) as Player;
  }

  const nested = (tag: Element) => [...tag.querySelectorAll("object, embed")];

  /**
   * Whether a tag is swapped itself. An ActiveX <object> with another inside that would be, as
   * pages had them for the browsers beside Internet Explorer, is left around it.
   */
  function swapped(tag: Element): boolean {
    return /^clsid:d27cdb6e/i.test(tag.getAttribute("classid") ?? "")
      ? !nested(tag).some(swapped)
      : tag.getAttribute("type") === FLASH;
  }

  function swapTags(): void {
    for (const tag of [...document.querySelectorAll("object, embed")]) {
      if (!tag.isConnected || !swapped(tag)) {
        continue;
      }

      const player =
        tag.localName === "embed"
          ? make("ruffle-embed", RuffleEmbed)
          : make("ruffle-object", RuffleObject);
      for (const { name, value } of tag.attributes) {
        player.setAttribute(name, value);
      }

      for (const fallback of nested(tag).filter(swapped)) {
        fallback.remove();
      }

      player.append(...tag.children);
      tag.replaceWith(player);
    }
  }

  function begin(): void {
    // A browser with Flash is left alone; Ruffle's own plug-in is of the file name it looks for.
    const { filename } = navigator.plugins.namedItem("Shockwave Flash") ?? {
      filename: "ruffle.js",
    };
    if (filename === "ruffle.js") {
      swapTags();
      new MutationObserver(swapTags).observe(document, { childList: true, subtree: true });
    }
  }

  const source = { createPlayer: () => make("ruffle-player", Player) };
  Object.assign(window, { RufflePlayer: { config: {}, newest: () => source } });
  if (document.readyState === "loading") {
    document.addEventListener("readystatechange", begin, { once: true });
  } else {
    setTimeout(begin);
  }
}

export const ruffleScript = `(${ruffle})();`;
