import { Path } from '../interfaces.ts';
import { WithLoggerOpts } from './logger.ts';

export class LockFile {
  private readonly lockPath: Path;

  constructor(
    path: Path,
    private readonly opts: WithLoggerOpts = { logger: console },
  ) {
    this.lockPath = path + '.lock';
  }

  public getPath() {
    return this.lockPath;
  }

  isLocked() {
    try {
      Deno.statSync(this.lockPath);
      return true;
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return false;
      return false;
    }
  }

  isStale(maxAgeMs: number) {
    try {
      const stat = Deno.statSync(this.lockPath);
      const modified = stat.mtime?.getTime() ?? 0;
      return Date.now() - modified > maxAgeMs;
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return false;
      throw error;
    }
  }

  /**
   * Creates the lock atomically with `O_EXCL`. Returns `false` when another
   * process already owns it.
   */
  tryLock(): boolean {
    try {
      const file = Deno.openSync(this.lockPath, {
        createNew: true,
        write: true,
      });

      try {
        file.writeSync(
          new TextEncoder().encode(
            JSON.stringify({ pid: Deno.pid, at: Date.now() }),
          ),
        );
      } finally {
        file.close();
      }

      return true;
    } catch (error) {
      if (error instanceof Deno.errors.AlreadyExists) return false;
      throw error;
    }
  }

  lock() {
    if (!this.tryLock()) {
      throw new Error(`Lock file already exists: ${this.lockPath}`);
    }
  }

  unlock() {
    try {
      Deno.removeSync(this.lockPath);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return;
      this.opts.logger.error(
        'Cannot remove lock file',
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  }
}
