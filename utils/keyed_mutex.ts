const tails = new Map<string, Promise<void>>();

/**
 * Serializes async work that shares a key inside one process. It is not a
 * distributed lock; for multi-process writes to the same directory use
 * `useLockFile` (or a lock service in front of S3).
 */
export function withKeyLock<T>(
  key: string,
  callback: () => Promise<T>,
): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve();
  const run = previous.then(callback, callback);
  const tail = run.then(() => undefined, () => undefined);

  tails.set(key, tail);
  tail.finally(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });

  return run;
}
