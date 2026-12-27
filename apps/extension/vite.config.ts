import { fileURLToPath } from "node:url";
import { type CrxPlugin, crx } from "@crxjs/vite-plugin";
import { defineConfig } from "vite";
import manifest from "./manifest.config.ts";
import { prepare } from "./prepare.ts";

/**
 * Adds the sandboxed player page to the finished manifest. CRXJS would take a page it knows of for
 * one of its own and serve it from the dev server, which a sandboxed frame cannot reach; added
 * here, the page and the player are plain files (prepare.ts), the same in dev and in a build.
 */
const sandboxedPlayer: CrxPlugin = {
  name: "sandboxed-player",
  enforce: "post",
  renderCrxManifest(manifest) {
    manifest.sandbox = { pages: ["player/player.html"] };
    manifest.content_security_policy = {
      ...(manifest.content_security_policy as object | undefined),
      sandbox:
        "sandbox allow-scripts allow-pointer-lock allow-popups allow-popups-to-escape-sandbox allow-forms; " +
        "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:",
    };
    manifest.web_accessible_resources = [
      ...(manifest.web_accessible_resources ?? []),
      {
        resources: ["player/*", "swf2es/*"],
        matches: ["http://*/*", "https://*/*"],
        use_dynamic_url: false,
      },
    ];
    return manifest;
  },
};

export default defineConfig({
  publicDir: prepare(),
  resolve: {
    alias: { "node:net": fileURLToPath(new URL("./src/background/node-net.ts", import.meta.url)) },
  },
  // Opened by the worker, so the manifest does not name it.
  build: {
    outDir: "dist/extension",
    rollupOptions: { input: { prompt: "src/prompt/index.html" } },
  },
  plugins: [crx({ manifest }), sandboxedPlayer],
  server: {
    port: 5188,
    strictPort: true,
    // An extension page's own address has no port to find the dev server by.
    hmr: { clientPort: 5188 },
    cors: { origin: [/^chrome-extension:\/\//] },
  },
});
