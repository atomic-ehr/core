/**
 * The cache of a context: what can be loaded again is kept here, by the one who loads it,
 * under rules that are the same for everyone.
 *
 *  - Nothing is kept by a module: a cache belongs to a context (`ctx.cache`).
 *  - A cache is split into namespaces; each has a size (`max`) and its own lifetimes.
 *  - Everything is asynchronous: `get`, `set`, `has`, `delete`, `clear`, `getOrSet`.
 *  - `getOrSet` loads a key once: the same key asked twice at once is loaded once.
 *  - A value is kept for `ttl` (by default until it is evicted or cleared); an error is kept
 *    for `errorTtl` (by default not kept at all); `undefined` is never kept.
 *  - After `clear` or `delete` a load that started before it does not write.
 *
 * What cannot be loaded again — an index, a counter, the state of one run — is not a cache
 * and does not belong here.
 */

/** A value that is not a promise: a cache keeps values, never promises. */
export type NotPromise<V> = V extends PromiseLike<unknown> ? never : V;

/**
 * What a namespace keeps: not a promise, and not `undefined` — `undefined` is the answer for
 * a key that is not there. A namespace of `Schema | undefined` is a namespace of `Schema`.
 */
export type Kept<V> = Exclude<NotPromise<V>, undefined>;

/**
 * How long something is kept, in milliseconds: a number, or a function of what is kept.
 * `0` — not kept; `Infinity` — until it is evicted or cleared.
 */
export type Ttl<T> = number | ((of: T) => number);

export interface NamespaceOptions<V> {
  /** How many keys are kept; the least recently used goes first. */
  max: number;
  /** How long a value is kept. Default: `Infinity`. */
  ttl?: Ttl<V>;
  /** How long an error of the loader is kept and thrown again. Default: `0` — not kept. */
  errorTtl?: Ttl<unknown>;
}

/** For one call, instead of what the namespace says. */
export interface LoadOptions<V> {
  ttl?: Ttl<V>;
  errorTtl?: Ttl<unknown>;
}

/**
 * One namespace of a cache. Every method takes effect at once, before its promise is
 * settled; the promise is there so that a namespace may one day be kept outside the process.
 */
export interface Namespace<V> {
  readonly name: string;
  /** The value kept for `key`, or `undefined`. A kept error is thrown. */
  get(key: string): Promise<V | undefined>;
  /** Keeps `value`. A load of the same key that is in the air does not write over it. */
  set(key: string, value: V, options?: { ttl?: Ttl<V> }): Promise<void>;
  /** Whether a value or an error is kept for `key`. */
  has(key: string): Promise<boolean>;
  /** Forgets `key`; a load of it that is in the air is not kept. Answers whether it was kept. */
  delete(key: string): Promise<boolean>;
  /** Forgets the keys that match (one package replaced). Answers how many were kept. */
  deleteWhere(match: (key: string) => boolean): Promise<number>;
  /** Forgets everything of this namespace. */
  clear(): Promise<void>;
  /**
   * The value kept for `key`; or the one being loaded for it right now; or the one `load`
   * gives. A loader may answer `undefined` — not known: it is given back and not kept. An
   * error of `load`, thrown or rejected, is the error of everyone waiting, and is kept only
   * for `errorTtl`.
   */
  getOrSet(
    key: string,
    load: () => V | PromiseLike<V>,
    options?: LoadOptions<V>,
  ): Promise<V>;
  getOrSet(
    key: string,
    load: () => V | undefined | PromiseLike<V | undefined>,
    options?: LoadOptions<V>,
  ): Promise<V | undefined>;
}

export interface NamespaceStats {
  name: string;
  hits: number;
  misses: number;
  /** Asked while the same key was being loaded. */
  joined: number;
  /** Kept now (what has expired and was not asked since is counted). */
  size: number;
  /** Being loaded now. */
  inflight: number;
}

export interface Cache {
  /**
   * The namespace of this name. The name is its identity: taken again with the same options
   * it is the same namespace, with other options it is an error. A `ttl` that is a function
   * is the same option only when it is the same function: keep it in a constant.
   *
   * A name is a constant with the prefix of the package that owns it (`fhirschema.schemas`),
   * and has one type of value: the cache cannot check the type, the owner must. What changes
   * — a package, a revision — goes into the key, never into the name: `clear` empties a
   * namespace, it does not remove it.
   */
  namespace<V>(
    name: string,
    options: NamespaceOptions<Kept<V>>,
  ): Namespace<Kept<V>>;
  /** Forgets everything of every namespace. A namespace taken before stays usable. */
  clear(): Promise<void>;
  stats(): NamespaceStats[];
}

const isThenable = (value: unknown): boolean =>
  (typeof value === "object" || typeof value === "function") &&
  value !== null &&
  typeof (value as { then?: unknown }).then === "function";

const isTtl = (ms: unknown): ms is number =>
  typeof ms === "number" && !Number.isNaN(ms) && ms >= 0;

