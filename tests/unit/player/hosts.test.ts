import assert from "node:assert/strict";
import { test } from "node:test";
import {
  browserNavigate,
  type FetchRequest,
  type OpenedPage,
} from "../../../packages/player/dist/hosts.js";

/** A window and document that record what the browser's default would open and submit. */
function stubBrowser(t: { after: (fn: () => void) => void }) {
  const opened: [string, string][] = [];
  const submitted: {
    method: string;
    rel: string;
    action: string;
    target: string;
    fields: [string, string][];
  }[] = [];
  const saved = ["open", "document", "location"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor);
      } else {
        delete (globalThis as Record<string, unknown>)[name];
      }
    }
  });

  interface Form {
    method: string;
    rel: string;
    action: string;
    target: string;
  }
  const inPage = new Set<unknown>();
  const body = { append: (form: Form) => inPage.add(form) };
  const document = {
    body: body as typeof body | null,
    createElement: () => {
      const fields: [string, string][] = [];
      return {
        style: {},
        // As a browser's form has each of its fields by name, over its own methods.
        append(this: object, field: { name: string; value: string }) {
          fields.push([field.name, field.value]);
          Object.defineProperty(this, field.name, { value: field, configurable: true });
        },
        submit(this: Form) {
          assert.ok(inPage.has(this), "submitted outside the page");
          const { method, rel, action, target } = this;
          submitted.push({ method, rel, action, target, fields });
        },
        remove(this: Form) {
          inPage.delete(this);
        },
      };
    },
  };
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("open", (url: string, target: string) => opened.push([url, target]));
  define("document", document);
  define("location", { href: "https://page.test/player/index.html" });
  return { opened, submitted, inPage, document };
}

const request = (url: string, method = "GET", body: string | null = null): FetchRequest => ({
  url,
  method,
  headers: [],
  body: body === null ? null : new TextEncoder().encode(body),
});

test("the browser's default opens only http and https, and never in the page's own frames", (t) => {
  const { opened, submitted } = stubBrowser(t);
  const navigate = browserNavigate();
  assert.ok(navigate);

  for (const url of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    " \tjavascript:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "blob:https://page.test/x",
    "file:///etc/passwd",
  ]) {
    navigate(request(url), "_blank");
    navigate(request(url, "POST", "a=1"), "_blank");
  }

  for (const target of ["_self", "_SELF", "_parent", "_top", ""]) {
    navigate(request("https://other.test/"), target);
  }

  navigate(request("https://other.test/form", "POST", "a=1"), "_top");
  assert.deepEqual(opened, []);
  assert.deepEqual(submitted, []);

  navigate(request("https://other.test/a"), null);
  navigate(request("c.html"), "_BLANK");
  assert.deepEqual(opened, [
    ["https://other.test/a", "_blank"],
    ["https://page.test/player/c.html", "_blank"],
  ]);
});

test("the browser's default posts variables named as a form's own methods", (t) => {
  const { submitted, inPage } = stubBrowser(t);
  const navigate = browserNavigate();
  assert.ok(navigate);

  navigate(request("https://other.test/", "POST", "append=1&submit=2&remove=3&last=4"), null);
  assert.deepEqual(submitted[0]?.fields, [
    ["append", "1"],
    ["submit", "2"],
    ["remove", "3"],
    ["last", "4"],
  ]);
  assert.equal(inPage.size, 0);
});

// A name would reach the window or frame of that name, the page's own among them, noopener or not.
test("the browser's default opens a named target as a new window", (t) => {
  const { opened, submitted } = stubBrowser(t);
  const navigate = browserNavigate();
  assert.ok(navigate);

  navigate(request("https://other.test/a"), "main");
  navigate(request("https://other.test/form", "POST", "a=1"), "f");
  assert.deepEqual(opened, [["https://other.test/a", "_blank"]]);
  assert.deepEqual(
    submitted.map(({ action, target }) => [action, target]),
    [["https://other.test/form", "_blank"]],
  );
});

test("the browser's default posts any body as form data, and nothing before the page has a body", (t) => {
  const { submitted, document } = stubBrowser(t);
  const navigate = browserNavigate();
  assert.ok(navigate);

  navigate(request("https://other.test/form", "POST", "a=1&b=x%20y"), "_blank");
  navigate(request("https://other.test/json", "POST", '{"a":1}'), null);
  assert.deepEqual(submitted, [
    {
      method: "POST",
      rel: "noopener",
      action: "https://other.test/form",
      target: "_blank",
      fields: [
        ["a", "1"],
        ["b", "x y"],
      ],
    },
    {
      method: "POST",
      rel: "noopener",
      action: "https://other.test/json",
      target: "_blank",
      fields: [['{"a":1}', ""]],
    },
  ]);

  document.body = null;
  assert.doesNotThrow(() => navigate(request("https://other.test/form", "POST", "a=1"), "_blank"));
  assert.equal(submitted.length, 2);
});

test("a host opens the default's pages itself, under the same rules, with no window either", () => {
  const opened: OpenedPage[] = [];
  const navigate = browserNavigate((page) => opened.push(page));
  assert.ok(navigate);

  navigate(request("https://other.test/a?b"), null);
  navigate(request("http://other.test/", "POST", "submit=1&b=x%20y&b=2"), "main");
  navigate(request("https://other.test/", "POST"), "_blank");
  for (const [url, target] of [
    ["https://other.test/", "_top"],
    ["https://other.test/", ""],
    ["javascript:alert(1)", "_blank"],
    ["no address", "_blank"],
  ]) {
    navigate(request(url), target);
    navigate(request(url, "POST", "a=1"), target);
  }

  assert.deepEqual(opened, [
    { url: "https://other.test/a?b", form: null },
    {
      url: "http://other.test/",
      form: [
        ["submit", "1"],
        ["b", "x y"],
        ["b", "2"],
      ],
    },
    { url: "https://other.test/", form: null },
  ]);
});
