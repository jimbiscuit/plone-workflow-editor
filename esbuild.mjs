import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");
const tests = process.argv.includes("--tests");

/** @type {import("esbuild").BuildOptions} */
const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: true,
  external: ["vscode"],
  logLevel: "info",
};

const options = tests
  ? {
      ...common,
      entryPoints: ["test/integration/runTest.ts", "test/integration/smoke.ts"],
      outdir: "dist/test",
      external: ["vscode", "@vscode/test-electron"],
    }
  : {
      ...common,
      entryPoints: ["src/extension/extension.ts"],
      outfile: "dist/extension.js",
    };

if (watch) {
  const context = await esbuild.context(options);
  await context.watch();
} else {
  await esbuild.build(options);
}
