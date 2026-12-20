import { describe, expect, test } from "bun:test";
import {
  type Canonicals,
  type Ctx,
  createCache,
  derive,
  type Schemas,
  system,
  type Validator,
} from "../src/runtime";

const defer = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe("cache: a namespace", () => {
  const space = (options?: { ttl?: number; errorTtl?: number; max?: number }) =>
    createCache().namespace<string>("schemas", { max: 100, ...options });

  test("set, get, has, delete — all asynchronous", async () => {
    const schemas = space();
    expect(schemas.get("a")).toBeInstanceOf(Promise);
    expect(await schemas.get("a")).toBeUndefined();
    expect(await schemas.has("a")).toBe(false);
    await schemas.set("a", "A");
    expect(await schemas.get("a")).toBe("A");
    expect(await schemas.has("a")).toBe(true);
    expect(await schemas.delete("a")).toBe(true);
    expect(await schemas.delete("a")).toBe(false);
    expect(await schemas.get("a")).toBeUndefined();
  });

  test("getOrSet loads once and keeps the value", async () => {
    const schemas = space();
    let loaded = 0;
    const load = async () => `v${++loaded}`;
    expect(await schemas.getOrSet("a", load)).toBe("v1");
    expect(await schemas.getOrSet("a", load)).toBe("v1");
    expect(await schemas.get("a")).toBe("v1");
    expect(loaded).toBe(1);
  });

  test("a loader may answer without a promise", async () => {
    const schemas = space();
    expect(await schemas.getOrSet("a", () => "plain")).toBe("plain");
    expect(await schemas.get("a")).toBe("plain");
  });

  test("undefined is given back and not kept: asked again next time", async () => {
    const maybe = createCache().namespace<string | undefined>("maybe", {
      max: 10,
    });
    let loaded = 0;
    const load = async () => {
      loaded++;
      return undefined;
    };
    expect(await maybe.getOrSet("a", load)).toBeUndefined();
    expect(await maybe.getOrSet("a", load)).toBeUndefined();
    expect(loaded).toBe(2);
    expect(await maybe.has("a")).toBe(false);
    // @ts-expect-error undefined is not a value of a namespace: Schema | undefined keeps Schema
    await expect(maybe.set("a", undefined)).rejects.toThrow("undefined");
    // A loader that may not know gives V | undefined; one that always knows gives V.
    const known: string = await maybe.getOrSet("b", () => "B");
    const unknown: string | undefined = await maybe.getOrSet("c", load);
    expect([known, unknown]).toEqual(["B", undefined]);
  });

  test("the same key at once is loaded once", async () => {
    const schemas = space();
    const gate = defer<string>();
    let loaded = 0;
    const load = () => {
      loaded++;
      return gate.promise;
    };
    const first = schemas.getOrSet("a", load);
    const second = schemas.getOrSet("a", load);
    gate.resolve("A");
    expect(await Promise.all([first, second])).toEqual(["A", "A"]);
    expect(loaded).toBe(1);
    expect(createCache().stats()).toEqual([]);
  });

  test("the same key asked inside the loader, before its first await, starts no second load", async () => {
    const schemas = space();
    let loaded = 0;
    let inner: Promise<string> | undefined;
    const load = (): Promise<string> => {
      loaded++;
      if (loaded === 1) inner = schemas.getOrSet("a", load);
      return Promise.resolve("A");
    };
    expect(await schemas.getOrSet("a", load)).toBe("A");
    expect(await inner).toBe("A");
    expect(loaded).toBe(1);
  });

  test("at most max keys: the least recently used goes first", async () => {
    const schemas = space({ max: 2 });
    const asked: string[] = [];
    const load = (key: string) => async () => {
      asked.push(key);
      return key;
    };
    await schemas.getOrSet("a", load("a"));
    await schemas.getOrSet("b", load("b"));
    await schemas.getOrSet("a", load("a")); // a is used last
    await schemas.getOrSet("c", load("c")); // b goes
    await schemas.getOrSet("a", load("a"));
    await schemas.getOrSet("b", load("b"));
    expect(asked).toEqual(["a", "b", "c", "b"]);
  });

  test("set over a kept key does not push another key out", async () => {
    const schemas = space({ max: 2 });
    await schemas.set("a", "A");
    await schemas.set("b", "B");
    await schemas.set("b", "B2");
    expect(await schemas.get("a")).toBe("A");
    expect(await schemas.get("b")).toBe("B2");
  });
});

