import { expect, test } from "bun:test";
import type { AtomicContext, Validator } from "../src";

// The extension points are interfaces: a declaration elsewhere is merged into them.
declare module "../src" {
  interface AtomicContextExtensions {
    tenant?: { id: string };
  }
  interface ValidatorExtensions {
    validateWithRules?(rules: string[]): boolean;
  }
}

test("AtomicContextExtensions and a service's Extensions take merged declarations", () => {
  const tenant: AtomicContext["tenant"] = { id: "t1" };
  const rules: Validator["validateWithRules"] = (list) => list.length > 0;
  expect(tenant?.id).toBe("t1");
  expect(rules?.(["a"])).toBe(true);
});
