import { Atom, Collection, PropertiesOnly, Store, withKeyLock } from 'atoms';
import { delay } from '../utils/delay.ts';

export type JobStatus = 'pending' | 'leased' | 'done' | 'failed';

export class Job extends Atom<Job> {
  static readonly type = 'job';

  public queue = '';
  public payload: unknown = null;
  public status: JobStatus = 'pending';
  public attempts = 0;
  public maxAttempts = 3;
  public availableAt: Date = new Date();
  public leaseUntil?: Date;
  public workerId?: string;
  public lastError?: string;
  public idempotencyKey?: string;
  public createdAt: Date = new Date();
  public updatedAt: Date = new Date();

  static deserialize(value: PropertiesOnly<Job>): Job {
    return Object.assign(new Job(), value);
  }
}

export interface QueueOptions {
  /** How long a claimed job stays invisible. Defaults to 30 seconds. */
  leaseMs?: number;
  /** Default attempts per job. Defaults to 3. */
  maxAttempts?: number;
  /** Delay before a failed attempt becomes visible again. Defaults to 1s. */
  retryDelayMs?: number;
}

export interface EnqueueOptions {
  delayMs?: number;
  maxAttempts?: number;
  idempotencyKey?: string;
}

export interface NackOptions {
  retryDelayMs?: number;
}

export interface QueueStats {
  pending: number;
  leased: number;
  done: number;
  failed: number;
  total: number;
}

export interface QueueWorker {
  run(): Promise<void>;
  stop(): void;
}

export interface WorkerOptions {
  pollMs?: number;
}

/**
 * Durable queue over `Job` atoms.
 *
 * Semantics are at-least-once. A worker must be idempotent. Claim/ack/nack are
 * serialized with an in-process lock; multiple processes need a conditional
 * write / distributed lock to make `claim` safe.
 */
export class Queue {
  private readonly jobs: Collection<Job>;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;
  private readonly retryDelayMs: number;

  constructor(
    store: Store,
    options: QueueOptions = {},
  ) {
    this.jobs = store.collection(Job);
    this.leaseMs = options.leaseMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 1_000;
  }

  async enqueue(
    queueName: string,
    payload: unknown,
    options: EnqueueOptions = {},
  ): Promise<Job> {
    if (!queueName.trim()) throw new Error('Queue name is required');

    return await withKeyLock(`atoms-queue:${queueName}`, async () => {
      if (options.idempotencyKey) {
        const existing = await this.jobs.find({
          where: (job) =>
            job.queue === queueName &&
            job.idempotencyKey === options.idempotencyKey,
        });

        if (existing) return existing;
      }

      const now = new Date();
      const job = Object.assign(new Job(), {
        queue: queueName,
        payload,
        status: 'pending',
        attempts: 0,
        maxAttempts: options.maxAttempts ?? this.maxAttempts,
        availableAt: new Date(now.getTime() + (options.delayMs ?? 0)),
        createdAt: now,
        updatedAt: now,
        ...(options.idempotencyKey
          ? { idempotencyKey: options.idempotencyKey }
          : {}),
      });

      await this.jobs.save(job);
      return job;
    });
  }

  async claim(
    queueName: string,
    workerId: string,
    limit = 1,
  ): Promise<Job[]> {
    const take = Math.max(1, Math.min(100, Math.floor(limit)));

    return await withKeyLock(`atoms-queue:${queueName}`, async () => {
      const now = Date.now();
      const candidates = await this.jobs.list({
        where: (job) =>
          job.queue === queueName &&
          ((job.status === 'pending' &&
            new Date(job.availableAt).getTime() <= now) ||
            (job.status === 'leased' &&
              job.leaseUntil !== undefined &&
              new Date(job.leaseUntil).getTime() <= now)),
        orderBy: (job) => job.createdAt,
        limit: take,
      });

      const claimed: Job[] = [];

      for (const job of candidates) {
        if (job.attempts >= job.maxAttempts) {
          job.status = 'failed';
          job.updatedAt = new Date();
          job.leaseUntil = undefined;
          job.workerId = undefined;
          await this.jobs.save(job);
          continue;
        }

        job.status = 'leased';
        job.workerId = workerId;
        job.attempts += 1;
        job.leaseUntil = new Date(now + this.leaseMs);
        job.updatedAt = new Date();
        await this.jobs.save(job);
        claimed.push(job);
      }

      return claimed;
    });
  }

  async ack(jobOrId: Job | string): Promise<Job> {
    const identity = typeof jobOrId === 'string' ? jobOrId : jobOrId.identity;

    return await withKeyLock(
      `atoms-queue:${await this.queueName(identity)}`,
      async () => {
        const job = await this.jobs.get(identity);
        job.status = 'done';
        job.leaseUntil = undefined;
        job.workerId = undefined;
        job.updatedAt = new Date();
        await this.jobs.save(job);
        return job;
      },
    );
  }

  async nack(
    jobOrId: Job | string,
    error: unknown,
    options: NackOptions = {},
  ): Promise<Job> {
    const identity = typeof jobOrId === 'string' ? jobOrId : jobOrId.identity;

    return await withKeyLock(
      `atoms-queue:${await this.queueName(identity)}`,
      async () => {
        const job = await this.jobs.get(identity);
        const now = new Date();

        job.lastError = error instanceof Error ? error.message : String(error);
        job.leaseUntil = undefined;
        job.workerId = undefined;
        job.updatedAt = now;

        if (job.attempts >= job.maxAttempts) {
          job.status = 'failed';
        } else {
          job.status = 'pending';
          job.availableAt = new Date(
            now.getTime() + (options.retryDelayMs ?? this.retryDelayMs),
          );
        }

        await this.jobs.save(job);
        return job;
      },
    );
  }

  async stats(queueName: string): Promise<QueueStats> {
    const all = await this.jobs.list({
      where: (job) => job.queue === queueName,
    });

    return {
      pending: all.filter((job) => job.status === 'pending').length,
      leased: all.filter((job) => job.status === 'leased').length,
      done: all.filter((job) => job.status === 'done').length,
      failed: all.filter((job) => job.status === 'failed').length,
      total: all.length,
    };
  }

  async processOne(
    queueName: string,
    workerId: string,
    handler: (job: Job) => void | Promise<void>,
  ): Promise<boolean> {
    const [job] = await this.claim(queueName, workerId, 1);
    if (!job) return false;

    try {
      await handler(job);
    } catch (error) {
      await this.nack(job, error);
      return true;
    }

    await this.ack(job);
    return true;
  }

  worker(
    queueName: string,
    workerId: string,
    handler: (job: Job) => void | Promise<void>,
    options: WorkerOptions = {},
  ): QueueWorker {
    let stopped = false;
    const pollMs = options.pollMs ?? 250;

    return {
      run: async () => {
        while (!stopped) {
          const worked = await this.processOne(queueName, workerId, handler);
          if (!worked) await delay(pollMs);
        }
      },
      stop() {
        stopped = true;
      },
    };
  }

  private async queueName(identity: string): Promise<string> {
    return (await this.jobs.get(identity)).queue;
  }
}
