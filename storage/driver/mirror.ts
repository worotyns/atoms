import { Path, Serialized, StorageDriver } from '../../interfaces.ts';
import { joinPath } from '../../utils.ts';

/**
 * Writes every object to all drivers and reads from the first healthy one.
 * This is the simplest "RAID 1" style replication: cheap, predictable and
 * enough when the underlying object store already handles durability.
 */
export function mirror(drivers: StorageDriver[]): StorageDriver {
  if (drivers.length === 0) {
    throw new Error('mirror() requires at least one driver');
  }

  return {
    async set(path: Path, data: Serialized): Promise<void> {
      const results = await Promise.allSettled(
        drivers.map((driver) => driver.set(path, data)),
      );
      const errors = results
        .filter((result): result is PromiseRejectedResult =>
          result.status === 'rejected'
        )
        .map((result) => result.reason);

      if (errors.length > 0) {
        throw new AggregateError(
          errors,
          `Failed to write "${path}" to ${errors.length} of ${drivers.length} replicas`,
        );
      }
    },

    async get(path: Path): Promise<Serialized | undefined> {
      const errors: unknown[] = [];

      for (const driver of drivers) {
        try {
          const value = await driver.get(path);
          if (value !== undefined) return value;
        } catch (error) {
          errors.push(error);
        }
      }

      if (errors.length === drivers.length) {
        throw new AggregateError(errors, `Failed to read "${path}"`);
      }

      return undefined;
    },

    async list(prefix: Path): Promise<Path[]> {
      const errors: unknown[] = [];

      for (const driver of drivers) {
        try {
          return await driver.list(prefix);
        } catch (error) {
          errors.push(error);
        }
      }

      throw new AggregateError(errors, `Failed to list "${prefix}"`);
    },

    async delete(path: Path): Promise<void> {
      const results = await Promise.allSettled(
        drivers.map((driver) => driver.delete(path)),
      );
      const errors = results
        .filter((result): result is PromiseRejectedResult =>
          result.status === 'rejected'
        )
        .map((result) => result.reason);

      if (errors.length > 0) {
        throw new AggregateError(
          errors,
          `Failed to delete "${path}" from ${errors.length} of ${drivers.length} replicas`,
        );
      }
    },

    async has(path: Path): Promise<boolean> {
      for (const driver of drivers) {
        if (await driver.has(path)) return true;
      }

      return false;
    },
  };
}

/**
 * Prefixes every key with `root`. Useful for making several stores share the
 * same driver, or for mounting the same logical store on multiple disks:
 *
 * ```ts
 * const replica = mirror([
 *   mount(fs, '/mnt/disk-a'),
 *   mount(fs, '/mnt/disk-b'),
 * ]);
 * ```
 */
export function mount(driver: StorageDriver, root: Path): StorageDriver {
  const normalizedRoot = root.replace(/\/+$/, '');
  const toDriverPath = (path: Path) => joinPath(normalizedRoot, path);

  const fromDriverPath = (path: Path) => {
    if (path === normalizedRoot) return '';
    if (path.startsWith(`${normalizedRoot}/`)) {
      return path.slice(normalizedRoot.length + 1);
    }
    return path;
  };

  return {
    set(path, data) {
      return driver.set(toDriverPath(path), data);
    },
    get(path) {
      return driver.get(toDriverPath(path));
    },
    async list(prefix) {
      const paths = await driver.list(toDriverPath(prefix));
      return paths.map(fromDriverPath);
    },
    delete(path) {
      return driver.delete(toDriverPath(path));
    },
    has(path) {
      return driver.has(toDriverPath(path));
    },
  };
}
