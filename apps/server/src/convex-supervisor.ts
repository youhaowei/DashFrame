import {
  inspectRows,
  type Column,
  type QueryConfig,
} from "@dashframe/connector-convex";

export type Binding = {
  query: QueryConfig;
  tableId: string;
  columns: Column[];
  signature: string;
  known?: string[];
};
export type Snapshot = ReturnType<typeof inspectRows>;
type Phase =
  | "idle"
  | "connecting"
  | "live"
  | "backoff"
  | "stopping"
  | "stopped";
type Status = "connecting" | "live" | "review" | "error";
type Ports = {
  // Only a confirmed deletion returns null. Read failures reject.
  read: () => Promise<Binding | null>;
  stream: (
    query: QueryConfig,
    signal: AbortSignal,
    receive: (value: unknown) => void,
  ) => Promise<void>;
  publish: (
    binding: Binding,
    snapshot: Snapshot,
    signal: AbortSignal,
    previous?: Binding,
  ) => Promise<void>;
  status: (state: Status) => Promise<void>;
  removed: () => void;
};

// Missing and all-null columns give no evidence of a type change.
export function dateChanges(binding: Binding, snapshot: Snapshot) {
  const selected = new Map(binding.columns.map((c) => [c.name, c.type]));
  const changes = new Map<string, "date" | "string">();
  for (const { name, type, sample } of snapshot.columns) {
    const previous = selected.get(name);
    if (
      sample !== null &&
      ((previous === "string" && type === "date") ||
        (previous === "date" && type === "string"))
    )
      changes.set(name, type);
  }
  return changes;
}

const stopDeadline = 2000;
async function boundedDrain(work: Promise<unknown>[]) {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(work),
      new Promise<void>((resolve) => {
        deadline = setTimeout(resolve, stopDeadline);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}

// One serialized writer per source. Socket cancellation and project shutdown
// bypass the writer so neither can be queued behind a stalled publication.
export function supervise(initial: Binding, ports: Ports) {
  let phase: Phase = "idle";
  let binding = initial;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let attempt: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  let latest: Snapshot | undefined;
  let dirty = false;
  let scheduled = false;
  let checking = false;
  let tail = Promise.resolve();
  let statusWrites = Promise.resolve();
  let reported: Status | undefined;
  let stopping: Promise<void> | undefined;

  function serialize<T>(command: () => Promise<T>) {
    const result = tail.then(() => {
      signal.throwIfAborted();
      return command();
    });
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  function report(status: Status) {
    if (signal.aborted || reported === status) return;
    reported = status;
    statusWrites = statusWrites
      .then(async () => {
        if (!signal.aborted && reported === status) await ports.status(status);
      })
      .catch(() => {
        if (reported !== status || signal.aborted) return;
        reported = undefined;
        if (!retry) backoff();
      });
  }
  function backoff() {
    if (signal.aborted) return;
    phase = "backoff";
    if (!retry) {
      retry = setTimeout(() => {
        retry = undefined;
        serialize(recover).catch(backoff);
      }, delay);
      delay = Math.min(60000, delay * 2);
    }
    report("error");
  }
  function stop() {
    if (stopping) return stopping;
    phase = "stopping";
    clearTimeout(retry);
    lifetime.abort();
    attempt?.abort();
    latest = undefined;
    stopping = boundedDrain([tail, statusWrites]).then(() => {
      phase = "stopped";
      ports.removed();
    });
    return stopping;
  }
  function connect() {
    if (signal.aborted || attempt || phase === "backoff") return;
    phase = "connecting";
    report("connecting");
    const current = new AbortController();
    attempt = current;
    function disconnected() {
      if (attempt !== current || signal.aborted) return;
      attempt = undefined;
      current.abort();
      latest = undefined;
      dirty = false;
      backoff();
    }
    ports
      .stream(binding.query, current.signal, (value) => {
        if (signal.aborted || current !== attempt) return;
        try {
          latest = inspectRows(value);
          dirty = true;
          schedule();
        } catch {
          disconnected();
        }
      })
      .then(disconnected, disconnected);
  }
  function live(snapshot: Snapshot) {
    if (signal.aborted || !attempt || phase === "backoff") return;
    phase = "live";
    delay = 1000;
    report(
      snapshot.rows.length &&
        (snapshot.signature !== binding.signature ||
          dateChanges(binding, snapshot).size > 0)
        ? "review"
        : "live",
    );
  }
  function schedule() {
    if (scheduled || phase === "backoff" || signal.aborted) return;
    scheduled = true;
    serialize(async () => {
      scheduled = false;
      if (!dirty || !latest || phase === "backoff") return;
      const snapshot = latest;
      dirty = false;
      try {
        // A date column can no longer encode this snapshot. Keep the last
        // frame readable and expose the new values to review, not backoff.
        if (
          !Array.from(dateChanges(binding, snapshot).values()).includes(
            "string",
          )
        )
          await ports.publish(binding, snapshot, signal);
      } catch (error) {
        dirty = true;
        throw error;
      }
      live(snapshot);
    }).catch(backoff);
  }
  async function reload() {
    if (signal.aborted) return false;
    const saved = await ports.read();
    if (signal.aborted) return false;
    if (!saved) {
      stop();
      return false;
    }
    if (JSON.stringify(saved.query) !== JSON.stringify(binding.query)) {
      const old = attempt;
      attempt = undefined;
      old?.abort();
      latest = undefined;
      dirty = false;
    } else if (JSON.stringify(saved) !== JSON.stringify(binding)) dirty = true;
    binding = saved;
    return true;
  }
  async function recover() {
    if (!(await reload()) || retry) return;
    phase = "connecting";
    if (!attempt) {
      connect();
      return;
    }
    if (dirty) schedule();
    else if (latest) live(latest);
    else report("connecting");
  }
  function reconcile() {
    if (signal.aborted || phase === "backoff" || checking) return;
    checking = true;
    serialize(async () => {
      checking = false;
      if (phase === "backoff" || !(await reload())) return;
      if (!attempt) connect();
      else if (dirty) schedule();
    }).catch(backoff);
  }
  function current() {
    if (phase !== "live" || !latest || signal.aborted)
      throw new Error("Waiting for a live result");
    return { binding, snapshot: latest };
  }
  return {
    start(snapshot?: Snapshot) {
      return serialize(async () => {
        if (phase !== "idle") return;
        phase = "connecting";
        report("connecting");
        try {
          if (snapshot) await ports.publish(binding, snapshot, signal);
          if (await reload()) connect();
        } catch {
          backoff();
        }
      });
    },
    reconcile,
    current,
    apply(select: (previous: Binding, snapshot: Snapshot) => Binding) {
      return serialize(async () => {
        const { binding: previous, snapshot } = current();
        const next = select(previous, snapshot);
        try {
          await ports.publish(next, snapshot, signal, previous);
          // The atomic commit is authoritative. No read or reconnect is required to
          // keep processing the next update with the newly approved projection.
          binding = next;
          live(snapshot);
        } catch (error) {
          dirty = true;
          backoff();
          throw error;
        }
      });
    },
    stop,
  };
}
