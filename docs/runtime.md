# Runtime: ports, cache, system

`@atomic-ehr/core/runtime` is what the Atomic libraries share. Each library depends on this entry and on
nothing of the others: it gives an implementation of a port and takes the other ports from the context.

```
            @atomic-ehr/core/runtime
           /           |            \
 fhir-canonical-manager   fhirpath   fhirschema        (none imports another)
```

## One fact, one owner

| fact | owner | port |
|---|---|---|
| definitions, which package answers a url | fhir-canonical-manager | `ctx.fcm` |
| a definition as a schema, everything derived from a schema | fhirschema | `ctx.fhirschema` |
| parsed expressions | fhirpath | `ctx.fhirpath` |
| answers of terminology servers | a terminology engine | `ctx.terminology` |
| whatever any of them may compute again | — | `ctx.cache` |

The others ask the owner through the context and keep no copy. The FHIRPath engine does not keep a type model:
it asks `ctx.fhirschema`.

## Ctx — the slice a function needs

```ts
import type { Ctx } from "@atomic-ehr/core/runtime";

// needs fcm; uses cache when it is there
function translate(ctx: Ctx<"fcm", "cache">, url: string) { … }
```

The context goes first. A wider context is accepted where a narrower one is asked for, so an application
passes its whole context to every library, and a library works with the two ports a test gives it.

The ports are the smallest thing their users need: `Canonicals` is `resolveEntry` + `read` (the
`CanonicalManager` of fhir-canonical-manager has both; `searchEntries` is optional, for who lists), `Schemas`
is `resolve`, `FHIRPath` is `evaluate`, `Terminology` is `validateCode` (+ `validateCodes`).

An engine of FHIRPath is built once for a context, so what belongs to one call is given with the call —
`evaluate(expression, root, variables, node, call)`: `call.resolveReference` (where `resolve()` finds a target
this time) and `call.schemas` (the lookup of this run, which notes its first error). An engine must not keep
the sources of the first run that used it. A miss of `Canonicals` is an error with `code`
`NOT_FOUND` / `NO_MATCH`; any other error is a failure.

## Cache

```ts
import { answerRegion, createCache, objectRegion } from "@atomic-ehr/core/runtime";

// a region is a constant of the module that owns it
const SHADOW  = objectRegion<SchemaNode, Shadow>("fhirschema.shadow");
const SCHEMAS = answerRegion<FHIRSchema>("fhirschema.schemas", { max: 5000 });

const shadow = ctx.cache.objects(SHADOW);            // taken once, outside the loop
shadow.get(node, buildShadow);                        // WeakMap: lives as long as the node

await ctx.cache.answers(SCHEMAS).ask(key, async () => {
  const schema = await translate(ctx, url);
  return { value: schema, keep: schema !== undefined };   // a miss is not kept
});
```

Rules, the same for every region:

- **Nothing is kept by a module.** A cache belongs to a context; two caches share nothing.
- **An error is never kept.** The next question asks again.
- **An answer is kept only when its builder says `keep: true`.** Not known yet, a miss that may change, a
  timeout — `keep: false`: given back, asked again next time.
- **The same question at once is asked once** — everyone waits for the same answer (or the same error).
- **After `flush()` an old question does not write.** Its answer goes to who asked; a question asked after
  the flush is a new one. `flush(REGION)` does the same for one region, `drop(match)` for the keys it matches
  (one package replaced). This holds from the first line of the builder: a question is in the air before its
  builder runs.
- **No region keeps a promise** (by type and at run time): a rejected promise kept as a value would be an
  error kept forever. Asynchronous values go to an answer region, awaited in the builder.
- **A region is of exactly one type**: a region of numbers is not accepted as a region of `unknown`.
- **A region of answers has a size** (`max`); the least recently used answer goes first.
- **The key is everything the answer depends on** — url, version, package, settings, the version of the
  code that builds it. The cache cannot check this; the owner of the region must.
- `stats()` — hits, misses, joined, size, in flight, by region.

What cannot be computed again — an index of packages, a limit, the state of one run — is **not a cache**: it
is not evicted and not flushed, and does not belong in `ctx.cache`.

## System and derive

```ts
const { ctx, destroy } = await system()
  .use(() => ({ cache: createCache() }))
  .use((c) => ({ fcm: createCanonicalManager({ packages, cache: c.cache }) }), { destroy: (p) => p.fcm.destroy() })
  .use((c) => ({ fhirschema: createSchemas(c) }))
  .use((c) => ({ fhirpath: createEngine(c) }))
  .start();
```

A step gets the context built before it and gives its ports. A step that asks for a port not given yet does
not typecheck, so there are no dependency names to sort. `start()` runs the steps in order and freezes the
context; a step that fails closes the ones before it. `destroy()` closes them in reverse order, once, each
even when another fails; a `destroy()` called from a `destroy` closes nothing twice. A port given twice is an
error — and the step that gave it is closed too.

`derive(ctx, extra)` is a frozen copy of `ctx` with `extra` over it — not a prototype chain. One run of a
validation is such a context: the ports of the application plus the state of this run, so every library
called during the run gets its resolver and its errors without closures.

## The root entry

`@atomic-ehr/core` (the root) still exports the service interfaces (`AtomicContext`, `AtomicService`,
`Validator`, …), hooks and plugins. Its `*Extensions` are now interfaces, so declaration merging works. The
runtime is not re-exported from the root: both have a `Terminology`.
