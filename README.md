# @atomic-ehr/core

The context the Atomic EHR libraries share: ports, a cache and a system.

## The shared context

What the Atomic libraries (fhir-canonical-manager, fhirschema, fhirpath) are meant to depend on instead of
on one another: the **ports** of a context, its **cache**, and two functions that build it. No HTTP, no hooks,
no dependencies. See [docs/runtime.md](docs/runtime.md).

```ts
import { createCache, type Ctx, derive, system } from "@atomic-ehr/core/runtime";

// A library names the slice of the context it needs — and nothing else.
async function translate(ctx: Ctx<"fcm", "cache">, url: string) { /* … */ }

// An application builds the context step by step; the order is checked by the compiler.
const { ctx, destroy } = await system()
  .use(() => ({ cache: createCache() }))
  .use((c) => ({ fcm: createCanonicalManager({ packages, cache: c.cache }) }))
  .use((c) => ({ fhirschema: createSchemas(c) }))
  .start();

// One run (a validation, a request) is a context of its own over it.
const run = derive(ctx, { run: { failures: [] } });
```

Moving code from 0.0.x – 0.1.0 (`AtomicContext`, `AtomicSystem`, hooks): [docs/migrating.md](docs/migrating.md).

## Installation

```bash
bun add @atomic-ehr/core
```

`@atomic-ehr/core` and `@atomic-ehr/core/runtime` are the same entry.

## License

MIT