describe("cache: errors", () => {
  test("an error is the error of everyone waiting, and is not kept by default", async () => {
    const schemas = createCache().namespace<string>("schemas", { max: 10 });
    const gate = defer<string>();
    let loaded = 0;
    const load = () => {
      loaded++;
      return gate.promise;
    };
    const first = schemas.getOrSet("a", load);
    const second = schemas.getOrSet("a", load);
    gate.reject(new Error("down"));
    const [one, two] = await Promise.allSettled([first, second]);
    expect(one).toMatchObject({ status: "rejected" });
    expect(two).toMatchObject({ status: "rejected" });
    expect((one as PromiseRejectedResult).reason).toBe(
      (two as PromiseRejectedResult).reason,
    );
    expect(loaded).toBe(1);
    expect(await schemas.has("a")).toBe(false);
    expect(await schemas.getOrSet("a", async () => "A")).toBe("A");
  });

  test("a loader that throws before it returns a promise is an error of the call, not kept", async () => {
    const schemas = createCache().namespace<string>("schemas", { max: 10 });
    await expect(
      schemas.getOrSet("a", () => {
        throw new Error("at once");
      }),
    ).rejects.toThrow("at once");
    expect(await schemas.getOrSet("a", async () => "A")).toBe("A");
  });

  test("errorTtl keeps an error and throws it again until it expires", async () => {
    let time = 1000;
    const schemas = createCache({ now: () => time }).namespace<string>(
      "schemas",
      { max: 10, errorTtl: 500 },
    );
    let loaded = 0;
    const load = async () => {
      loaded++;
      if (loaded === 1) throw new Error("down");
      return "A";
    };
    await expect(schemas.getOrSet("a", load)).rejects.toThrow("down");
    time += 499;
    await expect(schemas.getOrSet("a", load)).rejects.toThrow("down");
    await expect(schemas.get("a")).rejects.toThrow("down");
    expect(await schemas.has("a")).toBe(true);
    expect(loaded).toBe(1);
    time += 1;
    expect(await schemas.has("a")).toBe(false);
    expect(await schemas.getOrSet("a", load)).toBe("A");
    expect(loaded).toBe(2);
  });

  test("errorTtl as a function: one error is kept, another is not", async () => {
    const time = 0;
    const schemas = createCache({ now: () => time }).namespace<string>(
      "schemas",
      {
        max: 10,
        errorTtl: (error) =>
          (error as { code?: string }).code === "NOT_FOUND" ? 1000 : 0,
      },
    );
    let loaded = 0;
    const fail = (code: string) => async () => {
      loaded++;
      throw Object.assign(new Error(code), { code });
    };
    await expect(schemas.getOrSet("a", fail("NOT_FOUND"))).rejects.toThrow();
    await expect(schemas.getOrSet("a", fail("NOT_FOUND"))).rejects.toThrow();
    expect(loaded).toBe(1);
    await expect(schemas.getOrSet("b", fail("TIMEOUT"))).rejects.toThrow();
    await expect(schemas.getOrSet("b", fail("TIMEOUT"))).rejects.toThrow();
    expect(loaded).toBe(3);
  });

  test("set over a kept error replaces it", async () => {
    const schemas = createCache().namespace<string>("schemas", {
      max: 10,
      errorTtl: 1000,
    });
    await expect(
      schemas.getOrSet("a", async () => {
        throw new Error("down");
      }),
    ).rejects.toThrow("down");
    await schemas.set("a", "A");
    expect(await schemas.get("a")).toBe("A");
  });
});

