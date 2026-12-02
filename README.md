# Atoms

A tiny document store for Deno. No SQL, no ORM, no schema server: your classes
are the schema and the filesystem (or S3FS / an S3-like bucket) is the database.

```ts
const store = createFs('./data');
const tasks = store.collection(Task);

await tasks.save(task);
const open = await tasks.list({
  where: (task) => !task.completed,
  orderBy: (task) => task.createdAt,
  order: 'desc',
});
```

## Why

- **Native objects.** You persist and restore class instances, not rows.
- **Inspectable data.** Every document is plain JSON under a predictable path.
- **Cheap listing.** Documents live in `root/<type>/`, so a collection is one
  prefix scan, not a full scan with a type guess.
- **Works on object storage.** The driver contract only needs
  `get/set/list/delete/has`; S3FS and native S3/R2 drivers fit naturally.
- **Small surface.** `persist`, `restore`, `list`, `update`, `remove`, `gc`.

## Quick start

```ts
import {
  Atom,
  createFs,
  PropertiesOnly,
} from 'https://deno.land/x/atoms/mod.ts';

class Task extends Atom<Task> {
  // Optional but recommended: a stable collection name.
  static readonly type = 'task';

  public title = '';
  public completed = false;
  public createdAt: Date = new Date();

  static deserialize(value: PropertiesOnly<Task>): Task {
    return Object.assign(new Task(), value);
  }
}

const store = createFs('./data');
const task = Object.assign(new Task(), { title: 'write docs' });

await store.persist(task);

const restored = await store.restore(task.identity, Task);
const all = await store.collection(Task).list();
```

Layout:

```text
data/
  task/
    0mx5z3kmwlfshdln5.json
  .meta/
    roots/
      task/
        0mx5z3kmwlfshdln5.json
```

The `.meta/roots` marker is what makes GC safe: a directly persisted atom is a
root, and everything reachable from it is kept.

## Listing and helpers

`store.collection(Class)` gives you a small, typed facade:

```ts
const tasks = store.collection(Task);

await tasks.save(task); // upsert
await tasks.get(task.identity); // throws AtomNotFoundError
await tasks.getOrNull(task.identity);
await tasks.has(task.identity);
await tasks.remove(task.identity);

const page = await tasks.list({
  where: (task) => !task.completed,
  orderBy: (task) => task.createdAt,
  order: 'desc',
  limit: 20,
  offset: 40,
});

const first = await tasks.find({ where: (task) => task.title === 'docs' });
const count = await tasks.count({ where: (task) => task.completed });
const ids = await tasks.ids();

for await (const task of tasks.iterate({ where: (t) => !t.completed })) {
  // streaming read; useful when you do not want to build one big array
}

await tasks.update(task.identity, (task) => {
  task.completed = true;
});
```

`list` is evaluated client-side. That is deliberate: no query language, no
hidden SQL, no server to run. Add indexes only when a benchmark tells you to.

## Nested objects

References are persisted as separate documents and resolved recursively. Deep
graphs such as `Board -> Task -> Comment` work, and shared children are written
once.

```ts
class Board extends Atom<Board> {
  static readonly type = 'board';
  public tasks: Task[] = [];

  static deserialize(value: PropertiesOnly<Board>): Board {
    return Object.assign(new Board(), value, {
      tasks: value.tasks.map((task) => Task.deserialize(task)),
    });
  }
}

await store.persist(board); // board + tasks + comments
const restored = await store.restore(board.identity, Board);
```

Cyclic graphs can be persisted, but restoring a cycle is rejected with a clear
error. Keep cycles out of the document graph; model them as IDs and resolve in
application code.

## Migrations

Bump `static version`, point `static prev` at the previous class, and implement
`migrate`. The store writes `$version` only for versioned classes and applies the
chain on read. Nested documents are migrated before the parent deserializes
them.

```ts
class TaskV1 extends Atom<TaskV1> {
  static readonly type = 'task';
  static readonly version = 1;
  public title = '';
  public completed = false;
}

class Task extends Atom<Task> {
  static readonly type = 'task';
  static readonly version = 2;
  static readonly prev = TaskV1;

  public title = '';
  public done = false;

  static migrate(value: Record<string, unknown>, fromVersion: number) {
    if (fromVersion < 2) {
      value.done = Boolean(value.completed);
      delete value.completed;
    }
    return value;
  }

  static deserialize(value: PropertiesOnly<Task>): Task {
    return Object.assign(new Task(), value);
  }
}
```

Documents written by a newer version of the code are refused instead of being
silently loaded into an older shape.

## Cache

Reads can go through a TTL/LRU cache. Writes are write-through and invalidate
prefix listings, so a process sees its own writes immediately.

```ts
const store = createFs('./data', {
  cache: { maxEntries: 5_000, ttlMs: 30_000, listTtlMs: 1_000 },
});
```

Or compose it explicitly when you want the cache stats:

```ts
import { cached, fsDriver } from 'https://deno.land/x/atoms/mod.ts';

const driver = cached(fsDriver, { ttlMs: 60_000 });
const store = createStore({ root: './data', driver });
console.log(driver.stats);
```

