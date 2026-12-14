/**
 * An exclusive-only stand-in for the Web Locks API, which jsdom lacks. Every
 * page of a browser shares one lock manager; `release` is the page holding a
 * lock closing, and `releaseAll` every page closing at once.
 */
export function installFakeLocks() {
  /** Each held lock's release, which settles its `request`. */
  const held = new Map<string, () => void>();
  const queues = new Map<string, Promise<unknown>>();

  async function hold(name: string, callback: () => unknown) {
    let release = () => {};
    const released = new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    });
    held.set(name, () => {
      held.delete(name);
      release();
    });
    try {
      return await Promise.race([Promise.resolve().then(callback), released]);
    } finally {
      held.delete(name);
    }
  }

  const locks = {
    request(name: string, callback: () => unknown) {
      const previous = queues.get(name) ?? Promise.resolve();
      const run = previous.then(() => hold(name, callback));
      queues.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
    query: async () => ({
      held: Array.from(held.keys(), (name) => ({ name, mode: "exclusive" })),
      pending: [],
    }),
  };

  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: locks,
  });

  return {
    /** The page that held `name` closes. */
    release: (name: string) => held.get(name)?.(),
    releaseAll: () => {
      for (const release of Array.from(held.values())) release();
      queues.clear();
    },
    uninstall: () => {
      Reflect.deleteProperty(navigator, "locks");
    },
  };
}
