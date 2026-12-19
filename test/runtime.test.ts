import { describe, expect, test } from "bun:test";
import {
  answerRegion,
  type Ctx,
  createCache,
  derive,
  objectRegion,
  system,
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

describe("cache: object regions", () => {
  const SHADOW = objectRegion<object, { n: number }>("shadow");

  test("a value is built once per object and kept", () => {
    const cache = createCache();
    const region = cache.objects(SHADOW);
    const node = {};
    let built = 0;
    const build = () => ({ n: ++built });
    expect(region.get(node, build)).toBe(region.get(node, build));
    expect(built).toBe(1);
    expect(cache.objects(SHADOW)).toBe(region);
  });

  test("undefined is a value: kept, not built again", () => {
    const region = createCache().objects(
      objectRegion<object, undefined>("maybe"),
    );
    const node = {};
    let built = 0;
    const build = () => {
      built++;
      return undefined;
    };
    region.get(node, build);
    region.get(node, build);
    expect(built).toBe(1);
  });

  test("an error of the builder is thrown and not kept", () => {
    const region = createCache().objects(SHADOW);
    const node = {};
    expect(() =>
      region.get(node, () => {
        throw new Error("no");
      }),
    ).toThrow("no");
    expect(region.get(node, () => ({ n: 7 }))).toEqual({ n: 7 });
  });

  test("a promise is refused, at run time too", () => {
    const region = createCache().objects(
      objectRegion<object, unknown>("loose"),
    );
    expect(() => region.get({}, () => Promise.resolve(1))).toThrow(
      "does not keep promises",
    );
  });

  test("flush empties a region taken before it; two caches share nothing", () => {
    const a = createCache();
    const b = createCache();
    const node = {};
    const region = a.objects(SHADOW);
    region.get(node, () => ({ n: 1 }));
    expect(b.objects(SHADOW).get(node, () => ({ n: 2 }))).toEqual({ n: 2 });
    a.flush();
    expect(a.generation).toBe(1);
    expect(region.get(node, () => ({ n: 3 }))).toEqual({ n: 3 });
    expect(b.objects(SHADOW).get(node, () => ({ n: 9 }))).toEqual({ n: 2 });
  });

  test("two regions of one name are two regions", () => {
    const cache = createCache();
    const node = {};
    cache.objects(SHADOW).get(node, () => ({ n: 1 }));
    const other = objectRegion<object, { n: number }>("shadow");
    expect(cache.objects(other).get(node, () => ({ n: 2 }))).toEqual({ n: 2 });
  });
});

describe("cache: answer regions", () => {
  const SCHEMAS = answerRegion<string>("schemas", { max: 2 });

  test("a kept answer is not asked again", async () => {
    const region = createCache().answers(SCHEMAS);
    let asked = 0;
    const build = async () => ({ value: `v${++asked}`, keep: true });
    expect(await region.ask("a", build)).toBe("v1");
    expect(await region.ask("a", build)).toBe("v1");
    expect(asked).toBe(1);
  });

  test("keep: false is given back and asked again", async () => {
    const region = createCache().answers(SCHEMAS);
    let asked = 0;
    const build = async () => ({ value: `v${++asked}`, keep: false });
    expect(await region.ask("a", build)).toBe("v1");
    expect(await region.ask("a", build)).toBe("v2");
  });

  test("an error is the error of everyone waiting, and is not kept", async () => {
    const region = createCache().answers(SCHEMAS);
    const gate = defer<{ value: string; keep: boolean }>();
    let asked = 0;
    const failing = () => {
      asked++;
      return gate.promise;
    };
    const first = region.ask("a", failing);
    const second = region.ask("a", failing);
    gate.reject(new Error("down"));
    await expect(first).rejects.toThrow("down");
    await expect(second).rejects.toThrow("down");
    expect(asked).toBe(1);
    expect(
      await region.ask("a", async () => ({ value: "ok", keep: true })),
    ).toBe("ok");
  });

  test("the same question at once is asked once", async () => {
    const cache = createCache();
    const region = cache.answers(SCHEMAS);
    const gate = defer<{ value: string; keep: boolean }>();
    let asked = 0;
    const build = () => {
      asked++;
      return gate.promise;
    };
    const all = Promise.all([
      region.ask("a", build),
      region.ask("a", build),
      region.ask("a", build),
    ]);
    gate.resolve({ value: "x", keep: true });
    expect(await all).toEqual(["x", "x", "x"]);
    expect(asked).toBe(1);
    expect(cache.stats()).toEqual([
      {
        name: "schemas",
        kind: "answers",
        hits: 0,
        misses: 1,
        joined: 2,
        size: 1,
        inflight: 0,
      },
    ]);
  });

  test("an answer that lands after flush goes to who asked and is not kept", async () => {
    const cache = createCache();
    const region = cache.answers(SCHEMAS);
    const gate = defer<{ value: string; keep: boolean }>();
    const old = region.ask("a", () => gate.promise);
    cache.flush();
    // The question asked after the flush is a new one: it does not wait for the old.
    const fresh = region.ask("a", async () => ({ value: "new", keep: true }));
    gate.resolve({ value: "old", keep: true });
    expect(await old).toBe("old");
    expect(await fresh).toBe("new");
    expect(
      await region.ask("a", async () => ({ value: "again", keep: true })),
    ).toBe("new");
  });

  test("drop forgets the matching answers, also one in the air", async () => {
    const region = createCache().answers(
      answerRegion<string>("by-package", { max: 10 }),
    );
    await region.ask("own|a", async () => ({ value: "1", keep: true }));
    await region.ask("core|b", async () => ({ value: "2", keep: true }));
    const gate = defer<{ value: string; keep: boolean }>();
    const flying = region.ask("own|c", () => gate.promise);
    region.drop((key) => key.startsWith("own|"));
    gate.resolve({ value: "3", keep: true });
    expect(await flying).toBe("3");
    let asked = 0;
    const build = async () => ({ value: `n${++asked}`, keep: true });
    expect(await region.ask("own|a", build)).toBe("n1");
    expect(await region.ask("own|c", build)).toBe("n2");
    expect(await region.ask("core|b", build)).toBe("2");
  });

  test("at most max answers: the least recently used goes first", async () => {
    const region = createCache().answers(SCHEMAS);
    const asked: string[] = [];
    const build = (key: string) => async () => {
      asked.push(key);
      return { value: key, keep: true };
    };
    await region.ask("a", build("a"));
    await region.ask("b", build("b"));
    await region.ask("a", build("a")); // a is used last
    await region.ask("c", build("c")); // b goes
    await region.ask("a", build("a"));
    await region.ask("b", build("b"));
    expect(asked).toEqual(["a", "b", "c", "b"]);
  });

  test("a builder that does not say keep, and a wrong region, are errors", async () => {
    const cache = createCache();
    await expect(
      cache.answers(SCHEMAS).ask("a", (async () => "bare") as never),
    ).rejects.toThrow("{ value, keep }");
    expect(() => answerRegion("x", { max: 0 })).toThrow("positive integer");
    expect(() => cache.answers(objectRegion("o") as never)).toThrow(
      "answerRegion()",
    );
    expect(() => cache.objects(SCHEMAS as never)).toThrow("objectRegion()");
  });
});

describe("cache: review of 4d59997", () => {
  const R = answerRegion<number>("review", { max: 4 });

  test("flush or drop inside the builder, before its first await: the answer is not kept", async () => {
    const cache = createCache();
    const region = cache.answers(R);
    expect(
      await region.ask("x", async () => {
        cache.flush();
        return { value: 1, keep: true };
      }),
    ).toBe(1);
    expect(await region.ask("x", async () => ({ value: 2, keep: true }))).toBe(
      2,
    );
    expect(
      await region.ask("y", async () => {
        region.drop(() => true);
        return { value: 1, keep: true };
      }),
    ).toBe(1);
    expect(await region.ask("y", async () => ({ value: 2, keep: true }))).toBe(
      2,
    );
  });

  test("the same key asked inside the builder, before its first await, starts no second build", async () => {
    const region = createCache().answers(R);
    let built = 0;
    const build = async (): Promise<{ value: number; keep: boolean }> => {
      built++;
      // Not awaited: a builder that awaits its own key waits for itself.
      if (built === 1) void region.ask("x", build);
      return { value: built, keep: true };
    };
    expect(await region.ask("x", build)).toBe(1);
    expect(built).toBe(1);
  });

  test("a builder that throws before it returns a promise is an error of the ask, not kept", async () => {
    const region = createCache().answers(R);
    await expect(
      region.ask("x", () => {
        throw new Error("sync");
      }),
    ).rejects.toThrow("sync");
    expect(await region.ask("x", async () => ({ value: 2, keep: true }))).toBe(
      2,
    );
  });

  test("a promise as the value is refused and not kept — a rejected one is not kept for ever", async () => {
    const region = createCache().answers(
      answerRegion<unknown>("loose answers", { max: 4 }),
    );
    await expect(
      region.ask("x", async () => ({
        value: Promise.reject(new Error("oops")),
        keep: true,
      })),
    ).rejects.toThrow("not a promise");
    expect(await region.ask("x", async () => ({ value: 2, keep: true }))).toBe(
      2,
    );
  });

  test("flush of one region empties it and no other; the generation stays", async () => {
    const cache = createCache();
    const OTHER = answerRegion<number>("other", { max: 4 });
    const one = cache.answers(R);
    const other = cache.answers(OTHER);
    await one.ask("x", async () => ({ value: 1, keep: true }));
    await other.ask("x", async () => ({ value: 1, keep: true }));
    const gate = defer<{ value: number; keep: boolean }>();
    const flying = one.ask("y", () => gate.promise);
    cache.flush(R);
    gate.resolve({ value: 5, keep: true });
    expect(await flying).toBe(5);
    expect(cache.generation).toBe(0);
    const again = async () => ({ value: 2, keep: true });
    expect(await one.ask("x", again)).toBe(2);
    expect(await one.ask("y", again)).toBe(2);
    expect(await other.ask("x", again)).toBe(1);
  });

  test("a promise given to an object region is refused and its rejection is handled", async () => {
    const region = createCache().objects(
      objectRegion<object, unknown>("loose objects"),
    );
    // Who refuses a promise must take its rejection: an unhandled one ends the process.
    const handlers: string[] = [];
    const thenable = {
      // biome-ignore lint/suspicious/noThenProperty: a thenable is what the test is about
      then(_ok: unknown, fail: unknown) {
        handlers.push(typeof fail);
      },
    };
    expect(() => region.get({}, () => thenable)).toThrow(
      "does not keep promises",
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(handlers).toEqual(["function"]);
  });

  test("value and keep of an answer are read once: what is checked is what is kept and given", async () => {
    const cache = createCache();
    const region = cache.answers(R);
    let reads = 0;
    const first = await region.ask("x", async () => ({
      get value() {
        return ++reads;
      },
      keep: true,
    }));
    expect(first).toBe(1);
    expect(reads).toBe(1);
    expect(await region.ask("x", async () => ({ value: 9, keep: true }))).toBe(
      1,
    );

    // A getter that flushes: the flush is before the check, so the answer is not kept.
    let keeps = 0;
    expect(
      await region.ask("y", async () => ({
        get value() {
          cache.flush();
          return 5;
        },
        get keep() {
          keeps++;
          return true;
        },
      })),
    ).toBe(5);
    expect(keeps).toBe(1);
    expect(await region.ask("y", async () => ({ value: 6, keep: true }))).toBe(
      6,
    );
  });

  test("a region is of one type: it is not taken as a region of another", () => {
    const cache = createCache();
    // @ts-expect-error a region of numbers is not a region of unknown
    cache.answers<unknown>(R);
    const NODES = objectRegion<{ a: 1 }, number>("nodes");
    // @ts-expect-error a region of numbers is not a region of unknown
    cache.objects<{ a: 1 }, unknown>(NODES);
    // @ts-expect-error a region keyed by { a: 1 } is not a region keyed by any object
    cache.objects<object, number>(NODES);
    // @ts-expect-error an answer region does not keep promises
    const P: ReturnType<typeof answerRegion<Promise<number>>> = R;
    expect(P).toBe(R as never);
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
});
