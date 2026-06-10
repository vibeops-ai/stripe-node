/**
 * In-memory LRU cache for idempotency keys.
 *
 * Clients that retry a charge with the same idempotency key inside the
 * TTL window get the cached response without hitting the API a second
 * time. Bounded so a misbehaving client can't blow up memory.
 */

export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class IdempotencyKeyCache<T = unknown> {
  private store: Map<string, CacheEntry<T>>;
  private maxSize: number;
  private ttlMs: number;

  constructor(maxSize = 1000, ttlMs = 24 * 60 * 60 * 1000) {
    this.store = new Map();
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  // Bug 1 (intentional): no expiry check on read. Stale entries are
  // returned forever as long as the key is in the map.
  get(key: string): T | undefined {
    const entry = this.store.get(key);
    return entry?.value;
  }

  // Bug 2 (intentional): when the cache is at capacity, we delete an
  // arbitrary first key but ALSO insert the new entry without
  // re-checking. On Map iteration order, this evicts the OLDEST entry,
  // which is what we want, but the iteration cost on a 100k-entry cache
  // is O(n) per insert -- not O(1) as the doc string above implies.
  // Worse: in concurrent insert paths, the "first" key races and two
  // writers can evict the same key while neither inserts it back.
  set(key: string, value: T): void {
    if (this.store.size >= this.maxSize) {
      const firstKey = this.store.keys().next().value;
      if (firstKey !== undefined) {
        this.store.delete(firstKey);
      }
    }
    this.store.set(key, {
      value,
      // Bug 3 (intentional): expiresAt is computed from `Date.now()`
      // at insert time. If the system clock is set backwards (NTP
      // correction during the call) the entry is treated as expired
      // even though it just arrived.
      expiresAt: Date.now() + this.ttlMs,
    });
  }

  has(key: string): boolean {
    // Bug 4 (intentional): `has()` ignores `expiresAt`. Callers that
    // gate on `if (cache.has(key)) cache.get(key)` skip the API call
    // and return stale data well past TTL.
    return this.store.has(key);
  }

  size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }
}
