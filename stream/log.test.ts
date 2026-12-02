import { assertEquals } from 'asserts';
import { createMemory } from 'atoms';
import { EventLog } from 'atoms/stream';

Deno.test('event log appends ordered events and reads by cursor', async () => {
  const store = createMemory('/tmp/atoms-log');
  const log = new EventLog(store);

  const first = await log.append('orders', 'created', { id: 1 });
  const second = await log.append('orders', 'paid', { id: 1 });
  const third = await log.append('invoices', 'created', { id: 2 });

  assertEquals(first.seq, 1);
  assertEquals(second.seq, 2);
  assertEquals(third.seq, 1);
  assertEquals(await log.latestSeq('orders'), 2);

  assertEquals(
    (await log.read('orders')).map((event) => event.kind),
    ['created', 'paid'],
  );
  assertEquals(
    (await log.read('orders', { afterSeq: 1 })).map((event) => event.seq),
    [2],
  );
  assertEquals(
    await log.read('orders', { afterSeq: 2 }),
    [],
  );
});

Deno.test('event log is idempotent and supports retention', async () => {
  const store = createMemory('/tmp/atoms-log-idempotent');
  const log = new EventLog(store);

  const first = await log.append('orders', 'created', { id: 1 }, {
    idempotencyKey: 'order-1',
  });
  const duplicate = await log.append('orders', 'created', { id: 1 }, {
    idempotencyKey: 'order-1',
  });

  assertEquals(duplicate.identity, first.identity);
  assertEquals(await log.latestSeq('orders'), 1);

  await log.append('orders', 'paid', { id: 1 });
  await log.append('orders', 'shipped', { id: 1 });

  assertEquals(await log.prune('orders', 3), 2);
  assertEquals(
    (await log.read('orders')).map((event) => event.seq),
    [3],
  );
});
