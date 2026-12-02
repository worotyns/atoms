import { assert, assertEquals, assertRejects } from 'asserts';
import {
  contextFromSession,
  createRpcClient,
  createRpcRouter,
  defineService,
  RpcError,
  signSession,
} from 'atoms/app';

const service = defineService({
  name: 'tasks',
  methods: {
    echo: {
      scopes: ['tasks.read'],
      input: (value) => {
        if (typeof value !== 'string') {
          throw new Error('expected a string');
        }
        return value;
      },
      handle: (context, value) => ({
        actor: context.actor,
        text: value,
      }),
    },
    fail: {
      handle: () => {
        throw new Error('do not leak this');
      },
    },
    conflict: {
      handle: () => {
        throw new RpcError('conflict', 'already exists', { id: 1 });
      },
    },
    adminOnly: {
      authorize: (context) => {
        if (context.actor !== 'admin') {
          throw new RpcError('forbidden', 'admin only');
        }
      },
      handle: () => true,
    },
  },
});

Deno.test('rpc router dispatches, validates and maps errors', async () => {
  const unexpected: unknown[] = [];
  const router = createRpcRouter([service], {
    onError: (error) => unexpected.push(error),
  });

  const ok = await router(
    { id: '1', service: 'tasks', method: 'echo', args: 'hello' },
    { actor: 'user', scopes: ['tasks.read'] },
  );
  assertEquals(ok, {
    id: '1',
    ok: true,
    result: { actor: 'user', text: 'hello' },
  });

  const forbidden = await router(
    { service: 'tasks', method: 'echo', args: 'hello' },
    { scopes: [] },
  );
  assertEquals(forbidden.ok, false);
  if (!forbidden.ok) assertEquals(forbidden.error.code, 'forbidden');

  const unknown = await router(
    { service: 'tasks', method: 'missing' },
    { scopes: ['tasks.read'] },
  );
  assertEquals(unknown.ok, false);
  if (!unknown.ok) assertEquals(unknown.error.code, 'not_found');

  const invalid = await router(
    { service: 'tasks', method: 'echo', args: 42 },
    { scopes: ['tasks.read'] },
  );
  assertEquals(invalid.ok, false);
  if (!invalid.ok) {
    assertEquals(invalid.error.code, 'validation');
    assertEquals(invalid.error.message, 'expected a string');
  }

  const internal = await router(
    { service: 'tasks', method: 'fail' },
    { scopes: [] },
  );
  assertEquals(internal.ok, false);
  if (!internal.ok) {
    assertEquals(internal.error.code, 'internal');
    assertEquals(internal.error.message, 'Internal error');
  }
  assertEquals(unexpected.length, 1);

  const conflict = await router(
    { service: 'tasks', method: 'conflict' },
    { scopes: [] },
  );
  assertEquals(conflict.ok, false);
  if (!conflict.ok) {
    assertEquals(conflict.error.code, 'conflict');
    assertEquals(conflict.error.details, { id: 1 });
  }

  const denied = await router(
    { service: 'tasks', method: 'adminOnly' },
    { actor: 'user', scopes: [] },
  );
  assertEquals(denied.ok, false);
  if (!denied.ok) assertEquals(denied.error.code, 'forbidden');

  const allowed = await router(
    { service: 'tasks', method: 'adminOnly' },
    { actor: 'admin', scopes: [] },
  );
  assertEquals(allowed.ok, true);
});

Deno.test('rpc client speaks the same envelope over HTTP', async () => {
  const router = createRpcRouter([service]);

  const client = createRpcClient({
    url: 'http://atoms.test/rpc',
    token: 'service-token',
    fetch: async (_input, init) => {
      const request = JSON.parse(init?.body as string);
      const response = await router(request, {
        actor: 'user',
        scopes: ['tasks.read'],
      });

      return new Response(JSON.stringify(response), {
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  assertEquals(await client.call('tasks', 'echo', 'hi'), {
    actor: 'user',
    text: 'hi',
  });

  await assertRejects(
    () => client.call('tasks', 'echo', 42),
    RpcError,
    'expected a string',
  );
});

Deno.test('session becomes an rpc context', async () => {
  const now = 1_700_000_000;
  const token = await signSession({
    sub: 'user-1',
    scopes: ['tasks.read'],
    aud: 'tasks',
    iat: now,
    exp: now + 60,
  }, 'secret');

  assertEquals(
    await contextFromSession(token, 'secret', {
      now,
      audience: 'tasks',
    }),
    { actor: 'user-1', scopes: ['tasks.read'] },
  );

  assertEquals(
    await contextFromSession(token, 'secret', {
      now,
      audience: 'billing',
    }),
    null,
  );

  assert(
    (await contextFromSession(token + 'x', 'secret', { now })) === null,
  );
});