describe("cache: ttl", () => {
  test("a value is kept for ttl; by default until it is cleared", async () => {
    let time = 0;
    const cache = createCache({ now: () => time });
    const short = cache.namespace<string>("short", { max: 10, ttl: 100 });
    const forever = cache.namespace<string>("forever", { max: 10 });
    await short.set("a", "A");
    await forever.set("a", "A");
    time = 99;
    expect(await short.get("a")).toBe("A");
    time = 100;
    expect(await short.get("a")).toBeUndefined();
    expect(await short.has("a")).toBe(false);
    time = 1e12;
    expect(await forever.get("a")).toBe("A");
  });

  test("ttl as a function of the value; ttl of one call wins; 0 is not kept", async () => {
    let time = 0;
    const schemas = createCache({ now: () => time }).namespace<string>(
      "schemas",
      { max: 10, ttl: (value) => (value === "miss" ? 10 : 1000) },
    );
    await schemas.getOrSet("found", async () => "hit");
    await schemas.getOrSet("lost", async () => "miss");
    await schemas.getOrSet("once", async () => "hit", { ttl: 0 });
    await schemas.set("brief", "hit", { ttl: 5 });
    expect(await schemas.has("once")).toBe(false);
    time = 5;
    expect(await schemas.has("brief")).toBe(false);
    time = 10;
    expect(await schemas.has("lost")).toBe(false);
    expect(await schemas.has("found")).toBe(true);
  });

  test("a ttl that is not milliseconds is an error, and nothing is kept", async () => {
    const cache = createCache();
    expect(() => cache.namespace("x", { max: 1, ttl: -1 })).toThrow(
      "milliseconds",
    );
    expect(() =>
      cache.namespace("y", { max: 1, errorTtl: Number.NaN }),
    ).toThrow("milliseconds");
    const schemas = cache.namespace<string>("schemas", {
      max: 10,
      ttl: () => -5,
    });
    await expect(schemas.getOrSet("a", async () => "A")).rejects.toThrow(
      "milliseconds",
    );
    expect(await schemas.has("a")).toBe(false);
  });
});

describe("cache: clear and delete against a load in the air", () => {
  test("a value that lands after clear goes to who asked and is not kept", async () => {
    const cache = createCache();
    const schemas = cache.namespace<string>("schemas", { max: 10 });
    const gate = defer<string>();
    const asked = schemas.getOrSet("a", () => gate.promise);
    await cache.clear();
    gate.resolve("old");
    expect(await asked).toBe("old");
    expect(await schemas.has("a")).toBe(false);
    expect(await schemas.getOrSet("a", async () => "new")).toBe("new");
  });

  test("an error that lands after clear is not kept, whatever errorTtl says", async () => {
    const schemas = createCache().namespace<string>("schemas", {
      max: 10,
      errorTtl: 1000,
    });
    const gate = defer<string>();
    const asked = schemas.getOrSet("a", () => gate.promise);
    await schemas.clear();
    gate.reject(new Error("down"));
    await expect(asked).rejects.toThrow("down");
    expect(await schemas.has("a")).toBe(false);
  });

  test("clear or delete inside the loader, before its first await: the value is not kept", async () => {
    const schemas = createCache().namespace<string>("schemas", { max: 10 });
    expect(
      await schemas.getOrSet("a", () => {
        void schemas.clear();
        return "A";
      }),
    ).toBe("A");
    expect(await schemas.has("a")).toBe(false);
    expect(
      await schemas.getOrSet("b", () => {
        void schemas.delete("b");
        return "B";
      }),
    ).toBe("B");
    expect(await schemas.has("b")).toBe(false);
  });

  test("deleteWhere forgets the matching keys, also one in the air", async () => {
    const schemas = createCache().namespace<string>("schemas", { max: 10 });
    await schemas.set("pkg1|a", "A");
    await schemas.set("pkg2|a", "A");
    const gate = defer<string>();
    const asked = schemas.getOrSet("pkg1|b", () => gate.promise);
    expect(await schemas.deleteWhere((key) => key.startsWith("pkg1|"))).toBe(1);
    gate.resolve("B");
    expect(await asked).toBe("B");
    expect(await schemas.has("pkg1|a")).toBe(false);
    expect(await schemas.has("pkg1|b")).toBe(false);
    expect(await schemas.has("pkg2|a")).toBe(true);
  });

  test("set while the key is being loaded: what was set stays", async () => {
    const schemas = createCache().namespace<string>("schemas", { max: 10 });
    const gate = defer<string>();
    const asked = schemas.getOrSet("a", () => gate.promise);
    await schemas.set("a", "set");
    gate.resolve("loaded");
    expect(await asked).toBe("loaded");
    expect(await schemas.get("a")).toBe("set");
  });
});

