import { assert, assertEquals } from 'asserts';
import { cached, createMemoryDriver } from 'atoms';
import { delay } from '../utils/delay.ts';

Deno.test('cached driver serves documents from memory and expires them', async () => {
  const driver = createMemoryDriver();
  const cache = cached(driver, { ttlMs: 10, listTtlMs: 10 });

  await driver.set('/data/task/a.json', '{"title":"a"}');

  assertEquals(await cache.get('/data/task/a.json'), '{"title":"a"}');
  assertEquals(cache.stats.misses, 1);
  assertEquals(cache.stats.hits, 0);

  assertEquals(await cache.get('/data/task/a.json'), '{"title":"a"}');
  assertEquals(cache.stats.hits, 1);

  await delay(12);
  assertEquals(await cache.get('/data/task/a.json'), '{"title":"a"}');
  assertEquals(cache.stats.misses, 2);
});

Deno.test('cached driver caches prefix listings and invalidates on write', async () => {
  const driver = createMemoryDriver();
  const cache = cached(driver, { listTtlMs: 10_000 });

  await driver.set('/data/task/a.json', '{}');
  assertEquals(await cache.list('/data/task'), ['/data/task/a.json']);
  assertEquals(await cache.list('/data/task'), ['/data/task/a.json']);
  assertEquals(cache.stats.listHits, 1);

  await cache.set('/data/task/b.json', '{}');

  assertEquals(await cache.list('/data/task'), [
    '/data/task/a.json',
    '/data/task/b.json',
  ]);
  assert(cache.stats.listMisses >= 2);
});

Deno.test('cached driver sees its own delete', async () => {
  const driver = createMemoryDriver();
  const cache = cached(driver);

  await cache.set('/data/task/a.json', '{}');
  assertEquals(await cache.has('/data/task/a.json'), true);

  await cache.delete('/data/task/a.json');

  assertEquals(await cache.has('/data/task/a.json'), false);
  assertEquals(await cache.get('/data/task/a.json'), undefined);
});
