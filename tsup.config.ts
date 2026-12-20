import { defineConfig } from "tsup";

export default defineConfig({
  // One file for both entries of package.json: two copies would be two `createCache`.
  entry: { index: "src/index.ts" },
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
  minify: false,
  splitting: false,
  treeshake: true,
  outDir: "dist",
  target: "es2022",
  tsconfig: "tsconfig.build.json",
});
