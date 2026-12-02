import { Path, Serialized, Serializer, StorageDriver } from '../interfaces.ts';
import { fs } from './driver/fs.ts';
import { cached, CacheOptions } from './driver/cache.ts';
import { createMemoryDriver } from './driver/memory.ts';
import { json } from './serializer/json.ts';
import { AtomClassWithDestructor } from '../interfaces.ts';
import { Store } from './store.ts';

export interface CreateStoreOptions {
  root: Path;
  driver?: StorageDriver;
  serializer?: Serializer;
  extension?: string;
  /** Wrap the driver in a read-through cache. */
  cache?: boolean | CacheOptions;
  types?:
    | Record<string, AtomClassWithDestructor>
    | AtomClassWithDestructor[];
}

type StoreConfig = Omit<CreateStoreOptions, 'root' | 'driver'>;

export function createStore(options: CreateStoreOptions): Store {
  const baseDriver = options.driver ?? fs;
  const driver = options.cache
    ? cached(
      baseDriver,
      typeof options.cache === 'object' ? options.cache : {},
    )
    : baseDriver;

  return new Store({
    root: options.root,
    driver,
    serializer: options.serializer ?? json,
    extension: options.extension,
    types: options.types,
  });
}

/**
 * Filesystem-backed store. If the path is an S3FS/FUSE mount, this is also an
 * S3-backed store: listing uses one prefix scan and writes are atomic puts.
 */
export function createFs(
  rootPath: string,
  options: StoreConfig = {},
): Store {
  return createStore({
    root: rootPath,
    driver: fs,
    ...options,
  });
}

export function createMemory(
  rootPath = '/tmp',
  options: StoreConfig = {},
): Store & { data: Map<Path, Serialized> } {
  const driver = createMemoryDriver();
  const store = createStore({
    root: rootPath,
    driver,
    ...options,
  });

  return Object.assign(store, { data: driver.data });
}
