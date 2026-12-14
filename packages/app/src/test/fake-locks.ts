/**
 * An exclusive-only stand-in for the Web Locks API, which jsdom lacks. Every
 * page of a browser shares one lock manager: `holdElsewhere` is another page
 * of this browser taking a lock, and calling what it returns is that page
 * closing. Requests queue in order and honour `signal`.
 */
export function installFakeLocks() {
  type Waiter = { grant: () => void };
  const holders = new Set<string>();
  const queues = new Map<string, Waiter[]>();

  function next(name: string) {
    holders.delete(name);
    queues.get(name)?.shift()?.grant();
  }

  function run(name: string, callback: () => unknown) {
    holders.add(name);
    return Promise.resolve()
      .then(callback)
      .finally(() => next(name));
  }

  function dequeue(name: string, waiter: Waiter) {
    const queue = queues.get(name) ?? [];
    queue.splice(queue.indexOf(waiter), 1);
  }

  const locks = {
    request(
      name: string,
      optionsOrCallback: { signal?: AbortSignal } | (() => unknown),
      maybeCallback?: () => unknown,
    ) {
      const options =
        typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
      const callback =
        typeof optionsOrCallback === "function"
          ? optionsOrCallback
          : maybeCallback!;
      const { signal } = options;
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        const waiter: Waiter = {
          grant: () => {
            signal?.removeEventListener("abort", onAbort);
            run(name, callback).then(resolve, reject);
          },
        };
        const onAbort = () => {
          dequeue(name, waiter);
          reject(new DOMException("Aborted", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort);
        if (holders.has(name))
          queues.set(name, [...(queues.get(name) ?? []), waiter]);
        else waiter.grant();
      });
    },
  };

  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: locks,
  });

  return {
    /** Another page takes `name`; the returned function closes that page. */
    holdElsewhere(name: string): () => void {
      let close = () => {};
      const page = new Promise<void>((resolve) => {
        close = resolve;
      });
      locks.request(name, () => page).catch(() => {});
      return () => close();
    },
    uninstall: () => {
      Reflect.deleteProperty(navigator, "locks");
    },
  };
}
