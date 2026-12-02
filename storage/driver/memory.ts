import { Path, Serialized, StorageDriver } from '../../interfaces.ts';

export interface MemoryDriver extends StorageDriver {
  /** Raw path -> serialized document map, useful in tests. */
  readonly data: Map<Path, Serialized>;
}

export function createMemoryDriver(): MemoryDriver {
  const data = new Map<Path, Serialized>();

  return {
    data,

    set(path: Path, value: Serialized): Promise<void> {
      data.set(path, value);
      return Promise.resolve();
    },

    get(path: Path): Promise<Serialized | undefined> {
      return Promise.resolve(data.get(path));
    },

    list(prefix: Path): Promise<Path[]> {
      const normalized = prefix.replace(/\/+$/, '');
      const paths = [...data.keys()].filter((path) =>
        normalized === '' ||
        path === normalized ||
        path.startsWith(`${normalized}/`)
      );

      return Promise.resolve(paths.sort());
    },

    delete(path: Path): Promise<void> {
      data.delete(path);
      return Promise.resolve();
    },

    has(path: Path): Promise<boolean> {
      return Promise.resolve(data.has(path));
    },
  };
}

/** Legacy singleton, kept for code that imported `memory` directly. */
export const memory = createMemoryDriver();
