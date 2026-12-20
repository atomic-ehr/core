import { expect, test } from "bun:test";
import pkg from "../package.json";
import * as root from "../src";
import * as runtime from "../src/runtime";

test("the root entry and the runtime entry export the same", () => {
  expect(Object.keys(root).sort()).toEqual(Object.keys(runtime).sort());
  expect(Object.keys(root).sort()).toEqual(["createCache", "derive", "system"]);
  expect(root.createCache).toBe(runtime.createCache);
});

test("the package gives both entries one file: one copy of the code, not two", () => {
  expect(pkg.exports["./runtime"]).toEqual(pkg.exports["."]);
  expect(pkg.exports["."].import).toBe(pkg.main);
});
