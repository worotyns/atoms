import { Collection, Store, withKeyLock } from 'atoms';
import { LogEvent, Stream } from './events.ts';

export interface AppendOptions {
  /** Return the existing event instead of appending a duplicate. */
  idempotencyKey?: string;
}

export interface ReadOptions {
  /** Exclusive cursor. Start at 0 to get event seq 1. */
  afterSeq?: number;
  limit?: number;
}

/**
 * Durable append-only log built from two atoms: `Stream` and `LogEvent`.
 *
 * The log is the primitive. Queue and pub/sub are cursor/lease views over it.
 * Appends are serialized in one process with `withKeyLock`; multi-process
 * writers need conditional writes or a distributed lock.
 */
export class EventLog {
  private readonly streams: Collection<Stream>;
  private readonly events: Collection<LogEvent>;

  constructor(private readonly store: Store) {
    this.streams = store.collection(Stream);
    this.events = store.collection(LogEvent);
  }

  async open(name: string): Promise<Stream> {
    if (!name.trim()) throw new Error('Stream name is required');

    const existing = await this.streams.find({
      where: (stream) => stream.name === name,
    });
    if (existing) return existing;

    return await withKeyLock(`atoms-log-open:${name}`, async () => {
      const current = await this.streams.find({
        where: (stream) => stream.name === name,
      });
      if (current) return current;

      const stream = Object.assign(new Stream(), {
        name,
        // seq 0 is "before the first event"
        nextSeq: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await this.streams.save(stream);
      return stream;
    });
  }

  async append(
    streamName: string,
    kind: string,
    payload: unknown,
    options: AppendOptions = {},
  ): Promise<LogEvent> {
    if (!kind.trim()) throw new Error('Event kind is required');

    return await withKeyLock(`atoms-log:${streamName}`, async () => {
      const stream = await this.open(streamName);

      if (options.idempotencyKey) {
        const existing = await this.events.find({
          where: (event) =>
            event.stream === streamName &&
            event.idempotencyKey === options.idempotencyKey,
        });

        if (existing) return existing;
      }

      const seq = Math.max(1, stream.nextSeq);
      stream.nextSeq = seq + 1;
      stream.updatedAt = new Date();

      // Advance the cursor first. A crash can leave a gap in the log, but it
      // will not cause two events with the same seq.
      await this.streams.save(stream);

      const event = Object.assign(new LogEvent(), {
        stream: streamName,
        seq,
        kind,
        payload,
        createdAt: new Date(),
        ...(options.idempotencyKey
          ? { idempotencyKey: options.idempotencyKey }
          : {}),
      });

      await this.events.save(event);
      return event;
    });
  }

  async read(
    streamName: string,
    options: ReadOptions = {},
  ): Promise<LogEvent[]> {
    const afterSeq = options.afterSeq ?? 0;
    const limit = options.limit ?? 1000;

    return await this.events.list({
      where: (event) => event.stream === streamName && event.seq > afterSeq,
      orderBy: (event) => event.seq,
      limit,
    });
  }

  async latestSeq(streamName: string): Promise<number> {
    const stream = await this.open(streamName);
    return Math.max(0, stream.nextSeq - 1);
  }

  /**
   * Retention helper: removes events older than `beforeSeq` (exclusive).
   * Subscribers that have not reached that cursor will miss them.
   */
  async prune(streamName: string, beforeSeq: number): Promise<number> {
    const old = await this.events.list({
      where: (event) => event.stream === streamName && event.seq < beforeSeq,
    });

    for (const event of old) {
      await this.events.remove(event.identity);
    }

    return old.length;
  }
}