describe("cache: review of 43d2da4", () => {
  test("a load that has landed does not answer for a value that expired since", async () => {
    let time = 0;
    const space = createCache({ now: () => time }).namespace<number>("x", {
      max: 1,
      ttl: 1,
    });
    const first = space.getOrSet("k", () => 1);
    await Promise.resolve();
    expect(await space.get("k")).toBe(1);
    time = 2;
    expect(await space.getOrSet("k", () => 2)).toBe(2);
    expect(await first).toBe(1);
  });

  test("a load that has landed does not answer for a value that was evicted since", async () => {
    const space = createCache().namespace<number>("x", { max: 1 });
    const first = space.getOrSet("k", () => 1);
    await Promise.resolve();
    await space.set("other", 9); // k goes: max is 1
    expect(await space.getOrSet("k", () => 2)).toBe(2);
    expect(await first).toBe(1);
  });

  test("a load that has landed does not answer for an error that expired since", async () => {
    let time = 0;
    const space = createCache({ now: () => time }).namespace<number>("x", {
      max: 1,
      errorTtl: 1,
    });
    const first = space.getOrSet("k", () => {
      throw new Error("down");
    });
    first.catch(() => {});
    await Promise.resolve();
    expect(await space.has("k")).toBe(true);
    time = 2;
    expect(await space.getOrSet("k", () => 2)).toBe(2);
    await expect(first).rejects.toThrow("down");
  });

  test("a value that is not kept: who waited gets it, who asks after it loads again", async () => {
    const space = createCache().namespace<number | undefined>("x", { max: 1 });
    const gate = defer<undefined>();
    let loaded = 0;
    const load = () => {
      loaded++;
      return gate.promise;
    };
    const first = space.getOrSet("k", load);
    const second = space.getOrSet("k", load);
    gate.resolve(undefined);
    expect(await Promise.all([first, second])).toEqual([undefined, undefined]);
    expect(loaded).toBe(1);
    await space.getOrSet("k", async () => undefined);
    expect(space.name).toBe("x");
  });

  test("a load is out of the air the moment its value or its error is kept", async () => {
    // The clock is read when something is kept: nothing is in the air at that moment.
    const seen: number[] = [];
    const cache = createCache({
      now: () => {
        seen.push(cache.stats()[0]?.inflight ?? -1);
        return 0;
      },
    });
    const space = cache.namespace<number>("x", { max: 2, errorTtl: 1000 });
    await space.getOrSet("value", async () => 1);
    await expect(
      space.getOrSet("error", async () => {
        throw new Error("down");
      }),
    ).rejects.toThrow("down");
    expect(seen).toEqual([0, 0]);
  });

  test("the defaults said out loud are the same options", () => {
    const cache = createCache();
    const first = cache.namespace<number>("x", { max: 1 });
    expect(
      cache.namespace<number>("x", {
        max: 1,
        ttl: Number.POSITIVE_INFINITY,
        errorTtl: 0,
      }),
    ).toBe(first);
    expect(() => cache.namespace<number>("x", { max: 1, errorTtl: 1 })).toThrow(
      "other options",
    );
  });
});

