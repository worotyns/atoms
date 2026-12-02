export function relative(...path: string[]) {
  const last = path.pop();
  return last?.startsWith('.')
    ? [...path].join('/') + last
    : [...path, last].join('/');
}

/**
 * Join storage keys with `/`. Works for POSIX paths and S3-style keys.
 * A leading slash on the first segment is preserved.
 */
export function joinPath(...parts: string[]): string {
  const leading = parts.length > 0 && parts[0].startsWith('/');
  const joined = parts
    .map((part) => part.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');

  return leading ? `/${joined}` : joined;
}

export function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  if (index === -1) return '.';
  if (index === 0) return '/';
  return path.slice(0, index);
}

export function isArray(item: unknown): boolean {
  return Array.isArray(item);
}

export function isObject(item: unknown): boolean {
  return item !== null && typeof item === 'object';
}

export function isPlainObject(
  item: unknown,
): item is Record<string, unknown> {
  if (!isObject(item)) return false;
  const prototype = Object.getPrototypeOf(item);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Time-sortable, URL/path-safe identity. The first 9 base36 characters are
 * milliseconds since epoch, so a sorted directory listing is roughly
 * chronological. The rest is cryptographic randomness.
 */
export function identity(): string {
  const time = Date.now().toString(36).padStart(9, '0');
  const random = Array.from(
    crypto.getRandomValues(new Uint8Array(8)),
    (byte) => (byte % 36).toString(36),
  ).join('');

  return `${time}${random}`;
}

export function sanitizeType(type: string): string {
  const sanitized = type
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return sanitized || 'object';
}

export function typeName(value: unknown): string {
  const constructor = (value as {
    constructor?: { type?: unknown; name?: unknown };
  })?.constructor;

  const raw = typeof constructor?.type === 'string'
    ? constructor.type
    : typeof constructor?.name === 'string'
    ? constructor.name
    : 'object';

  return sanitizeType(raw);
}

export function className(
  Class: { type?: string; name?: string },
): string {
  return sanitizeType(Class.type ?? Class.name ?? 'object');
}

/**
 * Identities end up in file paths, so they must not be able to escape the
 * store root (`../`, absolute paths, etc.).
 */
export function safeIdentity(identity: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(identity)) {
    throw new Error(
      `Invalid atom identity "${identity}". Use only letters, numbers, "-" and "_".`,
    );
  }

  return identity;
}

export function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return 1;
  if (b === undefined || b === null) return -1;

  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }

  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }

  if (typeof a === 'bigint' && typeof b === 'bigint') {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    const length = Math.min(a.length, b.length);
    for (let index = 0; index < length; index++) {
      const result = compareValues(a[index], b[index]);
      if (result !== 0) return result;
    }
    return a.length - b.length;
  }

  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}
