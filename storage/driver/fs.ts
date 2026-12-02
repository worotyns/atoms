import { Path, Serialized, StorageDriver } from '../../interfaces.ts';
import { dirname, joinPath } from '../../utils.ts';

export interface FsDriverOptions {
  /**
   * Flush each document before the atomic rename. Defaults to true. Turning it
   * off is a big win for caches/derived data, but a crash can lose the last
   * writes even though readers never see a half-written file.
   */
  fsync?: boolean;
}

async function writeAtomically(
  path: Path,
  data: Serialized,
  fsync: boolean,
): Promise<void> {
  const directory = dirname(path);
  await Deno.mkdir(directory, { recursive: true });

  const temporaryPath = `${path}.${crypto.randomUUID()}.tmp`;
  const bytes = new TextEncoder().encode(data);
  const file = await Deno.open(temporaryPath, {
    createNew: true,
    write: true,
  });

  try {
    let offset = 0;
    while (offset < bytes.length) {
      offset += await file.write(bytes.subarray(offset));
    }
    if (fsync) {
      // Make sure the bytes are on disk before the rename makes them visible.
      await file.sync();
    }
  } catch (error) {
    await Deno.remove(temporaryPath).catch(() => {});
    throw error;
  } finally {
    file.close();
  }

  try {
    await Deno.rename(temporaryPath, path);
  } catch (error) {
    await Deno.remove(temporaryPath).catch(() => {});
    throw error;
  }
}

export function createFsDriver(
  options: FsDriverOptions = {},
): StorageDriver {
  const fsync = options.fsync ?? true;

  return {
    async set(path: Path, data: Serialized): Promise<void> {
      await writeAtomically(path, data, fsync);
    },

    async get(path: Path): Promise<Serialized | undefined> {
      try {
        return await Deno.readTextFile(path);
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) return undefined;
        if (error instanceof Deno.errors.NotADirectory) return undefined;
        throw error;
      }
    },

    async list(prefix: Path): Promise<Path[]> {
      const paths: Path[] = [];

      try {
        const stat = await Deno.stat(prefix);
        if (stat.isFile) return [prefix];
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) return [];
        throw error;
      }

      const walk = async (directory: Path): Promise<void> => {
        for await (const entry of Deno.readDir(directory)) {
          const path = joinPath(directory, entry.name);

          if (entry.isDirectory) {
            await walk(path);
          } else if (entry.isFile) {
            paths.push(path);
          }
        }
      };

      try {
        await walk(prefix);
      } catch (error) {
        if (
          error instanceof Deno.errors.NotFound ||
          error instanceof Deno.errors.NotADirectory
        ) {
          return [];
        }
        throw error;
      }

      return paths;
    },

    async delete(path: Path): Promise<void> {
      try {
        await Deno.remove(path);
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) return;
        throw error;
      }
    },

    async has(path: Path): Promise<boolean> {
      try {
        return (await Deno.stat(path)).isFile;
      } catch (error) {
        if (error instanceof Deno.errors.NotFound) return false;
        throw error;
      }
    },
  };
}

export const fs = createFsDriver();
