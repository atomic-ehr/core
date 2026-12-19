/**
 * The cache of a context: what can be computed again is kept here, by the one who computes
 * it, under rules that are the same for everyone.
 *
 *  - Nothing is kept by a module: a cache belongs to a context (`ctx.cache`).
 *  - An error is never kept. An answer is kept only when its builder says so (`keep`).
 *  - The same question asked twice at once is asked once.
 *  - After `flush()` (or `drop`) a question asked before it does not write its answer.
 *  - A region of answers has a size; the least recently used answer goes first.
 *
 * What cannot be computed again — an index, a counter, the state of one run — is not a
 * cache and does not belong here.
 */

declare const types: unique symbol;

/** A value that is not a promise: a region keeps values, never promises. */
export type NotPromise<V> = V extends PromiseLike<unknown> ? never : V;

/** A region of values kept by an object (a schema node): it lives as long as the object. */
export interface ObjectRegionDef<K extends object, V> {
  readonly kind: "objects";
  readonly name: string;
  /** Not there at run time: makes the region of exactly one type of key and of value. */
  readonly [types]?: (key: K, value: V) => [K, V];
}

/** A region of answers kept by a string made of everything the answer depends on. */
export interface AnswerRegionDef<V> {
  readonly kind: "answers";
  readonly name: string;
  /** How many answers are kept; the least recently used goes first. */
  readonly max: number;
  /** Not there at run time: makes the region of exactly one type of value. */
  readonly [types]?: (value: V) => V;
}

/**
 * Declares a region of values kept by an object. A region is a constant of the module that
 * owns it; its identity is the object, the name is for `stats()`.
 */
export function objectRegion<K extends object, V>(
  name: string,
): ObjectRegionDef<K, NotPromise<V>> {
  return Object.freeze({ kind: "objects", name }) as ObjectRegionDef<
    K,
    NotPromise<V>
  >;
}

/** Declares a region of answers kept by a string key, at most `max` of them. */
export function answerRegion<V>(
  name: string,
  options: { max: number },
): AnswerRegionDef<NotPromise<V>> {
  if (!Number.isInteger(options?.max) || options.max < 1) {
    throw new TypeError(
      `cache region ${name}: max must be a positive integer, got ${String(options?.max)}`,
    );
  }
  return Object.freeze({
    kind: "answers",
    name,
    max: options.max,
  }) as AnswerRegionDef<NotPromise<V>>;
}

/** Any region, whatever it keeps. */
export type RegionDef = ObjectRegionDef<any, any> | AnswerRegionDef<any>;

export interface ObjectRegion<K extends object, V> {
  /** The value kept for `key`, or the one `build` gives — kept unless `build` throws. */
  get(key: K, build: (key: K) => V): V;
}

/** What a builder answers: the value, and whether it is final and may be kept. */
export interface Answer<V> {
  value: V;
  /** `false` — not known yet, a miss that may change, a timeout: given back, not kept. */
  keep: boolean;
}

export interface AnswerRegion<V> {
  /**
   * The answer kept for `key`; or the one being built for it right now; or the one `build`
   * gives. An error of `build` is the error of everyone waiting, and is not kept.
   */
  ask(key: string, build: () => Promise<Answer<V>>): Promise<V>;
  /** Forgets the answers whose key matches; one being built for such a key is not kept. */
  drop(match: (key: string) => boolean): void;
}

export interface RegionStats {
  name: string;
  kind: "objects" | "answers";
  hits: number;
  misses: number;
  /** Answers: asked while the same question was being built. */
  joined?: number;
  /** Answers: kept now. */
  size?: number;
  /** Answers: being built now. */
  inflight?: number;
}

export interface Cache {
  objects<K extends object, V>(
    region: ObjectRegionDef<K, V>,
  ): ObjectRegion<K, V>;
  answers<V>(region: AnswerRegionDef<V>): AnswerRegion<V>;
  /**
   * Forgets everything — or, given a region, what that region keeps. A region taken before
   * stays usable, and is empty. An answer being built is given to who asked, and not kept.
   */
  flush(region?: RegionDef): void;
  /** How many times everything was flushed. */
  readonly generation: number;
  stats(): RegionStats[];
}

const isThenable = (value: unknown): boolean =>
  (typeof value === "object" || typeof value === "function") &&
  value !== null &&
  typeof (value as { then?: unknown }).then === "function";

class Objects<K extends object, V> implements ObjectRegion<K, V> {
  private map = new WeakMap<K, V>();
  hits = 0;
  misses = 0;
  constructor(readonly name: string) {}

  get(key: K, build: (key: K) => V): V {
    const map = this.map;
    const known = map.get(key);
    if (known !== undefined || map.has(key)) {
      this.hits++;
      return known as V;
    }
    this.misses++;
    const value = build(key);
    if (isThenable(value)) {
      // Refused here: its own rejection is not reported a second time.
      Promise.resolve(value).then(undefined, () => {});
      throw new TypeError(
        `cache region ${this.name}: an object region does not keep promises — use an answer region`,
      );
    }
    // Flushed while it was built: the value is given back, not kept.
    if (this.map === map) map.set(key, value);
    return value;
  }

  reset(): void {
    this.map = new WeakMap();
  }

