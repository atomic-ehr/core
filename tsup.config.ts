import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", "runtime/index": "src/runtime/index.ts" },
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
