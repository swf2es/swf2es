import { defineManifest } from "@crxjs/vite-plugin";
import pkg from "./package.json" with { type: "json" };

// The sandboxed player page is added in vite.config.ts.
export default defineManifest({
  manifest_version: 3,
  name: "swf2es",
  description: pkg.description,
  version: pkg.version,
  // Gives every copy the same id, the one the relay answers.
  key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmULQOrqw0rDgQri2SqsRznF07hC90U67zDCktAFHf3yVqhtD1kZkiId3/6tmPToTJc39qpsLq09ZA1OAXkLW1YexTbRp1p2oCgZXxNByQDNnAPMrYCkBvhxdJRCAlkMd0de7wXRjl2cUpJnOfsTT1LfRtz8+F1BNnso/tWvfopBiiPbbmn2rTzW6My28k5RF+64dy5+nbClFU7cKAX4HZA4LIGbJ/Solcz1csF1o7nJLqC4LTDGuXguYJPARcdBNPsshXzKkP6P1JUepg/zG4YER8pRVzryDbGKg2UdcI3l+ECUIA8FX/4JzzDq9/fpQC0vXJ8sI3EwUkiPP9dWCyQIDAQAB",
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
