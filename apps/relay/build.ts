// The relay as one file, dist/cli.js, by Rspack: what it uses of other packages is in it, and no
// more, so that it runs with node alone and nothing installed.
//
//   node apps/relay/build.ts
import { fileURLToPath } from "node:url";
import { rspack } from "@rspack/core";

const compiler = rspack({
  mode: "production",
  context: fileURLToPath(new URL(".", import.meta.url)),
  target: "node22",
  entry: { cli: "./src/cli.ts" },
  output: { module: true, chunkFormat: "module", filename: "[name].js", clean: true },
  resolve: { extensions: [".ts", ".js"] },
  // ws runs without these two, and looks for them as it starts.
  externals: {
    bufferutil: "node-commonjs bufferutil",
    "utf-8-validate": "node-commonjs utf-8-validate",
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        loader: "builtin:swc-loader",
        options: { jsc: { parser: { syntax: "typescript" }, target: "es2023" } },
        type: "javascript/auto",
      },
    ],
  },
  devtool: false,
  performance: { hints: false },
});

compiler.run((error, stats) => {
  if (error || !stats || stats.hasErrors()) {
    console.error(error ?? stats?.toString({ colors: false, all: false, errors: true }));
    process.exitCode = 1;
  }

  compiler.close(() => {});
});