  stats(): RegionStats {
    return {
      name: this.name,
      kind: "objects",
      hits: this.hits,
      misses: this.misses,
    };
  }
}

interface Flight<V> {
  promise: Promise<V>;
  /** Flushed or dropped while in the air: the answer goes to who asked, and is not kept. */
  stale: boolean;
}

class Answers<V> implements AnswerRegion<V> {
  private store = new Map<string, V>();
  private inflight = new Map<string, Flight<V>>();
  hits = 0;
  misses = 0;
  joined = 0;
  constructor(
    readonly name: string,
    readonly max: number,
  ) {}

  ask(key: string, build: () => Promise<Answer<V>>): Promise<V> {
    if (typeof key !== "string") {
      throw new TypeError(
        `cache region ${this.name}: the key must be a string, got ${typeof key}`,
      );
    }
    const store = this.store;
    if (store.has(key)) {
      const value = store.get(key) as V;
      // Used last: moved to the end, so it is the last to go.
      store.delete(key);
      store.set(key, value);
      this.hits++;
      return Promise.resolve(value);
    }
    const flying = this.inflight.get(key);
    if (flying) {
      this.joined++;
      return flying.promise;
    }
    this.misses++;
    let land!: (value: V) => void;
    let crash!: (error: unknown) => void;
    const flight: Flight<V> = {
      promise: new Promise<V>((resolve, reject) => {
        land = resolve;
        crash = reject;
      }),
      stale: false,
    };
    // In the air before the builder runs: a flush, a drop or the same question asked from
    // inside the builder — before its first await — meets this flight.
    const inflight = this.inflight;
    inflight.set(key, flight);
    const landed = () => {
      if (inflight.get(key) === flight) inflight.delete(key);
    };
    flight.promise.then(landed, landed);
    this.build(key, flight, build).then(land, crash);
    return flight.promise;
  }

  private async build(
    key: string,
    flight: Flight<V>,
    build: () => Promise<Answer<V>>,
  ): Promise<V> {
    const answer = await build();
    if (answer === null || typeof answer !== "object" || !("value" in answer)) {
      throw new TypeError(
        `cache region ${this.name}: a builder answers { value, keep }`,
      );
    }
    // Read once, before anything is checked: what is checked is what is kept and given,
    // and a getter that flushes has flushed by the time `stale` is read.
    const keep = answer.keep;
    const value = answer.value;
    if (typeof keep !== "boolean") {
      throw new TypeError(
        `cache region ${this.name}: a builder answers { value, keep }`,
      );
    }
    if (isThenable(value)) {
      // A promise kept as an answer would keep its rejection for ever. Its own rejection is
      // not reported a second time.
      Promise.resolve(value).then(undefined, () => {});
      throw new TypeError(
        `cache region ${this.name}: an answer is a value, not a promise — await it in the builder`,
      );
    }
    if (keep && !flight.stale) this.put(key, value);
    return value;
  }

  private put(key: string, value: V): void {
    const store = this.store;
    // The key is not there: a kept answer is a hit, and a key has one flight at a time.
    if (store.size >= this.max) {
      const oldest = store.keys().next();
      if (!oldest.done) store.delete(oldest.value);
    }
    store.set(key, value);
  }

  drop(match: (key: string) => boolean): void {
    for (const key of [...this.store.keys()]) {
      if (match(key)) this.store.delete(key);
    }
    for (const [key, flight] of [...this.inflight]) {
      if (!match(key)) continue;
      flight.stale = true;
      this.inflight.delete(key);
    }
  }

  reset(): void {
    for (const flight of this.inflight.values()) flight.stale = true;
    this.store = new Map();
    this.inflight = new Map();
  }

  stats(): RegionStats {
    return {
      name: this.name,
      kind: "answers",
      hits: this.hits,
      misses: this.misses,
      joined: this.joined,
      size: this.store.size,
      inflight: this.inflight.size,
    };
  }
}

/** A cache of one context. Two caches share nothing. */
export function createCache(): Cache {
  let generation = 0;
  // By the region itself, not by its name: two copies of a package do not share a region.
  const regions = new Map<object, Objects<any, any> | Answers<any>>();

  return {
    objects<K extends object, V>(
      region: ObjectRegionDef<K, V>,
    ): ObjectRegion<K, V> {
      if (region?.kind !== "objects") {
        throw new TypeError(
          "cache.objects takes a region made by objectRegion()",
        );
      }
      let state = regions.get(region);
      if (!state) {
        state = new Objects<K, V>(region.name);
        regions.set(region, state);
      }
      return state as Objects<K, V>;
    },
    answers<V>(region: AnswerRegionDef<V>): AnswerRegion<V> {
      if (region?.kind !== "answers") {
        throw new TypeError(
          "cache.answers takes a region made by answerRegion()",
        );
      }
      let state = regions.get(region);
      if (!state) {
        state = new Answers<V>(region.name, region.max);
        regions.set(region, state);
      }
      return state as Answers<V>;
    },
    flush(region?: RegionDef): void {
      if (region !== undefined) {
        regions.get(region)?.reset();
        return;
      }
      generation++;
      for (const state of regions.values()) state.reset();
    },
    get generation(): number {
      return generation;
    },
    stats(): RegionStats[] {
      return [...regions.values()].map((state) => state.stats());
    },
  };
}
