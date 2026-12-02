import { Atom, PropertiesOnly } from 'atoms';

/** One append-only stream of events. */
export class Stream extends Atom<Stream> {
  static readonly type = 'stream';

  public name = '';
  public nextSeq = 0;
  public createdAt: Date = new Date();
  public updatedAt: Date = new Date();

  static deserialize(value: PropertiesOnly<Stream>): Stream {
    return Object.assign(new Stream(), value);
  }
}

/**
 * Immutable event. `seq` is assigned per stream and is the cursor used by
 * queues and subscriptions.
 */
export class LogEvent extends Atom<LogEvent> {
  static readonly type = 'event';

  public stream = '';
  public seq = 0;
  public kind = '';
  public payload: unknown = null;
  public createdAt: Date = new Date();
  public idempotencyKey?: string;

  static deserialize(value: PropertiesOnly<LogEvent>): LogEvent {
    return Object.assign(new LogEvent(), value);
  }
}