Other processes can still write behind the cache; `ttlMs` is the stale window.

## GC

`gc` is mark-and-sweep from root markers. It is a dry run by default:

```ts
const report = await store.gc(); // nothing deleted
const result = await store.gc({ dryRun: false });
```

An atom persisted directly is a root. An atom that is only reachable through a
parent is a child. If you remove a task from a board and persist the board, the
old task and its unreachable children become garbage on the next GC.

## Replication / RAID-like setups

`mirror` writes to every driver and reads from the first survivor. `mount`
prefixes keys, so two disks can hold the same logical store:

```ts
import {
  createStore,
  fsDriver,
  mirror,
  mount,
} from 'https://deno.land/x/atoms/mod.ts';

const driver = mirror([
  mount(fsDriver, '/mnt/disk-a'),
  mount(fsDriver, '/mnt/disk-b'),
]);

const store = createStore({ root: 'atoms', driver });
```

This is application-level mirroring, not a replacement for ZFS/RAID or S3
versioning. It is useful when you want a cheap second copy or a read fallback.

## S3 / S3FS

If the root is an S3FS mount, the filesystem driver already works:

```ts
const store = createFs('/mnt/bucket/atoms');
```

The path layout is prefix-friendly, so a native S3 driver can implement
`list(prefix)` with one paginated `ListObjectsV2` call.

## One atom = one service?

That is a good default. Treat an atom class as an aggregate, and a deployable
service as one atom plus its store, methods, and HTTP/MCP surface:

```text
tasks-service/          billing-service/
  data/task/...           data/invoice/...
  defineService(...)      defineService(...)
  Deno.serve(...)         Deno.serve(...)
```

The main atom (BFF / shell) composes services and owns the browser session. It
should not reach into their storage. Cross-service consistency is explicit:
outbox/saga and idempotency keys, not a distributed transaction.

## RPC and sessions

The `app/` entrypoint has a transport-neutral RPC dispatcher and an HMAC-signed
session token. HTTP, WebSocket, or MCP can all feed the same dispatcher.

```ts
import {
  createRpcRouter,
  defineService,
  signSession,
  verifySession,
} from 'https://deno.land/x/atoms/app/mod.ts';

const tasks = defineService({
  name: 'tasks',
  methods: {
    list: {
      scopes: ['tasks.read'],
      input: (value) => value as { completed?: boolean },
      handle: async (_context, input) =>
        store.collection(Task).list({
          where: (task) =>
            input.completed === undefined ||
            task.completed === input.completed,
        }),
    },
    create: {
      scopes: ['tasks.write'],
      handle: async (context, input: { title: string }) => {
        const task = Object.assign(new Task(), {
          title: input.title,
          creator: context.actor,
        });
        await store.persist(task);
        return task;
      },
    },
  },
});

const router = createRpcRouter([tasks]);

const token = await signSession({
  sub: 'user-1',
  scopes: ['tasks.read', 'tasks.write'],
  aud: 'tasks',
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 3600,
}, sessionSecret);

// Browser: HttpOnly cookie. Service-to-service: Authorization: Bearer.
const cookie = createSessionCookie(token, { maxAge: 3600 });

const session = await verifySession(token, sessionSecret, {
  audience: 'tasks',
});

if (session) {
  const response = await router(
    { service: 'tasks', method: 'list', args: {} },
    { actor: session.sub, scopes: session.scopes },
  );
}
```

Security notes:

- The session is signed, not encrypted. Put only ids and scopes in it.
- Browser cookie: `HttpOnly; Secure; SameSite=Lax`, short TTL, plus an
  `Origin`/CSRF check on state-changing RPC.
- Do not forward the browser cookie blindly between services. The BFF should
  exchange it for a short-lived token with `aud` and narrow scopes.
- Service-to-service: `Authorization: Bearer` with an asymmetric signature
  (Ed25519) or mTLS. A shared HMAC secret is fine for a single trusted process,
  but it does not scale to many services.
- RPC errors are mapped to stable codes; unexpected errors become `internal`
  and are not leaked to the client.

## HTTP and MCP

The same service definitions can be exposed as HTTP and MCP:

```ts
import {
  createHttpHandler,
  defineService,
} from 'https://deno.land/x/atoms/app/mod.ts';

const tasks = defineService({/* ... */});
const handler = createHttpHandler({
  services: [tasks],
  auth: {
    secret: sessionSecret,
    audience: 'tasks',
    allowOrigins: ['https://app.example'],
  },
});

Deno.serve(handler);
```

Routes:

```text
GET  /health
POST /rpc   { service, method, args }
POST /mcp   JSON-RPC: initialize, tools/list, tools/call, ping
GET  /      service/method discovery
```

Every RPC method automatically becomes an MCP tool named
`<service>_<method>`. `description` and `schema` on a method become the tool
description and `inputSchema`:

```ts
const tasks = defineService({
  name: 'tasks',
  methods: {
    list: {
      description: 'List tasks',
      schema: {
        type: 'object',
        properties: { completed: { type: 'boolean' } },
      },
      scopes: ['tasks.read'],
      handle: async (_ctx, input: { completed?: boolean }) => {
        return await store.collection(Task).list({
          where: (task) =>
            input.completed === undefined ||
            task.completed === input.completed,
        });
      },
    },
  },
});
```

