export interface SessionPayload {
  /** Actor id: user, service, or agent. */
  sub: string;
  scopes: string[];
  /** Intended audience, usually the service name. */
  aud?: string;
  /** Issued at, seconds since epoch. */
  iat: number;
  /** Expires at, seconds since epoch. */
  exp: number;
}

export interface VerifySessionOptions {
  audience?: string;
  /** For tests. Defaults to `Math.floor(Date.now() / 1000)`. */
  now?: number;
}

export interface CookieOptions {
  name?: string;
  maxAge?: number;
  path?: string;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

/**
 * Compact HMAC-signed session token:
 *
 *   base64url(JSON payload) + "." + base64url(HMAC-SHA256)
 *
 * It is intentionally not encrypted. Put only ids/scopes in it, never secrets.
 */
export async function signSession(
  payload: SessionPayload,
  secret: string,
): Promise<string> {
  const body = bytesToBase64Url(
    encoder.encode(JSON.stringify(payload)),
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    await hmacKey(secret),
    encoder.encode(body),
  );

  return `${body}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export async function verifySession(
  token: string,
  secret: string,
  options: VerifySessionOptions = {},
): Promise<SessionPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [body, signature] = parts;
  if (!body || !signature) return null;

  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      'HMAC',
      await hmacKey(secret),
      base64UrlToBytes(signature),
      encoder.encode(body),
    );
  } catch {
    return null;
  }

  if (!valid) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(decoder.decode(base64UrlToBytes(body)));
  } catch {
    return null;
  }

  if (
    typeof payload !== 'object' || payload === null ||
    typeof (payload as SessionPayload).sub !== 'string' ||
    !Array.isArray((payload as SessionPayload).scopes) ||
    typeof (payload as SessionPayload).iat !== 'number' ||
    typeof (payload as SessionPayload).exp !== 'number'
  ) {
    return null;
  }

  const session = payload as SessionPayload;
  const now = options.now ?? Math.floor(Date.now() / 1000);

  if (session.exp <= now) return null;
  if (options.audience && session.aud !== options.audience) return null;

  return session;
}

export function createSessionCookie(
  token: string,
  options: CookieOptions = {},
): string {
  const name = options.name ?? 'atoms_session';
  const parts = [
    `${name}=${encodeURIComponent(token)}`,
    `Path=${options.path ?? '/'}`,
    'HttpOnly',
    `SameSite=${options.sameSite ?? 'Lax'}`,
  ];

  if (options.secure !== false) parts.push('Secure');
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  }

  return parts.join('; ');
}

export function parseCookie(
  cookieHeader: string | null | undefined,
  name = 'atoms_session',
): string | undefined {
  if (!cookieHeader) return undefined;

  for (const part of cookieHeader.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }

  return undefined;
}

export function bearerToken(
  authorizationHeader: string | null | undefined,
): string | undefined {
  if (!authorizationHeader) return undefined;

  const [scheme, token] = authorizationHeader.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return undefined;

  return token;
}
