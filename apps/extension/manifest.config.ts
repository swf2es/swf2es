import { defineManifest } from "@crxjs/vite-plugin";
import pkg from "./package.json" with { type: "json" };

// The sandboxed player page is added in vite.config.ts.
export default defineManifest({
  manifest_version: 3,
  name: "swf2es",
  description: pkg.description,
  version: pkg.version,
  // Local Network Access, which src/background/cross-site.ts relies on.
  minimum_chrome_version: "142",
  icons: { 128: "icon.png" },
  action: { default_icon: { 128: "icon.png" }, default_popup: "src/popup/index.html" },
  background: { service_worker: "src/background/main.ts", type: "module" },
  content_scripts: [
    {
      js: ["src/content/main.ts"],
      matches: ["http://*/*", "https://*/*"],
      run_at: "document_start",
      all_frames: true,
    },
  ],
  permissions: ["storage", "scripting"],
  host_permissions: ["http://*/*", "https://*/*"],
});
