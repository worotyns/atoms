import { assert, assertEquals } from 'asserts';
import {
  bearerToken,
  createSessionCookie,
  parseCookie,
  signSession,
  verifySession,
} from 'atoms/app';

const secret = 'a-very-long-test-secret';
const now = 1_700_000_000;
const payload = {
  sub: 'user-1',
  scopes: ['tasks.read', 'tasks.write'],
  aud: 'tasks',
  iat: now,
  exp: now + 60,
};

Deno.test('session token round-trips and rejects tampering', async () => {
  const token = await signSession(payload, secret);

  assertEquals(await verifySession(token, secret, { now }), payload);
  assertEquals(
    await verifySession(token, secret, { now, audience: 'tasks' }),
    payload,
  );

  assertEquals(
    await verifySession(token, secret, { now, audience: 'billing' }),
    null,
  );
  assertEquals(await verifySession(token, 'wrong-secret', { now }), null);
  assertEquals(await verifySession(token + 'x', secret, { now }), null);
  assertEquals(
    await verifySession(token, secret, { now: now + 61 }),
    null,
  );
});

Deno.test('session cookie and bearer helpers', async () => {
  const token = await signSession(payload, secret);
  const cookie = createSessionCookie(token, { maxAge: 60 });

  assert(cookie.includes('HttpOnly'));
  assert(cookie.includes('Secure'));
  assert(cookie.includes('SameSite=Lax'));
  assert(cookie.includes('Max-Age=60'));
  assertEquals(parseCookie(cookie), token);
  assertEquals(parseCookie(cookie, 'other'), undefined);
  assertEquals(bearerToken('Bearer ' + token), token);
  assertEquals(bearerToken('Basic x'), undefined);
});
