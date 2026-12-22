interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class QueryCache {
  private store = new Map<string, CacheEntry<unknown>>();
  private defaultTtlMs = 120 * 1000;

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlSeconds = 120): void {
    this.store.set(key, {
      value,
      expiresAt: Date.now() + (ttlSeconds > 0 ? ttlSeconds * 1000 : this.defaultTtlMs)
    });
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  invalidateOpportunityCaches(): void {
    this.invalidatePrefix('opp:');
    this.invalidatePrefix('stats:');
    this.invalidatePrefix('sitemap:');
    this.invalidatePrefix('rec:');
  }
}

export const queryCache = new QueryCache();
