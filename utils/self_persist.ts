import { Logger } from './logger.ts';

export class SelfPersist {
  private changesCount = 0;
  private isPersistingNow = false;

  private lastPersisted: Date = new Date();

  private readonly interval: ReturnType<typeof setInterval>;

  constructor(
    private readonly persist: () => Promise<void>,
    private readonly intervalMs: number,
    private readonly changesCalls: number,
  ) {
    this.interval = setInterval(async () => {
      if (this.isPersistingNow) {
        return;
      }

      const now = new Date();
      const diff = now.getTime() - this.lastPersisted.getTime();

      if (diff > this.intervalMs) {
        try {
          await this.internalPersist();
        } catch (error) {
          console.error('SelfPersist: background persist failed', error);
        }
      }
    }, this.intervalMs);
  }

  private resetCounters() {
    this.lastPersisted = new Date();
    this.changesCount = 0;
  }

  public async touch() {
    this.changesCount++;
    if (this.changesCount >= this.changesCalls) {
      await this.internalPersist();
    }
  }

  private async internalPersist() {
    if (this.isPersistingNow) return;

    this.isPersistingNow = true;
    try {
      await this.persist();
      // Only reset after a successful write. On failure the changes are kept
      // so the next touch/interval can retry them.
      this.resetCounters();
    } finally {
      this.isPersistingNow = false;
    }
  }

  stop() {
    clearInterval(this.interval);
  }
}
