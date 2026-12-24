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
| whether a resource is valid | fhirschema | `ctx.validator` |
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

The rule of the ports: **only what two packages share is here.** What one package needs of the application —
its network, its clock, its store of resources, its trace — stays an option of that package.

- `Canonicals` (`ctx.fcm`) — `resolveEntry` + `read`; the `CanonicalManager` of fhir-canonical-manager has
  both. A miss is an error with `code` `NOT_FOUND` / `NO_MATCH`; any other error is a failure. `revision?()`
  is a counter that changes when an answer may have changed (a package added, replaced, fetched): who keeps
  what it derived from a definition puts the number into its key.
- `Schemas` (`ctx.fhirschema`) — `resolve(ref)`: by a canonical url or by the name a schema uses for a type
  (`Patient`, `string`). The owner answers with its own schema; a reader relies on a `SchemaView` — `url`,
  `name`, `kind`, `type`, `base`, `derivation`, and of an element `type`, `array`, `choices`, `choiceOf`,
  `elementReference`, `elements`.
- `FHIRPath` (`ctx.fhirpath`) — `evaluate(expression, root, variables, node, call)`. An engine is built once
  for a context, so what belongs to one call is given with the call: `call.resolveReference` (where
  `resolve()` finds a target this time) and `call.schemas` (the lookup of this run). An engine must not keep
  the sources of the first run that used it, and it keeps no type model: it asks the schemas.
- `Terminology` (`ctx.terminology`) — `validateCode` (+ `validateCodes`).
- `Validator` (`ctx.validator`) — `validate(resource, { profiles?, strict? })` → `{ valid, issues }`, the
  final answer. A package that cannot import the validator (fcm: fhirschema reads fcm) asks through the
  context. It is the **last** step of a system: it keeps the context of its step.

## Cache

```ts
import { createCache } from "@atomic-ehr/core/runtime";

const cache = createCache();                       // one per context: ctx.cache

// a namespace: a name, a size, and how long things are kept
const notFoundForAMinute = (e: unknown) => (isNotFound(e) ? 60_000 : 0);   // a constant of the module
const schemas = ctx.cache.namespace<FHIRSchema>("fhirschema.schemas", {
  max: 5000,
  ttl: Infinity,                     // a value: until evicted or cleared (the default)
  errorTtl: notFoundForAMinute,      // "not found" for a minute; a failure is not kept
});

const schema = await schemas.getOrSet(key, () => translate(ctx, url));   // loaded once

await schemas.get(key);          // the value or undefined
await schemas.set(key, value);
await schemas.has(key);
await schemas.delete(key);
await schemas.deleteWhere((k) => k.startsWith(pkg));   // one package replaced
await schemas.clear();           // this namespace
await ctx.cache.clear();         // every namespace
```

Everything is asynchronous, and there is no synchronous way to read: what is read in an inner loop is not
read from the cache there — it is built with the value it belongs to (what is computed from a schema node is
a part of the cached schema) or taken once before the loop. Every method takes effect at once, before its
promise is settled.

Rules, the same for every namespace:

- **Nothing is kept by a module.** A cache belongs to a context; two caches share nothing.
- **A namespace has a name, and the name is its identity.** Taken again with the same options it is the same
  namespace; with other options it is an error. Two namespaces share no keys. A `ttl` or `errorTtl` that is
  a function is the same option only when it is the same function: keep it in a constant of the module, not
  as an arrow written at the call.
- **A name is a constant with the prefix of its package** (`fhirschema.schemas`) **and has one type of value**
  — the cache cannot check the type, the owner must. What changes — a package, a revision — goes into the key,
  never into the name: `clear` empties a namespace, it does not remove it.
- **The same key at once is loaded once** — everyone waits for the same value (or the same error). This holds
  from the first line of the loader: a key is in the air before its loader runs, and a loader that throws
  before it returns is a loader that rejects.
- **A value is kept for `ttl`** — milliseconds, or a function of the value. The default is `Infinity`; `0` is
  not kept. A wrong `ttl` given to one `getOrSet` is an error of that call, before anything is loaded.
- **An error is kept for `errorTtl`** — milliseconds, or a function of the error — and thrown again by
  `getOrSet` and `get` until it expires. The default is `0`: an error is not kept, the next call loads again.
- **`undefined` is never kept**: it is what `get` answers for a key that is not there, and it is not a value
  of a namespace by type — `namespace<Schema | undefined>` keeps `Schema`. A loader may answer `undefined`
  (then `getOrSet` gives `V | undefined`) and is asked again next time. A miss that must be kept is a value
  of its own: `{ found: false }`.
- **After `clear`, `delete` or `deleteWhere` an old load does not write.** Its value goes to who asked; a
  call after it starts a new load. `set` while a key is being loaded wins: what was set stays.
- **A promise is never kept** (by type and at run time): a rejected promise kept as a value would be an error
  kept for ever.
- **A namespace has a size** (`max`); the least recently used key goes first. What has expired is forgotten
  when it is asked for.
- **The key is everything the value depends on** — url, version, package, settings, the version of the code
  that builds it. The cache cannot check this; the owner of the namespace must.
- `stats()` — hits, misses, joined, size, in flight, by namespace. `createCache({ now })` takes the clock.

What cannot be loaded again — an index of packages, a limit, the state of one run — is **not a cache**: it
is not evicted and not cleared, and does not belong in `ctx.cache`.

A read costs a promise (about 90 ns against 5 ns of a `WeakMap`): what is read in an inner loop is taken
from the cache once, before the loop, and kept in the state of the run.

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

Code written against 0.0.x – 0.1.0: [migrating.md](./migrating.md).

`@atomic-ehr/core` and `@atomic-ehr/core/runtime` are the same entry. The service interfaces
(`AtomicContext`, `AtomicService`, …), `AtomicSystem`, hooks, plugins and the resource type system of 0.0.x
are gone in 0.2.0: nothing used them.
