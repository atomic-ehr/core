// The "now" examples of docs/migrating.md, compiled by `bunx tsc --noEmit`: a guide whose code
// does not compile is worse than none. Nothing here runs.

import {
  type Cache,
  type Canonicals,
  type Ctx,
  createCache,
  derive,
  type Schemas,
  system,
  type Validator,
} from "../../src/index.js";

declare const canonicals: Canonicals & {
  init(): Promise<unknown>;
  destroy(): Promise<void>;
};
declare const schemasOver: (ctx: { fcm: Canonicals; cache: Cache }) => Schemas;
declare const validatorOver: (ctx: {
  fcm: Canonicals;
  fhirschema: Schemas;
}) => Validator;
declare const resource: unknown;
declare const url: string;

// A service was a class with init() / destroy() and a list of dependency names.
// Now it is a step: a function of the ports given before it, with what closes it beside it.
export async function aSystemOfSteps(): Promise<void> {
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
  void outcome.valid;
  await destroy();
}

// A function took the whole AtomicContext. Now it names the slice it needs.
export async function aFunctionNamesItsSlice(
  ctx: Ctx<"fcm", "cache">,
): Promise<unknown> {
  const entry = await ctx.fcm.resolveEntry(url);
  return ctx.fcm.read(entry);
}

// A method added by declaration merging. Now: a port of your own, given by a step.
export async function aPortOfYourOwn(): Promise<void> {
  type Audit = { audit(event: { action: string }): Promise<void> };
  const { ctx } = await system()
    .use(() => ({ cache: createCache() }))
    .use((): { audit: Audit } => ({ audit: { audit: async () => {} } }))
    .start();
  await ctx.audit.audit({ action: "read" });
}

// A hook around a call. Now: a function over the port.
export function aroundAPort(
  validator: Validator,
  seen: (valid: boolean) => void,
): Validator {
  return {
    validate: async (res, options) => {
      const outcome = await validator.validate(res, options);
      seen(outcome.valid);
      return outcome;
    },
  };
}

// State of one request kept in a service. Now: a context of the run, derived.
export function oneRun<C extends object>(ctx: C) {
  return derive(ctx, { run: { failures: [] as unknown[] } });
}

// A Map kept by a module. Now: a namespace of the cache of the context.
export async function keptInTheCache(
  ctx: Ctx<"cache">,
  key: string,
  load: () => Promise<string>,
): Promise<string> {
  const names = ctx.cache.namespace<string>("mylib.names", { max: 1000 });
  return names.getOrSet(key, load);
}
