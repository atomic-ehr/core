# Changelog

Moving code from an older version: [docs/migrating.md](docs/migrating.md).

## Unreleased

- `docs/migrating.md`: how to move code written against 0.0.x – 0.1.0 (services, `AtomicContext`,
  `AtomicSystem`, hooks, declaration merging) to the runtime — steps, `Ctx<…>`, a port of your own,
  `derive`, the cache. Its examples are compiled with the tests (`test/types/migration.types.ts`).

## 0.2.0

**Breaking.** What 0.0.x exported from the root is removed: the service interfaces (`AtomicContext`,
`AtomicService`, `Validator`, `Terminology`, `FHIRPathEvaluator`, `CanonicalManager`, `ResourceRepository`,
`Audit`, `Logger`, …), `AtomicSystem`, `createAtomicPlugin`, hooks, plugins and the resource type system
(`ResourceSchema`, the FHIR R4 preset). No package used them. The root entry is now the runtime:
`@atomic-ehr/core` and `@atomic-ehr/core/runtime` export the same.

Release: one workflow, as in fhir-canonical-manager — a canary on a push to `main`, a release on a tag
`v*`, published by npm trusted publishing (no token in the repository); CI runs lint, tests and typecheck.

## 0.1.0

A new entry, `@atomic-ehr/core/runtime`: what fhir-canonical-manager, fhirschema and fhirpath share, so
that none of them imports another. See [docs/runtime.md](docs/runtime.md).

- **Ports** — only what two packages ask of one another: `Canonicals` (`resolveEntry`, `read`,
  `revision?`), `Schemas` (`resolve` by a url or by the name of a type; a reader relies on `SchemaView`),
  `FHIRPath` (`evaluate`, with what belongs to one call given with the call), `Terminology`, `Validator`
  (`validate` → `{ valid, issues }`), and `Ctx<K, O>` — the slice of the context a function needs.
- **Cache** — `createCache()`: namespaces with a size, `get` / `set` / `has` / `delete` / `deleteWhere` /
  `clear` / `getOrSet`, all asynchronous; `ttl` for a value and `errorTtl` for an error; the same key at once
  is loaded once; an error is not kept unless asked; a promise and `undefined` are never kept.
- **System** — `system().use(step).start()` builds a frozen context step by step, the order checked by the
  compiler; `derive(ctx, extra)` is the context of one run.

The root entry (`AtomicContext`, `AtomicService`, `AtomicSystem`, hooks, plugins) is as it was, with one
fix: the nine `*Extensions` are interfaces now, so declaration merging works (it gave `Duplicate identifier`).

Build: `typescript` is a devDependency (the peer is optional), `biome` moved to devDependencies.

## 0.0.2

The service interfaces, hooks and plugins.
