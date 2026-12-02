import { assert, assertEquals } from 'asserts';
import {
  createHttpHandler,
  createSessionCookie,
  defineService,
  signSession,
} from 'atoms/app';

const secret = 'http-test-secret';
const service = defineService({
  name: 'tasks',
  description: 'Task service',
  methods: {
    echo: {
      description: 'Echo a value',
      schema: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value'],
      },
      scopes: ['tasks.read'],
      input: (value) => value as { value: string },
      handle: (context, input) => ({
        actor: context.actor,
        value: input.value,
      }),
    },
  },
});

async function token(scopes: string[] = ['tasks.read']): Promise<string> {
  return await signSession({
    sub: 'user-1',
    scopes,
    aud: 'tasks',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60,
  }, secret);
}

function handler() {
  return createHttpHandler({
    services: [service],
    auth: {
      secret,
      audience: 'tasks',
      allowOrigins: ['https://app.test'],
    },
  });
}

function request(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request(`http://atoms.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

Deno.test('http serves health and rpc with bearer auth', async () => {
  const http = handler();

  const health = await http(new Request('http://atoms.test/health'));
  assertEquals(health.status, 200);
  assertEquals(await health.json(), { ok: true });

  const response = await http(request('/rpc', {
    service: 'tasks',
    method: 'echo',
    args: { value: 'hello' },
  }, { authorization: `Bearer ${await token()}` }));

  assertEquals(response.status, 200);
  assertEquals(await response.json(), {
    ok: true,
    result: { actor: 'user-1', value: 'hello' },
  });
});

Deno.test('http enforces cookie auth and origin checks', async () => {
  const http = handler();
  const cookie = createSessionCookie(await token());

  const withoutAuth = await http(request('/rpc', {
    service: 'tasks',
    method: 'echo',
    args: { value: 'x' },
  }));
  assertEquals(withoutAuth.status, 401);

  const withoutOrigin = await http(request('/rpc', {
    service: 'tasks',
    method: 'echo',
    args: { value: 'x' },
  }, { cookie }));
  assertEquals(withoutOrigin.status, 403);

  const wrongOrigin = await http(request('/rpc', {
    service: 'tasks',
    method: 'echo',
    args: { value: 'x' },
  }, { cookie, origin: 'https://evil.test' }));
  assertEquals(wrongOrigin.status, 403);

  const allowed = await http(request('/rpc', {
    service: 'tasks',
    method: 'echo',
    args: { value: 'x' },
  }, { cookie, origin: 'https://app.test' }));
  assertEquals(allowed.status, 200);

  const preflight = await http(
    new Request('http://atoms.test/rpc', {
      method: 'OPTIONS',
      headers: { origin: 'https://app.test' },
    }),
  );
  assertEquals(preflight.status, 204);
  assertEquals(
    preflight.headers.get('access-control-allow-origin'),
    'https://app.test',
  );
});

Deno.test('http exposes MCP tools over JSON-RPC', async () => {
  const http = handler();
  const authorization = `Bearer ${await token()}`;

  const initialize = await http(request('/mcp', {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    },
  }, { authorization }));

  assertEquals(initialize.status, 200);
  const initBody = await initialize.json();
  assertEquals(initBody.result.serverInfo.name, 'atoms');
  assert(initBody.result.capabilities.tools);

  const list = await http(request('/mcp', {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  }, { authorization }));

  const listBody = await list.json();
  assertEquals(listBody.result.tools[0].name, 'tasks_echo');
  assertEquals(listBody.result.tools[0].inputSchema.type, 'object');

  const call = await http(request('/mcp', {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'tasks_echo',
      arguments: { value: 'from mcp' },
    },
  }, { authorization }));

  const callBody = await call.json();
  assertEquals(callBody.result.isError, undefined);
  assertEquals(callBody.result.content[0].type, 'text');
  assert(callBody.result.content[0].text.includes('from mcp'));

  const missing = await http(request('/mcp', {
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'nope', arguments: {} },
  }, { authorization }));

  const missingBody = await missing.json();
  assertEquals(missingBody.error.code, -32602);
});