describe("cache: review of 89a68d4", () => {
  test("a set made from the ttl function wins over the load that asked it", async () => {
    const space = createCache().namespace<number>("x", { max: 10 });
    const loaded = await space.getOrSet("k", () => 1, {
      ttl: () => {
        void space.set("k", 2);
        return 10_000;
      },
    });
    expect(loaded).toBe(1);
    expect(await space.get("k")).toBe(2);
  });

  test("a delete made from the errorTtl function: the error is not kept", async () => {
    const space = createCache().namespace<number>("x", { max: 10 });
    await expect(
      space.getOrSet(
        "k",
        async () => {
          throw new Error("down");
        },
        {
          errorTtl: () => {
            void space.delete("k");
            return 10_000;
          },
        },
      ),
    ).rejects.toThrow("down");
    expect(await space.has("k")).toBe(false);
  });

  test("a ttl function that throws: the key is not left in the air", async () => {
    const cache = createCache();
    const space = cache.namespace<number>("x", { max: 10 });
    await expect(
      space.getOrSet("k", () => 1, {
        ttl: () => {
          throw new Error("bad ttl");
        },
      }),
    ).rejects.toThrow("bad ttl");
    expect(cache.stats()[0]?.inflight).toBe(0);
    expect(await space.getOrSet("k", () => 2)).toBe(2);
  });

  test("a loader that throws before it returns is joined like one that rejects", async () => {
    const space = createCache().namespace<number>("x", { max: 10 });
    let loaded = 0;
    const load = (): number => {
      loaded++;
      throw new Error("down");
    };
    const both = await Promise.allSettled([
      space.getOrSet("k", load),
      space.getOrSet("k", load),
    ]);
    expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(loaded).toBe(1);
  });

  test("a wrong ttl of one call is an error before the load, and on a hit too", async () => {
    const space = createCache().namespace<number>("x", { max: 10 });
    let loaded = 0;
    const load = () => ++loaded;
    await expect(space.getOrSet("k", load, { ttl: -5 })).rejects.toThrow(
      "milliseconds",
    );
    await expect(
      space.getOrSet("k", load, { errorTtl: Number.NaN }),
    ).rejects.toThrow("milliseconds");
    expect(loaded).toBe(0);
    await space.set("k", 1);
    await expect(space.getOrSet("k", load, { ttl: -5 })).rejects.toThrow(
      "milliseconds",
    );
  });

  test("a hit is of the type of the namespace, whatever the loader of this call gives", async () => {
    const space = createCache().namespace<number | string>("x", { max: 10 });
    await space.set("k", "kept");
    const hit: number | string = await space.getOrSet("k", () => 1);
    // @ts-expect-error the loader gives a number, the namespace may answer a string
    const narrow: number = await space.getOrSet("k", () => 1);
    expect([hit, narrow]).toEqual(["kept", "kept"]);
  });
});

describe("cache: namespaces", () => {
  test("two namespaces share no keys; clear of one leaves the other", async () => {
    const cache = createCache();
    const schemas = cache.namespace<string>("fhirschema.schemas", { max: 10 });
    const parsed = cache.namespace<string>("fhirpath.parsed", { max: 10 });
    await schemas.set("a", "schema");
    await parsed.set("a", "ast");
    expect(await schemas.get("a")).toBe("schema");
    expect(await parsed.get("a")).toBe("ast");
    await schemas.clear();
    expect(await schemas.has("a")).toBe(false);
    expect(await parsed.get("a")).toBe("ast");
    await cache.clear();
    expect(await parsed.has("a")).toBe(false);
  });

  test("the name is the identity: taken again it is the same; with other options it is an error", () => {
    const cache = createCache();
    const ttl = () => 5;
    const first = cache.namespace<string>("schemas", { max: 10, ttl });
    expect(cache.namespace<string>("schemas", { max: 10, ttl })).toBe(first);
    expect(() => cache.namespace<string>("schemas", { max: 11, ttl })).toThrow(
      "other options",
    );
    expect(() =>
      cache.namespace<string>("schemas", { max: 10, ttl: () => 5 }),
    ).toThrow("other options");
  });

  test("two caches share nothing", async () => {
    const a = createCache().namespace<string>("schemas", { max: 10 });
    const b = createCache().namespace<string>("schemas", { max: 10 });
    await a.set("k", "A");
    expect(await b.get("k")).toBeUndefined();
  });

  test("a namespace without a name or a size is an error", () => {
    const cache = createCache();
    expect(() => cache.namespace("", { max: 1 })).toThrow("has a name");
    expect(() => cache.namespace("x", { max: 0 })).toThrow("positive integer");
    expect(() => cache.namespace("x", undefined as never)).toThrow(
      "positive integer",
    );
  });

  test("a promise is refused as a value, by type and at run time", async () => {
    const cache = createCache();
    // @ts-expect-error a namespace of promises has no value to set
    cache.namespace<Promise<string>>("p", { max: 1 }).set("a", "x");
    const loose = cache.namespace<unknown>("loose", { max: 10 });
    await expect(
      loose.set("a", Promise.reject(new Error("kept for ever"))),
    ).rejects.toThrow("a promise is not kept");
    expect(await loose.has("a")).toBe(false);
  });

  test("a key that is not a string is an error", async () => {
    const schemas = createCache().namespace<string>("schemas", { max: 10 });
    await expect(schemas.get(1 as never)).rejects.toThrow("must be a string");
    await expect(
      schemas.getOrSet({} as never, async () => "A"),
    ).rejects.toThrow("must be a string");
  });

  test("stats: hits, misses, joined, size, in flight — by namespace", async () => {
    const cache = createCache();
    const schemas = cache.namespace<string>("schemas", { max: 10 });
    const gate = defer<string>();
    const first = schemas.getOrSet("a", () => gate.promise);
    const second = schemas.getOrSet("a", () => gate.promise);
    expect(cache.stats()).toEqual([
      { name: "schemas", hits: 0, misses: 1, joined: 1, size: 0, inflight: 1 },
    ]);
    gate.resolve("A");
    await Promise.all([first, second]);
    await schemas.get("a");
    expect(cache.stats()).toEqual([
      { name: "schemas", hits: 1, misses: 1, joined: 1, size: 1, inflight: 0 },
    ]);
  });
});

