import { assert, assertEquals, assertThrows } from 'asserts';
import { delay } from './delay.ts';
import { every, matchesCron, nextCronDate, parseCron } from './scheduler.ts';

Deno.test('cron parser matches fields in UTC', () => {
  const fields = parseCron('*/5 9-17 * * 1-5');

  // Monday, 2024-01-01, 09:05 UTC.
  assert(matchesCron(fields, new Date('2024-01-01T09:05:00.000Z')));
  assert(!matchesCron(fields, new Date('2024-01-01T09:06:00.000Z')));
  assert(!matchesCron(fields, new Date('2024-01-01T08:05:00.000Z')));
  // Sunday.
  assert(!matchesCron(fields, new Date('2024-01-07T09:05:00.000Z')));

  assertThrows(() => parseCron('* * * *'), Error, 'Expected 5 cron fields');
  assertThrows(() => parseCron('60 * * * *'), Error, 'Invalid cron range');
});

Deno.test('nextCronDate finds the next matching minute', () => {
  const fields = parseCron('*/5 * * * *');
  const next = nextCronDate(
    fields,
    new Date('2024-01-01T00:02:00.000Z'),
  );

  assertEquals(next.toISOString(), '2024-01-01T00:05:00.000Z');
});

Deno.test('every runs in the background and stops cleanly', async () => {
  let calls = 0;
  const job = every(5, () => {
    calls++;
  });

  await delay(18);
  job.stop();
  const stoppedAt = calls;

  assert(stoppedAt >= 1);
  await delay(12);
  assertEquals(calls, stoppedAt);
});
