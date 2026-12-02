import { Atom, Collection, PropertiesOnly, Store, withKeyLock } from 'atoms';
import { delay } from '../utils/delay.ts';
import { AppendOptions, EventLog } from './log.ts';
import { LogEvent } from './events.ts';

export class Subscription extends Atom<Subscription> {
  static readonly type = 'subscription';

  public topic = '';
  public name = '';
  /** Last delivered event seq. 0 means "before the first event". */
  public cursor = 0;
  public createdAt: Date = new Date();
  public updatedAt: Date = new Date();

  static deserialize(value: PropertiesOnly<Subscription>): Subscription {
    return Object.assign(new Subscription(), value);
  }
}

export interface PollOptions {
  limit?: number;
}

export interface PubSubWorkerOptions {
  pollMs?: number;
  onError?: (error: unknown) => void;
}

export interface PubSubWorker {
  run(): Promise<void>;
  stop(): void;
}

/**
 * Durable pub/sub over the event log. Each subscription is just a cursor atom;
 * delivery is at-least-once and the handler must be idempotent.
 *
 * Live SSE/WebSocket push can be added on top by reading after the same cursor.
 */
export class PubSub {
  private readonly log: EventLog;
  private readonly subscriptions: Collection<Subscription>;

  constructor(store: Store) {
    this.log = new EventLog(store);
    this.subscriptions = store.collection(Subscription);
  }

  async publish(
    topic: string,
    kind: string,
    payload: unknown,
    options: AppendOptions = {},
  ): Promise<LogEvent> {
    return await this.log.append(topic, kind, payload, options);
  }

  async subscribe(topic: string, name: string): Promise<Subscription> {
    if (!topic.trim() || !name.trim()) {
      throw new Error('Topic and subscription name are required');
    }

    return await withKeyLock(`atoms-pubsub:${topic}:${name}`, async () => {
      const existing = await this.subscriptions.find({
        where: (subscription) =>
          subscription.topic === topic && subscription.name === name,
      });
      if (existing) return existing;

      const subscription = Object.assign(new Subscription(), {
        topic,
        name,
        cursor: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await this.subscriptions.save(subscription);
      return subscription;
    });
  }

  async seek(
    topic: string,
    name: string,
    cursor: number,
  ): Promise<Subscription> {
    if (!Number.isInteger(cursor) || cursor < 0) {
      throw new Error('Cursor must be a non-negative integer');
    }

    const subscription = await this.subscribe(topic, name);
    subscription.cursor = cursor;
    subscription.updatedAt = new Date();
    await this.subscriptions.save(subscription);
    return subscription;
  }

  /**
   * Delivers the next batch. The cursor advances only after the handler
   * succeeds, so a crash redelivers the same event.
   */
  async poll(
    topic: string,
    name: string,
    handler: (event: LogEvent) => void | Promise<void>,
    options: PollOptions = {},
  ): Promise<number> {
    const subscription = await this.subscribe(topic, name);
    const events = await this.log.read(topic, {
      afterSeq: subscription.cursor,
      limit: options.limit ?? 100,
    });

    for (const event of events) {
      await handler(event);
      subscription.cursor = event.seq;
      subscription.updatedAt = new Date();
      await this.subscriptions.save(subscription);
    }

    return events.length;
  }

  worker(
    topic: string,
    name: string,
    handler: (event: LogEvent) => void | Promise<void>,
    options: PubSubWorkerOptions = {},
  ): PubSubWorker {
    let stopped = false;
    const pollMs = options.pollMs ?? 250;

    return {
      run: async () => {
        while (!stopped) {
          try {
            const delivered = await this.poll(topic, name, handler);
            if (delivered === 0) await delay(pollMs);
          } catch (error) {
            options.onError?.(error);
            await delay(pollMs);
          }
        }
      },
      stop() {
        stopped = true;
      },
    };
  }
}