describe("system", () => {
  test("steps run in order, each sees the ports before it; the context is frozen", async () => {
    const order: string[] = [];
    const { ctx, destroy } = await system()
      .use(() => ({ cache: createCache() }), {
        destroy: () => void order.push("-cache"),
      })
      .use(
        async (c) => {
          order.push(`fcm sees ${Object.keys(c)}`);
          return { fcm: { name: "fcm", cache: c.cache } };
        },
        { destroy: () => void order.push("-fcm") },
      )
      .use((c) => ({ fhirschema: { from: c.fcm.name } }))
      .start();
    expect(ctx.fhirschema.from).toBe("fcm");
    expect(ctx.fcm.cache).toBe(ctx.cache);
    expect(Object.isFrozen(ctx)).toBe(true);
    await destroy();
    await destroy();
    expect(order).toEqual(["fcm sees cache", "-fcm", "-cache"]);
  });

  test("a step that fails closes the ones before it and its error is thrown", async () => {
    const order: string[] = [];
    const starting = system()
      .use(() => ({ a: 1 }), { destroy: () => void order.push("-a") })
      .use(() => ({ b: 2 }), { destroy: () => void order.push("-b") })
      .use((): { c: number } => {
        throw new Error("c failed");
      })
      .start();
    await expect(starting).rejects.toThrow("c failed");
    expect(order).toEqual(["-b", "-a"]);
  });

  test("a port given twice is an error", async () => {
    await expect(
      system()
        .use(() => ({ fcm: 1 }))
        .use(() => ({ fcm: 2 }))
        .start(),
    ).rejects.toThrow('the port "fcm" is already given');
  });

  test("a step whose port is already given is closed too, in reverse order", async () => {
    const order: number[] = [];
    await expect(
      system()
        .use(() => ({ a: 1 }), { destroy: (p) => void order.push(p.a) })
        .use(() => ({ a: 2 }), { destroy: (p) => void order.push(p.a) })
        .start(),
    ).rejects.toThrow('the port "a" is already given');
    expect(order).toEqual([2, 1]);
  });

  test("a port named by a symbol is a port: given twice is an error", async () => {
    const port = Symbol("port");
    await expect(
      system()
        .use(() => ({ [port]: 1 }))
        .use(() => ({ [port]: 2 }))
        .start(),
    ).rejects.toThrow("Symbol(port)");
  });

  test("a port may have a name every object inherits; an array is not ports", async () => {
    const { ctx } = await system()
      .use(() => ({ toString: () => "port" }))
      .start();
    expect(ctx.toString()).toBe("port");
    await expect(
      system()
        .use(() => [1] as unknown as { a: number })
        .start(),
    ).rejects.toThrow("an object of ports");
    // Its destroy is not called with what is not an object: the error is the one above.
    await expect(
      system()
        .use(() => null as unknown as { a: number }, {
          destroy: (ports) => void ports.a,
        })
        .start(),
    ).rejects.toThrow("an object of ports");
  });

  test("destroy called from a destroy closes each step once", async () => {
    let closed = 0;
    const app = await system()
      .use(() => ({ a: 1 }), {
        destroy: () => {
          closed++;
          void app.destroy();
        },
      })
      .start();
    await app.destroy();
    await app.destroy();
    expect(closed).toBe(1);
  });

  test("a failing destroy does not stop the others", async () => {
    const order: string[] = [];
    const { destroy } = await system()
      .use(() => ({ a: 1 }), { destroy: () => void order.push("-a") })
      .use(() => ({ b: 2 }), {
        destroy: () => {
          throw new Error("b stuck");
        },
      })
      .start();
    await expect(destroy()).rejects.toThrow("closing a step failed");
    expect(order).toEqual(["-a"]);
  });

  test("the order is checked by the compiler", () => {
    system()
      // @ts-expect-error fcm is not given yet
      .use((c) => ({ fhirschema: c.fcm }))
      .use(() => ({ fcm: 1 }));
    expect(true).toBe(true);
  });
});