interface Entry<V> {
  failed: boolean;
  value: V | undefined;
  error: unknown;
  /** The time it is kept until; `Infinity` — until evicted or cleared. */
  expires: number;
}

interface Flight<V> {
  promise: Promise<V | undefined>;
  /** Cleared, deleted or set while in the air: the value goes to who asked, and is not kept. */
  stale: boolean;
}

class Space<V> implements Namespace<V> {
  private store = new Map<string, Entry<V>>();
  private inflight = new Map<string, Flight<V>>();
  hits = 0;
  misses = 0;
  joined = 0;
  constructor(
    readonly name: string,
    readonly options: NamespaceOptions<V>,
    private readonly now: () => number,
  ) {}

  async get(key: string): Promise<V | undefined> {
    const entry = this.live(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    return this.hit(key, entry);
  }

  async set(key: string, value: V, options?: { ttl?: Ttl<V> }): Promise<void> {
    this.check(key);
    if (value === undefined) {
      throw new TypeError(
        `cache ${this.name}: undefined is not kept — it is what get answers for a key that is not there`,
      );
    }
    if (isThenable(value)) {
      // A promise kept as a value would keep its rejection for ever. Its own rejection is
      // not reported a second time.
      Promise.resolve(value).then(undefined, () => {});
      throw new TypeError(
        `cache ${this.name}: a promise is not kept — await it and keep its value`,
      );
    }
    const ttl = this.ttlOf("ttl", options?.ttl ?? this.options.ttl, value);
    this.ground(key);
    this.store.delete(key);
    if (ttl > 0) this.keep(key, value, undefined, false, ttl);
  }

  async has(key: string): Promise<boolean> {
    return this.live(key) !== undefined;
  }

  async delete(key: string): Promise<boolean> {
    const kept = this.live(key) !== undefined;
    this.store.delete(key);
    this.ground(key);
    return kept;
  }

  async deleteWhere(match: (key: string) => boolean): Promise<number> {
    let kept = 0;
    for (const key of [...this.store.keys()]) {
      if (!match(key)) continue;
      if (this.live(key)) kept++;
      this.store.delete(key);
    }
    for (const key of [...this.inflight.keys()]) {
      if (match(key)) this.ground(key);
    }
    return kept;
  }

  async clear(): Promise<void> {
    this.reset();
  }

  getOrSet(
    key: string,
    load: () => V | PromiseLike<V>,
    options?: LoadOptions<V>,
  ): Promise<V>;
  async getOrSet(
    key: string,
    load: () => V | undefined | PromiseLike<V | undefined>,
    options?: LoadOptions<V>,
  ): Promise<V | undefined> {
    if (typeof load !== "function") {
      throw new TypeError(`cache ${this.name}: getOrSet takes a loader`);
    }
    // Before anything is loaded or answered: a wrong lifetime is an error of this call, on a
    // hit too, not something found out after the load.
    if (!isTtlOption(options?.ttl) || !isTtlOption(options?.errorTtl)) {
      throw new TypeError(
        `cache ${this.name}: ttl and errorTtl are milliseconds, 0 or more, or a function`,
      );
    }
    const entry = this.live(key);
    if (entry) return this.hit(key, entry);
    const flying = this.inflight.get(key);
    if (flying) {
      this.joined++;
      return flying.promise;
    }
    this.misses++;
    let land!: (value: V | undefined) => void;
    let crash!: (error: unknown) => void;
    const flight: Flight<V> = {
      promise: new Promise<V | undefined>((resolve, reject) => {
        land = resolve;
        crash = reject;
      }),
      stale: false,
    };
    // In the air before the loader runs: a clear, a delete or the same key asked from inside
    // the loader — before its first await — meets this flight.
    const inflight = this.inflight;
    inflight.set(key, flight);
    // Called by the load in the same breath as it keeps its value: from then on the key is
    // what the store says. A flight left in the air a moment longer would answer for a value
    // that has expired or was evicted since.
    const landed = () => {
      if (inflight.get(key) === flight) inflight.delete(key);
    };
    this.load(key, flight, load, options, landed).then(land, crash);
    return flight.promise;
  }

  private async load(
    key: string,
    flight: Flight<V>,
    load: () => V | undefined | PromiseLike<V | undefined>,
    options: LoadOptions<V> | undefined,
    landed: () => void,
  ): Promise<V | undefined> {
    let value: V | undefined;
    try {
      // A loader that throws before it returns is a loader that rejects: the key stays in the
      // air until then, and who asks meanwhile waits for the same error.
      let pending: V | undefined | PromiseLike<V | undefined>;
      try {
        pending = load();
      } catch (error) {
        pending = Promise.reject(error);
      }
      value = await pending;
    } catch (error) {
      // The lifetime is asked first: it may be a function of the owner, and a set or a delete
      // made from it grounds this flight. Then the flight leaves the air and the error is
      // kept, with nothing in between.
      let ttl: number;
      try {
        ttl = this.ttlOf(
          "errorTtl",
          options?.errorTtl ?? this.options.errorTtl ?? 0,
          error,
        );
      } finally {
        landed();
      }
      if (ttl > 0 && !flight.stale) this.keep(key, undefined, error, true, ttl);
      throw error;
    }
    // Not known: given back, asked again next time.
    if (value === undefined) {
      landed();
      return value;
    }
    let ttl: number;
    try {
      ttl = this.ttlOf("ttl", options?.ttl ?? this.options.ttl, value);
    } finally {
      landed();
    }
    if (ttl > 0 && !flight.stale) this.keep(key, value, undefined, false, ttl);
    return value;
  }

  reset(): void {
    for (const flight of this.inflight.values()) flight.stale = true;
    this.store = new Map();
    this.inflight = new Map();
  }

  stats(): NamespaceStats {
    return {
      name: this.name,
      hits: this.hits,
      misses: this.misses,
      joined: this.joined,
      size: this.store.size,
      inflight: this.inflight.size,
    };
  }

  private check(key: string): void {
    if (typeof key !== "string") {
      throw new TypeError(
        `cache ${this.name}: the key must be a string, got ${typeof key}`,
      );
    }
  }

  /** What is kept for `key` and has not expired. What has expired is forgotten here. */
  private live(key: string): Entry<V> | undefined {
    this.check(key);
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expires <= this.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  private hit(key: string, entry: Entry<V>): V | undefined {
    // Used last: moved to the end, so it is the last to go.
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits++;
    if (entry.failed) throw entry.error;
    return entry.value;
  }

  private keep(
    key: string,
    value: V | undefined,
    error: unknown,
    failed: boolean,
    ttl: number,
  ): void {
    const store = this.store;
    store.delete(key);
    if (store.size >= this.options.max) {
      const oldest = store.keys().next();
      if (!oldest.done) store.delete(oldest.value);
    }
    store.set(key, { failed, value, error, expires: this.now() + ttl });
  }

  /** A load of `key` that is in the air will not be kept, and the next ask starts a new one. */
  private ground(key: string): void {
    const flight = this.inflight.get(key);
    if (!flight) return;
    flight.stale = true;
    this.inflight.delete(key);
  }

  private ttlOf<T>(what: string, ttl: Ttl<T> | undefined, of: T): number {
    const ms =
      ttl === undefined
        ? Number.POSITIVE_INFINITY
        : typeof ttl === "function"
          ? ttl(of)
          : ttl;
    if (!isTtl(ms)) {
      throw new TypeError(
        `cache ${this.name}: ${what} must be milliseconds, 0 or more, got ${String(ms)}`,
      );
    }
    return ms;
  }
}

const isTtlOption = (ttl: unknown): boolean =>
  ttl === undefined || typeof ttl === "function" || isTtl(ttl);

/**
 * A cache of one context. Two caches share nothing.
 * @param options.now The clock the lifetimes are counted by, in milliseconds. Default: `Date.now`.
 */
export function createCache(options?: { now?: () => number }): Cache {
  const now = options?.now ?? (() => Date.now());
  const spaces = new Map<string, Space<any>>();

  return {
    namespace<V>(
      name: string,
      options: NamespaceOptions<Kept<V>>,
    ): Namespace<Kept<V>> {
      if (typeof name !== "string" || name === "") {
        throw new TypeError("cache: a namespace has a name");
      }
      if (!Number.isInteger(options?.max) || options.max < 1) {
        throw new TypeError(
          `cache ${name}: max must be a positive integer, got ${String(options?.max)}`,
        );
      }
      if (!isTtlOption(options.ttl) || !isTtlOption(options.errorTtl)) {
        throw new TypeError(
          `cache ${name}: ttl and errorTtl are milliseconds, 0 or more, or a function`,
        );
      }
      // The defaults said out loud are the defaults: { max } and { max, ttl: Infinity,
      // errorTtl: 0 } are the same options.
      const ttl = options.ttl ?? Number.POSITIVE_INFINITY;
      const errorTtl = options.errorTtl ?? 0;
      const known = spaces.get(name);
      if (known) {
        const taken = known.options;
        if (
          taken.max !== options.max ||
          !Object.is(taken.ttl, ttl) ||
          !Object.is(taken.errorTtl, errorTtl)
        ) {
          throw new TypeError(
            `cache ${name}: the namespace is already taken with other options (a ttl that is a function must be the same function: keep it in a constant)`,
          );
        }
        return known as Space<Kept<V>>;
      }
      const space = new Space<Kept<V>>(
        name,
        { max: options.max, ttl, errorTtl },
        now,
      );
      spaces.set(name, space);
      return space;
    },
    async clear(): Promise<void> {
      for (const space of spaces.values()) space.reset();
    },
    stats(): NamespaceStats[] {
      return [...spaces.values()].map((space) => space.stats());
    },
  };
}
