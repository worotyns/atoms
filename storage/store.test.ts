import { assert, assertEquals, assertInstanceOf, assertRejects } from 'asserts';
import {
  Atom,
  AtomNotFoundError,
  createMemory,
  createMemoryDriver,
  createStore,
  mirror,
  mount,
  PropertiesOnly,
} from 'atoms';

class Comment extends Atom<Comment> {
  static readonly type = 'comment';

  public text = '';

  static deserialize(value: PropertiesOnly<Comment>): Comment {
    return Object.assign(new Comment(), Atom.parse(value));
  }
}

class Task extends Atom<Task> {
  static readonly type = 'task';

  public title = '';
  public completed = false;
  public createdAt: Date = new Date();
  public comments: Comment[] = [];

  static deserialize(value: PropertiesOnly<Task>): Task {
    return Object.assign(new Task(), value, {
      createdAt: new Date(value.createdAt),
      comments: value.comments.map((comment) => Comment.deserialize(comment)),
    });
  }
}

class Board extends Atom<Board> {
  static readonly type = 'board';

  public name = '';
  public tasks: Task[] = [];

  static deserialize(value: PropertiesOnly<Board>): Board {
    return Object.assign(new Board(), value, {
      tasks: value.tasks.map((task) => Task.deserialize(task)),
    });
  }
}

function boardFixture() {
  const first = Object.assign(new Task(), {
    title: 'first',
    createdAt: new Date('2024-01-01T00:00:00.000Z'),
  });
  first.comments.push(Object.assign(new Comment(), { text: 'hello' }));

  const second = Object.assign(new Task(), {
    title: 'second',
    completed: true,
    createdAt: new Date('2024-01-02T00:00:00.000Z'),
  });

  const board = Object.assign(new Board(), { name: 'demo' });
  board.tasks.push(first, second);

  return { board, first, second };
}

Deno.test('list restores a deep graph and filters/sorts/paginates', async () => {
  const store = createMemory('/tmp/atoms-list');
  const { board, first } = boardFixture();

  await store.persist(board);

  const tasks = await store.collection(Task).list({
    orderBy: (task) => task.createdAt,
    order: 'desc',
  });

  assertEquals(tasks.length, 2);
  assertEquals(tasks[0].title, 'second');
  assertEquals(tasks[1].title, 'first');
  assertInstanceOf(tasks[1].createdAt, Date);
  assertInstanceOf(tasks[1].comments[0], Comment);
  assertEquals(tasks[1].comments[0].text, 'hello');

  const open = await store.collection(Task).list({
    where: (task) => !task.completed,
  });
  assertEquals(open.map((task) => task.title), ['first']);

  const page = await store.collection(Task).list({ limit: 1, offset: 1 });
  assertEquals(page.length, 1);

  assertEquals(await store.collection(Task).count(), 2);
  assertEquals(
    await store.collection(Task).count({
      where: (task) => task.completed,
    }),
    1,
  );

  const ids = await store.collection(Task).ids();
  assertEquals(ids.length, 2);
  assert(ids.includes(first.identity));

  const found = await store.collection(Task).find({
    where: (task) => task.title === 'first',
  });
  assertEquals(found?.identity, first.identity);
});

Deno.test('get/update/remove and missing atoms', async () => {
  const store = createMemory('/tmp/atoms-crud');
  const { board, first } = boardFixture();

  await store.persist(board);

  const restored = await store.restore(board.identity, Board);
  assertEquals(restored.tasks.length, 2);

  assertEquals(await store.getOrNull('missing', Task), null);
  await assertRejects(
    () => store.restore('missing', Task),
    AtomNotFoundError,
  );

  await store.update(first.identity, Task, (task) => {
    task.completed = true;
    task.title = 'updated';
  });

  const updated = await store.restore(first.identity, Task);
  assertEquals(updated.title, 'updated');
  assertEquals(updated.completed, true);

  await store.remove(first.identity, Task);
  assertEquals(await store.has(first.identity, Task), false);
  assertEquals(await store.collection(Task).count(), 1);
});

Deno.test('shared children are persisted once', async () => {
  const store = createMemory('/tmp/atoms-shared');
  const shared = Object.assign(new Comment(), { text: 'shared' });

  const first = Object.assign(new Task(), { title: 'a', comments: [shared] });
  const second = Object.assign(new Task(), { title: 'b', comments: [shared] });
  const board = Object.assign(new Board(), { tasks: [first, second] });

  await store.persist(board);

  assertEquals(await store.collection(Comment).count(), 1);
});

