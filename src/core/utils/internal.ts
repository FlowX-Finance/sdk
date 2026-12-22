/**
 * Small, dependency-free helpers replacing lodash / p-limit / node-cache /
 * crypto-js / object-hash so the SDK stays browser-safe and lean.
 * Internal: not re-exported from the package root.
 */

export const isNil = (value: unknown): value is null | undefined =>
  value === null || value === undefined;

export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size <= 0) return [];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export const uniq = <T>(items: readonly T[]): T[] => Array.from(new Set(items));

/** Deep clone that preserves prototypes (class instances, BN, ...). */
export function cloneDeep<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value as object)) return seen.get(value as object) as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Uint8Array) return value.slice() as T;
  if (Array.isArray(value)) {
    const arr: unknown[] = [];
    seen.set(value, arr);
    for (const item of value) arr.push(cloneDeep(item, seen));
    return arr as T;
  }
  if (value instanceof Map) {
    const m = new Map();
    seen.set(value, m);
    value.forEach((v, k) => m.set(k, cloneDeep(v, seen)));
    return m as T;
  }
  const out = Object.create(Object.getPrototypeOf(value));
  seen.set(value as object, out);
  for (const key of Reflect.ownKeys(value as object)) {
    const desc = Object.getOwnPropertyDescriptor(value as object, key)!;
    if ('value' in desc) desc.value = cloneDeep(desc.value, seen);
    Object.defineProperty(out, key, desc);
  }
  return out;
}

/** Deterministic JSON (sorted object keys, bigint-safe) used for cache keys. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (typeof v === 'bigint') return v.toString();
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.keys(v)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = (v as Record<string, unknown>)[k];
          return acc;
        }, {});
    }
    return v;
  });
}

/** Minimal p-limit replacement. */
export function pLimit(concurrency: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    active--;
    queue.shift()?.();
  };
  return <T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = () => {
        active++;
        fn().then(resolve, reject).finally(next);
      };
      if (active < concurrency) run();
      else queue.push(run);
    });
}

/** Minimal TTL cache with the subset of the node-cache API the SDK uses. */
export class TtlCache {
  private store = new Map<string, { value: unknown; expiresAt: number }>();
  constructor(private readonly stdTTLSeconds = 0) {}

  get<T>(key: string): T | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt !== 0 && hit.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value as T;
  }

  /** ttlSeconds = 0 means "never expires" (node-cache semantics). */
  set<T>(key: string, value: T, ttlSeconds: number = this.stdTTLSeconds): boolean {
    this.store.set(key, {
      value,
      expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : 0,
    });
    return true;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  del(key: string): number {
    return this.store.delete(key) ? 1 : 0;
  }

  flushAll(): void {
    this.store.clear();
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }
}
