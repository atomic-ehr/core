import { expect, test } from "bun:test";
import * as root from "../src";
import * as runtime from "../src/runtime";

test("the root entry and the runtime entry export the same", () => {
  expect(Object.keys(root).sort()).toEqual(Object.keys(runtime).sort());
  expect(Object.keys(root).sort()).toEqual(["createCache", "derive", "system"]);
  expect(root.createCache).toBe(runtime.createCache);
});
