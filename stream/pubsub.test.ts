import { assertEquals, assertRejects } from 'asserts';
import { createMemory } from 'atoms';
import { PubSub } from 'atoms/stream';

Deno.test('pubsub delivers events from a durable cursor', async () => {
  const store = createMemory('/tmp/atoms-pubsub');
  const bus = new PubSub(store);
  const seen: number[] = [];

  await bus.publish('orders', 'created', { id: 1 });
  await bus.publish('orders', 'paid', { id: 1 });
  await bus.publish('orders', 'shipped', { id: 1 });

  const handler = (event: { seq: number }) => {
    seen.push(event.seq);
  };

  assertEquals(await bus.poll('orders', 'billing', handler), 3);
  assertEquals(seen, [1, 2, 3]);
  assertEquals(await bus.poll('orders', 'billing', handler), 0);

  await bus.publish('orders', 'refunded', { id: 1 });
  assertEquals(await bus.poll('orders', 'billing', handler), 1);
  assertEquals(seen, [1, 2, 3, 4]);
});

Deno.test('pubsub does not advance the cursor when a handler fails', async () => {
  const store = createMemory('/tmp/atoms-pubsub-retry');
  const bus = new PubSub(store);

  await bus.publish('orders', 'created', { id: 1 });
  await bus.publish('orders', 'paid', { id: 1 });

  await assertRejects(
    () =>
      bus.poll('orders', 'billing', () => {
        throw new Error('temporary failure');
      }),
    Error,
    'temporary failure',
  );

  const seen: number[] = [];
  assertEquals(
    await bus.poll('orders', 'billing', (event) => {
      seen.push(event.seq);
    }),
    2,
  );
  assertEquals(seen, [1, 2]);
});

Deno.test('pubsub seek replays from a chosen cursor', async () => {
  const store = createMemory('/tmp/atoms-pubsub-seek');
  const bus = new PubSub(store);

  await bus.publish('orders', 'one', null);
  await bus.publish('orders', 'two', null);

  const seen: number[] = [];
  await bus.poll('orders', 'audit', (event) => {
    seen.push(event.seq);
  });

  await bus.seek('orders', 'audit', 0);
  await bus.poll('orders', 'audit', (event) => {
    seen.push(event.seq);
  });

  assertEquals(seen, [1, 2, 1, 2]);
});
