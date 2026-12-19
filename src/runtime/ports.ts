/**
 * The ports of a context: what the Atomic libraries ask of one another. Each is the
 * smallest thing its users need; a library gives an implementation and takes the others
 * through the context, never by importing them.
 *
 *  - `fcm`         — @atomic-ehr/fhir-canonical-manager (`CanonicalManager` has all of it)
 *  - `fhirschema`  — @atomic-ehr/fhirschema (a definition translated into a schema)
 *  - `fhirpath`    — @atomic-ehr/fhirpath (or any engine)
 *  - `terminology` — a terminology engine: a server, the packages, a chain of them
 *  - `cache`       — what any of them may compute again (`createCache`)
 */

import type { Cache } from "./cache.js";

export interface PackageId {
  name: string;
  version: string;
}

/** Where a definition is: in which package, under which id of its manager. */
export interface CanonicalEntry {
  id: string;
  resourceType: string;
  url?: string;
  version?: string;
  package?: PackageId;
  /** Of a StructureDefinition: `resource`, `complex-type`, `primitive-type`, `logical`. */
  kind?: string;
  /** Of a StructureDefinition: the type it defines or constrains. */
  type?: string;
}

export interface CanonicalOptions {
  /** The version the reference names (`url|version`). */
  version?: string;
  /** Only in the package of this name. */
  package?: string;
  /** Where the reference is written: its package chooses between definitions of one url. */
  sourceContext?: { package?: PackageId };
}

/**
 * Where every definition comes from. A miss is an error with `code` `NOT_FOUND` (no such
 * url) or `NO_MATCH` (not under that version or package); any other error is a failure and
 * is not read as a miss.
 */
export interface Canonicals {
  resolveEntry(
    url: string,
    options?: CanonicalOptions,
  ): Promise<CanonicalEntry>;
  /** The resource of that entry — read from where it was found, not looked up again. */
  read(entry: CanonicalEntry): Promise<unknown>;
  /**
   * Optional: the entries that are there — never installs, never asks a catalog. For who
   * lists (the types of a version, the definitions of a package), not for who validates.
   */
  searchEntries?(params: {
    kind?: string;
    url?: string;
    type?: string;
    version?: string;
    package?: PackageId;
  }): Promise<CanonicalEntry[]>;
}

/** A definition as a schema, or `undefined` when there is none. A throw is an error. */
export interface Schemas<S = unknown> {
  resolve(url: string, options?: CanonicalOptions): Promise<S | undefined>;
}

/** What an expression is evaluated on: a type and, inside it, a path (`Bundle` + `entry.request`). */
export interface FHIRPathNode {
  type: string;
  path?: string;
}

/** What `resolve()` of an expression asks for when the target is not in the resource itself. */
export interface ResolveReferenceRequest {
  reference?: string;
  identifier?: unknown;
  item: unknown;
  resource: unknown;
  rootResource: unknown;
}

export type ResolveReference = (
  request: ResolveReferenceRequest,
) => unknown | Promise<unknown>;

/**
 * What belongs to one call, not to the engine: an engine is built once for a context and
 * must not keep the sources of the first run that used it.
 */
export interface FHIRPathCall<S = unknown> {
  /** Where `resolve()` finds a target for this call (the Bundles around, the caller's store). */
  resolveReference?: ResolveReference;
  /** The schemas of this call — a run's own lookup, which notes its first error. Default: the engine's. */
  schemas?: Schemas<S>;
}

/** The result is the FHIRPath collection, as an array. */
export interface FHIRPath<S = unknown> {
  evaluate(
    expression: string,
    root: unknown,
    variables?: Record<string, unknown>,
    node?: FHIRPathNode,
    call?: FHIRPathCall<S>,
  ): unknown[] | Promise<unknown[]>;
}

/** `unknown` — the engine cannot say (the value set is not there, the server did not answer). */
export type TerminologyVerdict = "in" | "not-in" | "unknown";

export type TerminologyResult =
  | TerminologyVerdict
  | {
      verdict: TerminologyVerdict;
      displayMismatch?: { provided: string; canonical: string };
      /** The system of a coding is the url of a value set, not of a code system. */
      valueSetAsSystem?: string;
      /** Why the answer is `unknown`. */
      reason?: string;
    };

export interface CodeRequest {
  /** Absent — the question is about the code system of the coding itself. */
  valueSet?: string;
  /** A code, a Coding or a CodeableConcept. */
  value: unknown;
  type?: string;
  /** Of the binding, when the caller has one. An engine must not need it to answer. */
  strength?: string;
}

export interface Terminology {
  validateCode(
    valueSet: string | undefined,
    value: unknown,
    binding: { type?: string; strength?: string },
  ): TerminologyResult | Promise<TerminologyResult>;
  /** Every distinct question at once, answers in the order of the requests. */
  validateCodes?(
    requests: CodeRequest[],
  ): TerminologyResult[] | Promise<TerminologyResult[]>;
}

/** `S` — the type of a schema; `unknown` for a library that does not read schemas. */
export interface Ports<S = unknown> {
  cache: Cache;
  fcm: Canonicals;
  fhirschema: Schemas<S>;
  fhirpath: FHIRPath<S>;
  terminology: Terminology;
}

/**
 * The slice of the context a function needs: `K` — the ports it cannot work without,
 * `O` — the ones it uses when they are there.
 *
 * ```ts
 * function translate(ctx: Ctx<"fcm", "cache">, url: string) { … }
 * ```
 *
 * A wider context is accepted where a narrower one is asked for, so an application passes
 * its whole context to every library.
 */
export type Ctx<
  K extends keyof Ports = never,
  O extends keyof Ports = never,
  S = unknown,
> = Readonly<Pick<Ports<S>, K> & Partial<Pick<Ports<S>, O>>>;
