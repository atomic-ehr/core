/**
 * @atomic-ehr/core/runtime — the context the Atomic libraries share: its ports, its cache
 * and the two functions that build it. No HTTP, no hooks, no dependencies.
 */

export type {
  Answer,
  AnswerRegion,
  AnswerRegionDef,
  Cache,
  NotPromise,
  ObjectRegion,
  ObjectRegionDef,
  RegionDef,
  RegionStats,
} from "./cache.js";
export { answerRegion, createCache, objectRegion } from "./cache.js";
export type {
  CanonicalEntry,
  CanonicalOptions,
  Canonicals,
  CodeRequest,
  Ctx,
  FHIRPath,
  FHIRPathCall,
  FHIRPathNode,
  PackageId,
  Ports,
  ResolveReference,
  ResolveReferenceRequest,
  Schemas,
  Terminology,
  TerminologyResult,
  TerminologyVerdict,
} from "./ports.js";
export type {
  Provider,
  Started,
  StepOptions,
  SystemBuilder,
} from "./system.js";
export { derive, system } from "./system.js";