Deno.test('migrates a document using static version/prev/migrate', async () => {
  class TaskV1 extends Atom<TaskV1> {
    static readonly type = 'task';
    static readonly version = 1;

    public title = '';
    public completed = false;

    static deserialize(value: PropertiesOnly<TaskV1>): TaskV1 {
      return Object.assign(new TaskV1(), value);
    }
  }

  class TaskV2 extends Atom<TaskV2> {
    static readonly type = 'task';
    static readonly version = 2;
    static readonly prev = TaskV1;

    public title = '';
    public done = false;

    static migrate(
      value: Record<string, unknown>,
      fromVersion: number,
    ): Record<string, unknown> {
      if (fromVersion < 2) {
        value.done = Boolean(value.completed);
        delete value.completed;
      }

      return value;
    }

    static deserialize(value: PropertiesOnly<TaskV2>): TaskV2 {
      return Object.assign(new TaskV2(), value);
    }
  }

  const store = createMemory('/tmp/atoms-migrate');
  store.register(TaskV2);

  const old = Object.assign(new TaskV1(), {
    title: 'old',
    completed: true,
  });

  await store.persist(old);

  const restored = await store.restore(old.identity, TaskV2);
  assertEquals(restored.title, 'old');
  assertEquals(restored.done, true);
});

Deno.test('reads legacy flat documents and removes both layouts', async () => {
  const store = createMemory('/tmp/atoms-legacy');
  const task = Object.assign(new Task(), { title: 'legacy' });

  store.data.set(
    '/tmp/atoms-legacy/' + task.identity,
    JSON.stringify({
      identity: task.identity,
      title: 'legacy',
      completed: false,
      createdAt: new Date().toISOString(),
      comments: [],
    }),
  );

  const restored = await store.restore(task.identity, Task);
  assertEquals(restored.title, 'legacy');
  assertEquals(await store.has(task.identity, Task), true);

  await store.remove(task.identity, Task);
  assertEquals(await store.has(task.identity, Task), false);
});

Deno.test('mirror writes to every replica and reads from a survivor', async () => {
  const a = createMemoryDriver();
  const b = createMemoryDriver();

  const store = createStore({
    root: 'data',
    driver: mirror([
      mount(a, '/disk-a'),
      mount(b, '/disk-b'),
    ]),
  });

  const task = Object.assign(new Task(), { title: 'replicated' });
  await store.persist(task);

  assert(a.data.has('/disk-a/data/task/' + task.identity + '.json'));
  assert(b.data.has('/disk-b/data/task/' + task.identity + '.json'));

  a.data.delete('/disk-a/data/task/' + task.identity + '.json');

  const restored = await store.restore(task.identity, Task);
  assertEquals(restored.title, 'replicated');
});

Deno.test('gc removes unreachable documents and keeps roots', async () => {
  const store = createMemory('/tmp/atoms-gc');

  const keep = Object.assign(new Task(), { title: 'keep' });
  const drop = Object.assign(new Task(), { title: 'drop' });
  const orphanComment = Object.assign(new Comment(), { text: 'orphan' });
  drop.comments.push(orphanComment);

  const board = Object.assign(new Board(), { tasks: [keep, drop] });
  await store.persist(board);

  board.tasks = [keep];
  await store.persist(board);

  const dryRun = await store.gc();
  assertEquals(dryRun.dryRun, true);
  assert(
    dryRun.deleted.includes('/tmp/atoms-gc/task/' + drop.identity + '.json'),
  );
  assert(
    dryRun.deleted.includes(
      '/tmp/atoms-gc/comment/' + orphanComment.identity + '.json',
    ),
  );
  // A dry run must not actually remove anything.
  assertEquals(await store.collection(Task).count(), 2);

  const result = await store.gc({ dryRun: false });
  assertEquals(result.deleted.length, dryRun.deleted.length);
  assertEquals(await store.collection(Task).count(), 1);
  assertEquals(await store.collection(Comment).count(), 0);

  const restored = await store.restore(board.identity, Board);
  assertEquals(restored.tasks.map((task) => task.title), ['keep']);

  // A directly persisted atom is a root, so GC keeps it.
  const independent = Object.assign(new Task(), { title: 'independent' });
  await store.persist(independent);
  const second = await store.gc({ dryRun: false });
  assert(
    !second.deleted.includes(
      '/tmp/atoms-gc/task/' + independent.identity + '.json',
    ),
  );
  assertEquals(await store.has(independent.identity, Task), true);
});

Deno.test('gc does nothing when there are no roots', async () => {
  const store = createMemory('/tmp/atoms-gc-empty');
  const result = await store.gc({ dryRun: false });

  assertEquals(result.roots, []);
  assertEquals(result.deleted, []);
});

Deno.test('rejects path traversal in identities', async () => {
  const store = createMemory('/tmp/atoms-safe');

  await assertRejects(
    () => store.restore('../etc/passwd', Task),
    Error,
    'Invalid atom identity',
  );
});
