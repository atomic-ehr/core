/**
 * @atomic-ehr/core/runtime — the context the Atomic libraries share: its ports, its cache
 * and the two functions that build it. No HTTP, no hooks, no dependencies.
 */

export type {
  Cache,
  Kept,
  LoadOptions,
  Namespace,
  NamespaceOptions,
  NamespaceStats,
  NotPromise,
  Ttl,
} from "./cache.js";
export { createCache } from "./cache.js";
export type {
  CanonicalEntry,
  CanonicalOptions,
  Canonicals,
  CodeRequest,
  Ctx,
  FHIRPath,
  FHIRPathCall,
  FHIRPathNode,
  Issue,
  PackageId,
  Ports,
  ResolveReference,
  ResolveReferenceRequest,
  SchemaElementView,
  Schemas,
  SchemaView,
  Terminology,
  TerminologyResult,
  TerminologyVerdict,
  ValidationOutcome,
  Validator,
} from "./ports.js";
export type {
  Provider,
  Started,
  StepOptions,
  SystemBuilder,
} from "./system.js";
export { derive, system } from "./system.js";
