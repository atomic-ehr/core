/**
 * Builds a context step by step. A step gets the context built before it and gives its
 * ports: the order is checked by the compiler — a step that asks for a port not given yet
 * does not typecheck — so there are no dependency names to sort and no cycles to find.
 */

/** A step: from the context so far to the ports it adds. */
export type Provider<C extends object, A extends object> = (
  ctx: Readonly<C>,
) => A | Promise<A>;

export interface StepOptions<A> {
  /** Closes what the step opened. Called in the reverse order of the steps. */
  destroy?: (ports: A) => void | Promise<void>;
}

export interface Started<C extends object> {
  /** Frozen: a port is not replaced after the start. */
  ctx: Readonly<C>;
  /** Closes the steps in reverse order, once. Every step is closed even when one fails. */
  destroy(): Promise<void>;
}

export interface SystemBuilder<C extends object> {
  use<A extends object>(
    provider: Provider<C, A>,
    options?: StepOptions<A>,
  ): SystemBuilder<C & A>;
  /** Runs the steps in order. When one fails, the ones before it are closed and the error is thrown. */
  start(): Promise<Started<C>>;
}

interface Step {
  provider: Provider<any, any>;
  destroy?: (ports: any) => void | Promise<void>;
}

async function close(cleanups: Array<() => void | Promise<void>>) {
  const errors: unknown[] = [];
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

function builder<C extends object>(steps: readonly Step[]): SystemBuilder<C> {
  return {
    use<A extends object>(provider: Provider<C, A>, options?: StepOptions<A>) {
      return builder<C & A>([
        ...steps,
        { provider, destroy: options?.destroy },
      ]);
    },
    async start(): Promise<Started<C>> {
      let ctx: Record<string, unknown> = Object.freeze({});
      const cleanups: Array<() => void | Promise<void>> = [];
      try {
        for (const step of steps) {
          const ports = await step.provider(ctx);
          if (ports === null || typeof ports !== "object") {
            throw new TypeError("system: a step gives an object of ports");
          }
          for (const name of Object.keys(ports)) {
            if (name in ctx) {
              throw new Error(
                `system: the port ${JSON.stringify(name)} is already given by an earlier step`,
              );
            }
          }
          ctx = Object.freeze({ ...ctx, ...ports });
          const destroy = step.destroy;
          if (destroy) cleanups.push(() => destroy(ports));
        }
      } catch (error) {
        const errors = await close(cleanups);
        if (errors.length > 0) {
          throw new AggregateError(
            [error, ...errors],
            "system: a step failed, and closing the steps before it failed too",
          );
        }
        throw error;
      }
      let closed: Promise<void> | undefined;
      return {
        ctx: ctx as Readonly<C>,
        destroy(): Promise<void> {
          closed ??= close(cleanups).then((errors) => {
            if (errors.length > 0) {
              throw new AggregateError(errors, "system: closing a step failed");
            }
          });
          return closed;
        },
      };
    },
  };
}

/** An empty system: add steps with `use`, then `start()`. */
export function system(): SystemBuilder<Record<never, never>> {
  return builder([]);
}

/**
 * A context of its own over another: the fields of `ctx` with `extra` over them, frozen.
 * A copy, not a prototype chain — what `ctx` gets later is not seen, and nothing written
 * here reaches `ctx`. One run of a validation is such a context: the ports of the
 * application, plus the state of this run.
 */
export function derive<C extends object, E extends object>(
  ctx: C,
  extra: E,
): Readonly<Omit<C, keyof E> & E> {
  return Object.freeze({ ...ctx, ...extra }) as Readonly<Omit<C, keyof E> & E>;
}
