// What the extension's own pages, the popup and the settings, are made with.

/** An element the extension's own page is known to have. */
export function find<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`no ${selector} on the page`);
  }

  return element;
}

function button(word: string, act: () => void): HTMLButtonElement {
  const made = document.createElement("button");
  made.type = "button";
  made.className = "quiet";
  made.textContent = word;
  made.addEventListener("click", act);
  return made;
}

/** Puts a question in the place of `asker`, a button that was pressed: `act` is done at a yes. */
function ask(asker: HTMLButtonElement, question: string, act: () => Promise<void>): void {
  const group = document.createElement("span");
  group.className = "ask";
  group.role = "group";
  group.ariaLabel = question;
  const close = () => {
    group.replaceWith(asker);
    asker.focus();
  };
  const yes = button(asker.textContent, async () => {
    close();
    await act();
  });
  // Last, where the button was: a second press of that says no.
  const no = button("Cancel", close);
  group.append(question, yes, no);
  group.addEventListener("keydown", ({ key }) => key === "Escape" && close());
  asker.replaceWith(group);
  no.focus();
}

/** Has `asker` do `act` once the user has said yes to `question`. */
export function askFirst(
  asker: HTMLButtonElement,
  question: string,
  act: () => Promise<void>,
): void {
  asker.addEventListener("click", () => ask(asker, question, act));
}

export interface Item {
  text: string;
  /** What more there is to it, in a line of its own. */
  more?: string;
  remove(): Promise<void>;
}

/**
 * Shows a list whose every item has a button that says `word` and takes it away, after a `question`
 * if there is one. Who took one away with the keys is left at the next; and where none is left, at
 * the heading of the list.
 */
export function showList(
  list: HTMLUListElement,
  items: Item[],
  word: string,
  question?: string,
): void {
  const at = [...list.children].findIndex((item) => item.contains(document.activeElement));
  const buttons = items.map(({ text, remove }) => {
    const made = button(word, () => (question ? ask(made, question, remove) : void remove()));
    made.ariaLabel = `${word} ${text}`;
    return made;
  });
  list.replaceChildren(
    ...items.map(({ text, more }, i) => {
      const item = document.createElement("li");
      const what = document.createElement("span");
      what.append(text);
      if (more) {
        const small = document.createElement("small");
        small.textContent = more;
        what.append(small);
      }

      item.append(what, buttons[i]);
      return item;
    }),
  );
  if (at >= 0) {
    const heading = document.getElementById(list.getAttribute("aria-labelledby") ?? "");
    (buttons[at] ?? buttons.at(-1) ?? heading)?.focus();
  }
}
