import { Path, Serialized, StorageDriver } from '../../interfaces.ts';

export interface CacheOptions {
  /** Maximum number of cached documents. Defaults to 1000. */
  maxEntries?: number;
  /** Document TTL in milliseconds. Defaults to 30 seconds. */
  ttlMs?: number;
  /** Prefix-list TTL in milliseconds. Defaults to 1 second. */
  listTtlMs?: number;
  /** Set to false to never cache prefix listings. */
  cacheLists?: boolean;
}

export interface CacheStats {
  hits: number;
  misses: number;
  listHits: number;
  listMisses: number;
  evictions: number;
}

export interface CachedDriver extends StorageDriver {
  clear(): void;
  readonly stats: CacheStats;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Read-through cache in front of any driver. Writes are write-through and
 * invalidate prefix listings, so a single process sees its own writes
 * immediately. Other processes can still write behind its back; `ttlMs` bounds
 * how long that stale window lasts.
 */
export function cached(
  driver: StorageDriver,
  options: CacheOptions = {},
): CachedDriver {
  const maxEntries = options.maxEntries ?? 1000;
  const ttlMs = options.ttlMs ?? 30_000;
  const listTtlMs = options.listTtlMs ?? 1_000;
  const cacheLists = options.cacheLists ?? true;

  const documents = new Map<Path, CacheEntry<Serialized>>();
  const lists = new Map<Path, CacheEntry<Path[]>>();
  const stats: CacheStats = {
    hits: 0,
    misses: 0,
    listHits: 0,
    listMisses: 0,
    evictions: 0,
  };

  const evict = <T>(map: Map<Path, CacheEntry<T>>) => {
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value as Path | undefined;
      if (oldest === undefined) return;
      map.delete(oldest);
      stats.evictions++;
    }
  };

  const readDocument = (path: Path): Serialized | undefined => {
    const entry = documents.get(path);
    if (!entry) {
      stats.misses++;
      return undefined;
    }

    if (entry.expiresAt <= Date.now()) {
      documents.delete(path);
      stats.misses++;
      return undefined;
    }

    // Refresh LRU order.
    documents.delete(path);
    documents.set(path, entry);
    stats.hits++;

    return entry.value;
  };

  return {
    stats,

    clear() {
      documents.clear();
      lists.clear();
    },

    async set(path: Path, data: Serialized): Promise<void> {
      await driver.set(path, data);
      documents.set(path, { value: data, expiresAt: Date.now() + ttlMs });
      evict(documents);
      lists.clear();
    },

    async get(path: Path): Promise<Serialized | undefined> {
      const cachedValue = readDocument(path);
      if (cachedValue !== undefined) return cachedValue;

      const value = await driver.get(path);
      if (value !== undefined) {
        documents.set(path, {
          value,
          expiresAt: Date.now() + ttlMs,
        });
        evict(documents);
      }

      return value;
    },

    async list(prefix: Path): Promise<Path[]> {
      if (cacheLists) {
        const entry = lists.get(prefix);

        if (entry && entry.expiresAt > Date.now()) {
          stats.listHits++;
          return [...entry.value];
        }

        if (entry) lists.delete(prefix);
      }

      stats.listMisses++;
      const paths = await driver.list(prefix);

      if (cacheLists) {
        lists.set(prefix, {
          value: paths,
          expiresAt: Date.now() + listTtlMs,
        });
        evict(lists);
      }

      return [...paths];
    },

    async delete(path: Path): Promise<void> {
      await driver.delete(path);
      documents.delete(path);
      lists.clear();
    },

    async has(path: Path): Promise<boolean> {
      if (readDocument(path) !== undefined) return true;
      return await driver.has(path);
    },
  };
}
