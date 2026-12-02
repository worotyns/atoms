import { assertEquals } from 'asserts';
import { createMemory } from 'atoms';
import { Queue } from 'atoms/stream';
import { delay } from '../utils/delay.ts';

Deno.test('queue claims, acks and reports stats', async () => {
  const store = createMemory('/tmp/atoms-queue');
  const queue = new Queue(store, { leaseMs: 50 });

  await queue.enqueue('emails', { to: 'a@example.com' });
  await queue.enqueue('emails', { to: 'b@example.com' });

  const [first] = await queue.claim('emails', 'worker-1');
  assertEquals(first.status, 'leased');
  assertEquals(first.attempts, 1);
  assertEquals(first.workerId, 'worker-1');

  await queue.ack(first);

  const [second] = await queue.claim('emails', 'worker-1');
  await queue.ack(second);

  assertEquals(await queue.stats('emails'), {
    pending: 0,
    leased: 0,
    done: 2,
    failed: 0,
    total: 2,
  });
});

Deno.test('queue retries with delay and then fails', async () => {
  const store = createMemory('/tmp/atoms-queue-retry');
  const queue = new Queue(store, {
    leaseMs: 50,
    maxAttempts: 2,
    retryDelayMs: 5,
  });

  await queue.enqueue('emails', { to: 'a@example.com' });

  const [first] = await queue.claim('emails', 'worker-1');
  const retried = await queue.nack(first, new Error('smtp down'));

  assertEquals(retried.status, 'pending');
  assertEquals(retried.attempts, 1);
  assertEquals(retried.lastError, 'smtp down');

  await delay(8);

  const [second] = await queue.claim('emails', 'worker-1');
  assertEquals(second.attempts, 2);

  const failed = await queue.nack(second, new Error('still down'));
  assertEquals(failed.status, 'failed');

  assertEquals((await queue.stats('emails')).failed, 1);
});

Deno.test('queue reclaims expired leases', async () => {
  const store = createMemory('/tmp/atoms-queue-lease');
  const queue = new Queue(store, { leaseMs: 10 });

  await queue.enqueue('jobs', {});
  const [first] = await queue.claim('jobs', 'worker-1');

  await delay(15);

  const [second] = await queue.claim('jobs', 'worker-2');
  assertEquals(second.identity, first.identity);
  assertEquals(second.attempts, 2);
  assertEquals(second.workerId, 'worker-2');
});

Deno.test('queue enqueue supports idempotency keys', async () => {
  const store = createMemory('/tmp/atoms-queue-idempotent');
  const queue = new Queue(store);

  const first = await queue.enqueue('jobs', { id: 1 }, {
    idempotencyKey: 'job-1',
  });
  const duplicate = await queue.enqueue('jobs', { id: 1 }, {
    idempotencyKey: 'job-1',
  });

  assertEquals(duplicate.identity, first.identity);
  assertEquals((await queue.stats('jobs')).total, 1);
});

Deno.test('queue processOne handles success and failure', async () => {
  const store = createMemory('/tmp/atoms-queue-process');
  const queue = new Queue(store, { maxAttempts: 1 });
  const seen: unknown[] = [];

  await queue.enqueue('jobs', { value: 1 });
  assertEquals(
    await queue.processOne('jobs', 'worker-1', (job) => {
      seen.push(job.payload);
    }),
    true,
  );
  assertEquals(seen, [{ value: 1 }]);
  assertEquals((await queue.stats('jobs')).done, 1);

  await queue.enqueue('jobs', { value: 2 });
  await queue.processOne('jobs', 'worker-1', () => {
    throw new Error('nope');
  });
  assertEquals((await queue.stats('jobs')).failed, 1);
});
