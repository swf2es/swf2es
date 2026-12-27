// A new window's first page, sandboxed, that goes on to what the SWF opened: from an origin of no
// site, so that it comes with the cookies a link on any other site's page would bring.

/** What to open: posted, if it has a form. */
export interface Opened {
  url: string;
  form?: [name: string, value: string][];
}

const { url, form }: Opened = JSON.parse(decodeURIComponent(location.hash.slice(1)));
if (form) {
  const element = document.createElement("form");
  element.method = "POST";
  element.action = url;
  for (const [name, value] of form) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    element.append(input);
  }

  document.body.append(element);
  // One of its variables may be named "submit".
  HTMLFormElement.prototype.submit.call(element);
} else {
  location.replace(url);
}
