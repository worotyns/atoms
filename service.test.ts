import { assertEquals, assertRejects } from 'asserts';
import { callService, ServiceCallError } from './service.ts';

Deno.test('callService invokes another app through the runtime', async () => {
  let captured: { url: string; body: unknown } | undefined;

  const result = await callService('users', 'verifyCredentials', {
    username: 'mati',
    password: 'secret',
  }, {
    runtimeUrl: 'http://runtime.test',
    token: 'service-token',
    fetch: (input, init) => {
      captured = {
        url: String(input),
        body: JSON.parse(String(init?.body)),
      };

      return Promise.resolve(Response.json({
        ok: true,
        result: { id: 'u1', roles: ['admin'] },
      }));
    },
  });

  assertEquals(result, { id: 'u1', roles: ['admin'] });
  assertEquals(captured?.url, 'http://runtime.test/rpc');
  assertEquals(captured?.body, {
    service: 'runtime',
    method: 'invoke',
    args: {
      app: 'users',
      method: 'verifyCredentials',
      args: { username: 'mati', password: 'secret' },
    },
  });
});

Deno.test('callService maps runtime errors', async () => {
  await assertRejects(
    () =>
      callService('users', 'get', {}, {
        runtimeUrl: 'http://runtime.test',
        token: 'service-token',
        fetch: () =>
          Promise.resolve(Response.json({
            ok: false,
            error: { code: 'not_found', message: 'missing' },
          })),
      }),
    ServiceCallError,
    'missing',
  );
});
