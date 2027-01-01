// Where codegen.wasm is, for a page whose bundler serves it: written in the
// form by which webpack, Rspack and Vite find a file, copy it into the build
// and put its URL here, and relative, as the dependencies Vite's dev server
// bundles ahead have no other. A page under an import map asks that instead.

// All this module needs of a browser, whose types this package goes without.
declare const URL: new (url: string, base: string) => { readonly href: string };

export const codegenUrl: string = new URL(
  "./codegen.wasm",
  (import.meta as unknown as { url: string }).url,
).href;
