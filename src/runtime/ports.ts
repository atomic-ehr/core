/**
 * The ports of a context: what the Atomic libraries ask of ONE ANOTHER. A library gives an
 * implementation of a port and takes the others through the context, never by importing
 * them.
 *
 * The rule of this file: only what two packages share is here. What one package needs of
 * the application — its network, its clock, its store of resources, its trace — stays an
 * option of that package.
 *
 *  - `fcm`         — definitions: @atomic-ehr/fhir-canonical-manager gives, fhirschema reads
 *  - `fhirschema`  — schemas: @atomic-ehr/fhirschema gives, a FHIRPath engine reads
 *  - `fhirpath`    — expressions: @atomic-ehr/fhirpath (or any engine) gives, fhirschema calls
 *  - `terminology` — codes: a terminology engine gives, fhirschema calls
 *  - `validator`   — validation: fhirschema gives, any package calls (fcm too)
 *  - `cache`       — what any of them may compute again (`createCache`)
 */

import type { Cache } from "./cache.js";

// ── Definitions: fcm gives, fhirschema reads ────────────────────────────────

export interface PackageId {
  name: string;
  version: string;
}

/** How a definition or a schema is asked for besides its url. */
export interface CanonicalOptions {
  /** The version the reference names (`url|version`). */
  version?: string;
  /** Where the reference is written: its package chooses between definitions of one url. */
  sourceContext?: { package?: PackageId };
}

/** Where a definition is: in which package, under which id of its manager. */
export interface CanonicalEntry {
  id: string;
  resourceType: string;
  url?: string;
  version?: string;
  package?: PackageId;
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
   * A counter that changes when an answer may have changed — a package added, replaced,
   * fetched. The owner counts; who keeps what it derived from a definition puts the number
   * into its key, so that what was kept before a load does not answer after it. Absent —
   * the definitions never change.
   */
  revision?(): number;
}

// ── Schemas: fhirschema gives, a FHIRPath engine reads ──────────────────────

/** What a reader of a schema relies on. A FHIRSchema of fhirschema has all of it. */
export interface SchemaElementView {
  readonly type?: string;
  readonly array?: boolean;
  readonly choices?: readonly string[];
  readonly choiceOf?: string;
  /** Another element stands here: of which schema (absent — this one) and by which path. */
  readonly elementReference?: {
    readonly schema?: string;
    readonly path?: string;
  };
  readonly elements?: Readonly<Record<string, SchemaElementView>>;
}

export interface SchemaView extends SchemaElementView {
  readonly url: string;
  readonly name: string;
  readonly version?: string;
  readonly kind: string;
  readonly type: string;
  /** The canonical url of the base — asked of `Schemas.resolve`, never cut down to a name. */
  readonly base?: string;
  /** `constraint` — a profile. A name may answer with one, and a profile is not a type. */
  readonly derivation?: "specialization" | "constraint";
}

/** `S` — the schema of the owner (`FHIRSchema`); a reader needs no more than a `SchemaView`. */
export interface Schemas<S extends SchemaView = SchemaView> {
  /**
   * By a canonical url or by the name a schema uses for a type (`Patient`, `string`): the
   * owner knows the url of a name. `undefined` — there is none; a throw is an error.
   */
  resolve(ref: string, options?: CanonicalOptions): Promise<S | undefined>;
}

// ── FHIRPath: an engine gives, fhirschema calls ─────────────────────────────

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
export interface FHIRPathCall {
  /** Where `resolve()` finds a target for this call (the Bundles around, the caller's store). */
  resolveReference?: ResolveReference;
  /**
   * The schemas of this call — a run's own lookup, which notes its first error. Default: the
   * engine's. What the engine keeps in `ctx.cache` must not answer instead of them.
   */
  schemas?: Schemas;
}

/** The result is the FHIRPath collection, as an array. */
export interface FHIRPath {
  evaluate(
    expression: string,
    root: unknown,
    variables?: Record<string, unknown>,
    node?: FHIRPathNode,
    call?: FHIRPathCall,
  ): unknown[] | Promise<unknown[]>;
}

// ── Terminology: a terminology engine gives, fhirschema calls ───────────────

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

// ── Validation: fhirschema gives, any package calls ─────────────────────────

export interface Issue {
  code: string;
  severity?: "error" | "warning" | "information";
  path: (string | number)[];
  message?: string;
}

/** What every caller may read. The owner answers with more (fhirschema: notChecked, deferred). */
export interface ValidationOutcome {
  /** Speaks only for the rules that ran. */
  valid: boolean;
  issues: Issue[];
}

/**
 * A package that cannot import the validator (fcm: fhirschema reads fcm) asks through the
 * context: a function that validates names `validator` in its first argument.
 */
export interface Validator {
  /**
   * The answer is final: what needs the terminology or the store of resources is asked
   * before it is given. `strict` — a profile or a resource type that is not found is an
   * issue, not a silent pass.
   */
  validate(
    resource: unknown,
    options?: { profiles?: string[]; strict?: boolean },
  ): Promise<ValidationOutcome>;
}

// ── The context ─────────────────────────────────────────────────────────────

/** `S` — the schema of the context; a library that only reads schemas leaves it out. */
export interface Ports<S extends SchemaView = SchemaView> {
  cache: Cache;
  fcm: Canonicals;
  fhirschema: Schemas<S>;
  fhirpath: FHIRPath;
  terminology: Terminology;
  validator: Validator;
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
  S extends SchemaView = SchemaView,
> = Readonly<Pick<Ports<S>, K> & Partial<Pick<Ports<S>, O>>>;
