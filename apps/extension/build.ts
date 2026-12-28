// The extension, built by Rspack into dist/extension/, a folder to load unpacked or to zip:
// static/ as it is, manifest.json among it, given the package's version; the scripts of src/;
// and swf2es/, the browser build (packages/swf2es) without its source maps. Manifest V3 forbids
// remote code, so all that a player may load is shipped. Run after `pnpm build`, which makes the
// browser build:
//
//   node apps/extension/build.ts [--watch]
//
// --watch builds again as the sources change, and builds the same: there are no looser settings
// for development that could be shipped by mistake.
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type MultiStats, type RspackOptions, type RuleSetRule, rspack } from "@rspack/core";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = `${here}dist/extension`;
// Its own folder, as --watch does not look for changes below node_modules.
const browserBuild = `${realpathSync(`${here}node_modules/swf2es`)}/`;
if (!existsSync(`${browserBuild}dist/swf2es.js`)) {
  throw new Error("the browser build is missing: run pnpm build first");
}

rmSync(dist, { recursive: true, force: true });

const { version, description } = JSON.parse(readFileSync(`${here}package.json`, "utf8"));
const manifest = (text: string | Buffer) =>
  JSON.stringify({ ...JSON.parse(String(text)), version, description }, null, 2);

const typescript: RuleSetRule = {
  test: /\.ts$/,
  loader: "builtin:swc-loader",
  options: { jsc: { parser: { syntax: "typescript" }, target: "es2023" } },
  type: "javascript/auto",
};
const common: RspackOptions = {
  mode: "production",
  context: here,
  target: ["web", "es2023"],
  resolve: { extensions: [".ts", ".js"] },
  module: { rules: [typescript] },
  devtool: false,
  performance: { hints: false },
};

const compiler = rspack([
  {
    ...common,
    // Classic scripts, as Chrome runs those among a page's: each one function, all in one file.
    entry: {
      background: "./src/background/main.ts",
      content: "./src/content/main.ts",
      "ruffle-tags": "./src/content/ruffle-tags.ts",
      "page/ruffle": "./src/page/ruffle.ts",
    },
    output: { path: dist, filename: "[name].js", iife: true },
  },
  {
    ...common,
    // Modules of the extension's own pages.
    entry: {
      "player/frame": "./src/player/frame.ts",
      "player/open": "./src/player/open.ts",
      "player/player": "./src/player/player.ts",
      "popup/popup": "./src/popup/main.ts",
      "popup/question": "./src/popup/question.ts",
      "settings/settings": "./src/settings/main.ts",
    },
    output: { path: dist, filename: "[name].js", module: true, chunkFormat: "module" },
    // The player is the browser build's, whose files find one another beside it.
    externals: { "@swf2es/web": "module ../swf2es/swf2es.js" },
    plugins: [
      new rspack.CopyRspackPlugin({
        // `minimized` keeps Rspack from making its own of a style sheet or of the browser build.
        patterns: [
          {
            from: "static",
            globOptions: { ignore: ["**/manifest.json"] },
            info: { minimized: true },
          },
          { from: "static/manifest.json", transform: manifest },
          {
            from: `${browserBuild}dist`,
            to: "swf2es",
            globOptions: { ignore: ["**/*.map", "**/.tsbuildinfo", "**/polyfill.js"] },
            info: { minimized: true },
          },
          { from: `${browserBuild}LICENSE`, to: "[name][ext]" },
          { from: `${browserBuild}LICENSE.third-party`, to: "[name][ext]" },
        ],
      }),
    ],
  },
]);

/** Tells of a build; whether it went well. */
function report(error: Error | null, stats?: MultiStats): boolean {
  if (error || !stats) {
    console.error(error);
    return false;
  }

  const bad = stats.hasErrors();
  console.log(stats.toString({ colors: false, all: false, errors: true, warnings: true }));
  console.log(bad ? "not built" : `built ${dist}`);
  return !bad;
}

if (process.argv.includes("--watch")) {
  compiler.watch({}, report);
} else {
  compiler.run((error, stats) => {
    if (!report(error, stats)) {
      process.exitCode = 1;
    }

    compiler.close(() => {});
  });
}
