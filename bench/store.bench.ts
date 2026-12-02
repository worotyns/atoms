import {
  Atom,
  cached,
  createFs,
  createFsDriver,
  createMemory,
  createMemoryDriver,
  createStore,
  PropertiesOnly,
} from '../mod.ts';

class BenchTask extends Atom<BenchTask> {
  static readonly type = 'task';

  public title = 'benchmark';
  public payload: number[] = Array.from({ length: 32 }, (_, index) => index);

  static deserialize(value: PropertiesOnly<BenchTask>): BenchTask {
    return Object.assign(new BenchTask(), value);
  }
}

const task = new BenchTask();
const memory = createMemory('/tmp/atoms-bench-memory');
await memory.persist(task);

const directory = Deno.makeTempDirSync({ prefix: 'atoms-bench-' });
const disk = createFs(directory);
await disk.persist(task);

const fastDisk = createStore({
  root: directory,
  driver: createFsDriver({ fsync: false }),
});
await fastDisk.persist(task);

const cachedDriver = cached(createMemoryDriver());
const cachedStore = createStore({
  root: '/tmp/atoms-bench-cache',
  driver: cachedDriver,
});
await cachedStore.persist(task);

const many = Array.from({ length: 100 }, () => new BenchTask());
for (const item of many) {
  await memory.collection(BenchTask).save(item);
  await disk.collection(BenchTask).save(item);
}

Deno.bench('memory: persist one atom', async () => {
  await memory.persist(task);
});

Deno.bench('memory: restore one atom', async () => {
  await memory.restore(task.identity, BenchTask);
});

Deno.bench('memory: list 101 atoms', async () => {
  await memory.collection(BenchTask).list();
});

Deno.bench('disk: persist one atom', async () => {
  await disk.persist(task);
});

Deno.bench('disk: persist one atom (no fsync)', async () => {
  await fastDisk.persist(task);
});

Deno.bench('disk: restore one atom', async () => {
  await disk.restore(task.identity, BenchTask);
});

Deno.bench('cache: restore one atom (hit)', async () => {
  await cachedStore.restore(task.identity, BenchTask);
});

Deno.bench('disk: list 101 atoms', async () => {
  await disk.collection(BenchTask).list();
});
