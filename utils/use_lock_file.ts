import { Path } from '../interfaces.ts';
import { LockFile } from './lock_file.ts';
import { WithLoggerOpts } from './logger.ts';

export interface UseLockFileOptions extends WithLoggerOpts {
  /** Remove a lock older than this many milliseconds. Disabled by default. */
  staleMs?: number;
}

/**
 * Runs `callback` while holding a lock file. The lock is always released, even
 * when the callback throws.
 */
export async function useLockFile<T>(
  callback: () => Promise<T>,
  lockFilePath: Path,
  opts: UseLockFileOptions = { logger: console },
): Promise<T> {
  const lockFile = new LockFile(lockFilePath, opts);

  if (lockFile.isLocked()) {
    if (opts.staleMs !== undefined && lockFile.isStale(opts.staleMs)) {
      lockFile.unlock();
    } else {
      throw new Error(
        'Cannot run, lock file found - ' + lockFile.getPath(),
      );
    }
  }

  if (!lockFile.tryLock()) {
    throw new Error(
      'Cannot run, lock file found - ' + lockFile.getPath(),
    );
  }

  try {
    return await callback();
  } finally {
    lockFile.unlock();
  }
}
