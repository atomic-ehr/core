# Migrating to the runtime (0.2.0)

How to move code written against `@atomic-ehr/core` 0.0.x – 0.1.0 (service interfaces, `AtomicContext`,
`AtomicSystem`, hooks, plugins) to 0.2.0, where the package is the shared context of the Atomic
libraries: **ports**, a **cache** and a **system** ([runtime.md](./runtime.md)). Every "now" example
here is compiled by `bunx tsc --noEmit` (`test/types/migration.types.ts`).

## What changed

0.2.0 removed everything the root exported before: `AtomicContext`, `AtomicService`, `AtomicSystem`,
`createAtomicPlugin`, hooks, plugins, the service interfaces (`ResourceRepository`, `Audit`, `Logger`,
the old `Validator`, `Terminology`, `FHIRPathEvaluator`, `CanonicalManager`) and the resource type
system (`ResourceSchema`, the FHIR R4 preset). No published package used them.

What is there instead is smaller on purpose: only what two libraries ask of one another.

| Before | Now |
| --- | --- |
| a service: a class with `init()`, `destroy()`, `dependencies: string[]` | a **step**: a function of the ports given before it; what closes it is given beside it |
| `AtomicSystem({ validator, canonicals, … })` — every service required, started in the order of the object | `system().use(step).use(step).start()` — the order is checked by the compiler |
| a function takes the whole `AtomicContext` | a function names its slice: `Ctx<"fcm", "cache">` |
| `ctx.canonicals.resolve(url)` → a resource | `ctx.fcm.resolveEntry(url)` → an entry, `ctx.fcm.read(entry)` → the resource |
| `ctx.validator.validate(…)` → `{ valid, errors: string[] }` | `ctx.validator.validate(resource, { profiles? })` → `{ valid, issues: Issue[] }` |
| `ctx.fhirpath.evaluate({ expression, input })` | `ctx.fhirpath.evaluate(expression, root, variables, node, call)` |
| a method added by declaration merging (`*Extensions`) | a port of your own, given by a step |
| a hook before / after a call | a function over the port |
| state of one request kept in a service | `derive(ctx, { run })` — a context of the run |
| a `Map` kept by a module or a service | a namespace of `ctx.cache` |
| `ResourceRepository`, `Audit`, `Logger` | not in core: a port of your own |

## A system of steps

```ts
import { createCache, system } from "@atomic-ehr/core";

const { ctx, destroy } = await system()
  .use(() => ({ cache: createCache() }))
  .use(
    async () => {
      await canonicals.init();
      return { fcm: canonicals };
    },
    { destroy: ({ fcm }) => fcm.destroy() },
  )
  .use((c) => ({ fhirschema: schemasOver(c) }))
  .use((c) => ({ validator: validatorOver(c) }))
  .start();

const outcome = await ctx.validator.validate(resource, { profiles: [url] });
await destroy();
```

A step that asks for a port not given yet does not typecheck, so there are no dependency names to
sort. `start()` freezes the context; a step that fails closes the ones before it; `destroy()` closes
them in reverse order.

The libraries give their steps: fhir-canonical-manager is `ctx.fcm` (its
`docs/migrating-to-ctx.md`), fhirschema gives `provideSchemas`, `provideFhirpath`, `provideTerminology`
and `provideValidator` (its `docs/migrating-to-ctx.md`).

## A function names its slice

```ts
import type { Ctx } from "@atomic-ehr/core";

async function definitionOf(ctx: Ctx<"fcm", "cache">, url: string) {
  const entry = await ctx.fcm.resolveEntry(url);
  return ctx.fcm.read(entry);
}
```

The context goes first. `Ctx<"fcm", "cache">` needs `fcm` and uses `cache` when it is there; a wider
context is accepted, so an application passes its whole context everywhere and a test gives two ports.

## A port of your own

What one package needs of the application — its store of resources, its audit, its log — is not a
port of core. Give it as a step; its type is yours.

```ts
type Audit = { audit(event: { action: string }): Promise<void> };

const { ctx } = await system()
  .use(() => ({ cache: createCache() }))
  .use((): { audit: Audit } => ({ audit: myAudit }))
  .start();

await ctx.audit.audit({ action: "read" });
```

No declaration merging: the type of the context is what the steps gave.

## Instead of a hook

```ts
function seeing(validator: Validator, seen: (valid: boolean) => void): Validator {
  return {
    validate: async (resource, options) => {
      const outcome = await validator.validate(resource, options);
      seen(outcome.valid);
      return outcome;
    },
  };
}
// .use((c) => ({ validator: seeing(validatorOver(c), count) }))
```

## The state of one run

```ts
const run = derive(ctx, { run: { failures: [] } });
```

A frozen copy of the context with the state of this run over it. Nothing of one run is kept by a
service or a module.

## Instead of a module-level map

```ts
async function nameOf(ctx: Ctx<"cache">, key: string, load: () => Promise<string>) {
  const names = ctx.cache.namespace<string>("mylib.names", { max: 1000 });
  return names.getOrSet(key, load);
}
```

A namespace has a name (prefix it with your package) and a size. Everything is asynchronous; the same
key asked twice at once is loaded once; an error and `undefined` are not kept. Read from the cache
before a loop, not inside it ([runtime.md](./runtime.md), "Cache").

## Checklist

- [ ] No import of `AtomicContext`, `AtomicService`, `AtomicSystem`, hooks or plugins.
- [ ] Every function takes the context first and names its slice with `Ctx<…>`.
- [ ] The application builds one context with `system()`; each `destroy` is given beside its step.
- [ ] What the application alone needs is a port of its own, not a merged interface.
- [ ] No map or set kept by a module: `ctx.cache`, or the state of a run (`derive`).