describe("derive", () => {
  test("a frozen copy with its own fields; the parent is not touched", () => {
    const app = Object.freeze({ cache: createCache(), fcm: "fcm" });
    const run = derive(app, {
      fcm: "bound",
      run: { failures: [] as string[] },
    });
    expect(run.cache).toBe(app.cache);
    expect(run.fcm).toBe("bound");
    expect(app.fcm).toBe("fcm");
    expect("run" in app).toBe(false);
    expect(Object.isFrozen(run)).toBe(true);
    run.run.failures.push("x");
    expect(run.run.failures).toEqual(["x"]);
  });
});

describe("Ctx: a function names the slice it needs", () => {
  test("a wider context is accepted; a missing port is a type error", async () => {
    const translate = async (ctx: Ctx<"fcm", "cache">, url: string) =>
      (await ctx.fcm.resolveEntry(url)).id;
    const fcm = {
      resolveEntry: async (url: string) => ({
        id: `id of ${url}`,
        resourceType: "StructureDefinition",
      }),
      read: async () => ({}),
    };
    expect(await translate({ fcm }, "u")).toBe("id of u");
    expect(
      await translate({ fcm, cache: createCache(), extra: 1 } as never, "u"),
    ).toBe("id of u");
    // @ts-expect-error fcm is required
    const missing: Ctx<"fcm", "cache"> = { cache: createCache() };
    expect(missing.fcm).toBeUndefined();
  });

  test("a schema of the owner is read as a view, by a url or by the name of a type", async () => {
    const patient = {
      url: "http://hl7.org/fhir/StructureDefinition/Patient",
      name: "Patient",
      kind: "resource",
      type: "Patient",
      derivation: "specialization" as const,
      elements: { name: { type: "HumanName", array: true } },
      required: ["name"], // of the owner: a reader does not see it
    };
    const fhirschema: Schemas<typeof patient> = {
      resolve: async (ref) =>
        ref === "Patient" || ref === patient.url ? patient : undefined,
    };
    const typeOf = async (ctx: Ctx<"fhirschema">, type: string, path: string) =>
      (await ctx.fhirschema.resolve(type))?.elements?.[path]?.type;
    expect(await typeOf({ fhirschema }, "Patient", "name")).toBe("HumanName");
    expect(await typeOf({ fhirschema }, patient.url, "name")).toBe("HumanName");
    expect(await typeOf({ fhirschema }, "Nope", "name")).toBeUndefined();
    // @ts-expect-error what has no url, kind and type is not a schema
    const loose: Schemas<{ name: string }> = fhirschema;
    expect(loose).toBe(fhirschema);
  });

  test("a validator is asked through the context; definitions say when they changed", async () => {
    const validator: Validator = {
      validate: async (_resource, options) => ({
        valid: false,
        issues: [
          { code: options?.strict ? "fs100" : "fs200", path: ["id", 0] },
        ],
      }),
    };
    const codes = async (ctx: Ctx<"validator">, resource: unknown) =>
      (await ctx.validator.validate(resource, { strict: true })).issues.map(
        (issue) => issue.code,
      );
    expect(await codes({ validator }, {})).toEqual(["fs100"]);

    let revision = 0;
    const fcm: Canonicals = {
      resolveEntry: async (url) => ({ id: url, resourceType: "ValueSet" }),
      read: async () => ({}),
      revision: () => revision,
    };
    const keyOf = (ctx: Ctx<"fcm">, url: string) =>
      JSON.stringify([ctx.fcm.revision?.() ?? 0, url]);
    const before = keyOf({ fcm }, "u");
    revision++;
    expect(keyOf({ fcm }, "u")).not.toBe(before);
    expect(keyOf({ fcm: { ...fcm, revision: undefined } }, "u")).toBe(before);
  });
});