The HTTP adapter resolves auth once per request, enforces `Origin` checks for
cookie-authenticated writes, and passes the resulting `RpcContext` to both RPC
and MCP. A standalone MCP handler is available as `createMcpHttpHandler`.

## Scheduler

Small apps often need a daily job without adding a queue or a cron daemon:

```ts
import { cron, dailyAt, every } from 'https://deno.land/x/atoms/mod.ts';

const daily = dailyAt(0, 5, async () => {
  await applyDailyInterest(store, 365);
});

const poll = every(30_000, async () => {
  await pollInbox(store);
}, { immediate: true });

const custom = cron('*/5 * * * *', async () => {
  await refreshCache();
});

daily.stop();
poll.stop();
custom.stop();
```

The scheduler is deliberately outside the atom. The atom stays pure; the
application decides whether the job runs in-process, in a worker, or on a
platform cron. Times are UTC. `runNow()` is available for tests and admin
actions.

## Streams: log, queue, pub/sub

The durable primitive is an **append-only event log**. Queue and pub/sub are
cursor/lease views over it, not separate storage systems:

```text
EventLog  ->  Queue (claim/lease/ack)
          ->  PubSub (subscription cursor)
          ->  Replica sync (cursor + snapshot)
```

```ts
import {
  EventLog,
  PubSub,
  Queue,
} from 'https://deno.land/x/atoms/stream/mod.ts';

const log = new EventLog(store);
await log.append('orders', 'created', { orderId: 'o-1' });

const events = await log.read('orders', { afterSeq: 0 });

const queue = new Queue(store, { leaseMs: 30_000, maxAttempts: 3 });
await queue.enqueue('emails', { to: 'a@example.com' });
const [job] = await queue.claim('emails', 'worker-1');
await queue.ack(job);

const bus = new PubSub(store);
await bus.publish('orders', 'created', { orderId: 'o-1' });
await bus.poll('orders', 'billing', async (event) => {
  // at-least-once; make the handler idempotent
});
```

Semantics:

- Event seq starts at 1; cursor `0` means "before the first event".
- Queue is at-least-once with leases, retries, a dead-letter-ish `failed`
  state, and idempotency keys.
- Pub/sub advances a subscription cursor only after the handler succeeds, so a
  crash redelivers the same event.
- Both use an in-process lock. For multiple processes, `claim`/`append` need a
  conditional write or a distributed lock; do not assume they are safe across
  machines yet.
- Events, jobs and subscriptions are atoms, so GC, backups and migrations work
  the same way.

### Master atom / replicas

A practical sync model is **single-writer + log**, not multi-master:

1. The master atom owns writes and appends events.
2. Each replica stores `{ source, topic, cursor }` and pulls events after its
   cursor.
3. A snapshot is a normal atom; a new replica starts from snapshot + cursor.
4. SSE/WebSocket is only a latency optimization for the same cursor.

That gives deterministic catch-up and replay. Multi-master/CRDT sync is a
different product decision; do not mix it in until the single-writer version is
boring and well tested.

## Examples

- `examples/bank` — accounts, deposit/credit, withdraw/debit, daily interest,
  scheduler wiring.
- `examples/blog` — drafts, publishing, tags, comments, HTTP/RPC integration.
- `examples/shop` — products, carts, checkout, stock validation, orders,
  payment/shipping state transitions.
- `examples/migrations` — four schema versions, three field renames, `$version`
  on disk, old formats without metadata.
- `examples/taskboard` — the original small board.
- `examples/wallet` — the original wallet.

Run them with the test suite:

```sh
deno task test
```

## Benchmarks

```sh
deno task bench
```

The current bench covers memory, disk, cache hits, and listing. On an M1 the
first numbers look like this:

```text
memory: persist one atom         ~4.5 µs
memory: restore one atom         ~11 µs
memory: list 101 atoms           ~1.1 ms
disk: persist one atom           ~11 ms     (fsync dominates)
disk: persist one atom (no fsync) ~0.6 ms
disk: restore one atom           ~49 µs
cache: restore one atom (hit)    ~11.5 µs
disk: list 101 atoms             ~5.2 ms
```

The disk write number is the main thing to optimize next: group commit or
`fsync: false` for caches/derived data, while keeping durable writes for roots.

```ts
const fast = createStore({
  root: './cache',
  driver: createFsDriver({ fsync: false }),
});
```

## Roadmap

- Field-based, serializable filters for HTTP/MCP (no client-supplied JS).
- CRUD resource helper generated from a collection + allowlisted fields.
- Native S3/R2 driver using the same `list(prefix)` contract.
- Optional group commit and per-type sharding for very large directories.
- Distributed locks / conditional writes for multi-process queue claims and
  checkout flows.
- Master/replica sync worker: cursor + snapshot + catch-up over the event log.
- Property-based tests for destruct/restore and migration chains.
- A small example UI on top of `/rpc` and `/mcp`.

## License

MIT
