import "server-only";

/**
 * State that must exist once per process.
 *
 * Next.js bundles instrumentation.ts (the timers) separately from the route
 * handlers, so a plain module-level variable can exist twice: a lock taken by
 * the tracker would not be seen by an API call. Hanging it off globalThis makes
 * it one object for everybody.
 */
export function shared<T>(name: string, init: () => T): T {
  const store = globalThis as unknown as Record<symbol, T | undefined>;
  const key = Symbol.for(`ferry.${name}`);
  return (store[key] ??= init());
}

/** A queue that runs one function at a time, for read-modify-write of a file. */
export function serializer(name: string): <T>(fn: () => Promise<T>) => Promise<T> {
  const lock = shared<{ tail: Promise<unknown> }>(`queue.${name}`, () => ({ tail: Promise.resolve() }));
  return (fn) => {
    const run = lock.tail.then(fn, fn);
    lock.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
