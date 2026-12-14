import type WebSocket from "ws";

export const maxBytes = 16 * 1024 * 1024;
const limits = { bytes: maxBytes, parts: 256, milliseconds: 15000 };

// Keep chunks outside the SDK. It only receives complete, bounded transitions.
export function transitionReader(fail: () => void, cap = limits) {
  let assembly:
    | {
        id: string;
        total: number;
        chunks: string[];
        bytes: number;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  function clear() {
    if (assembly) clearTimeout(assembly.timer);
    assembly = undefined;
  }
  function read(data: unknown) {
    if (typeof data !== "string" || Buffer.byteLength(data) > cap.bytes)
      throw new Error("Invalid Convex message");
    const message = JSON.parse(data);
    if (message.type === "Ping") return data;
    if (message.type !== "TransitionChunk") {
      if (assembly || message.type !== "Transition")
        throw new Error("Unexpected Convex message");
      return data;
    }
    const { transitionId, partNumber, totalParts, chunk } = message;
    if (
      typeof transitionId !== "string" ||
      typeof chunk !== "string" ||
      !Number.isSafeInteger(totalParts) ||
      totalParts < 1 ||
      totalParts > cap.parts
    )
      throw new Error("Invalid Convex chunk");
    assembly ??= {
      id: transitionId,
      total: totalParts,
      bytes: 0,
      chunks: [],
      timer: setTimeout(() => {
        clear();
        fail();
      }, cap.milliseconds),
    };
    assembly.bytes += Buffer.byteLength(chunk);
    if (
      assembly.bytes > cap.bytes ||
      assembly.id !== transitionId ||
      assembly.total !== totalParts ||
      partNumber !== assembly.chunks.length
    )
      throw new Error("Invalid Convex transition");
    assembly.chunks.push(chunk);
    if (assembly.chunks.length !== totalParts) return;
    const full = assembly.chunks.join("");
    clear();
    if (JSON.parse(full).type !== "Transition")
      throw new Error("Expected Convex transition");
    return full;
  }
  return { read, clear };
}

// Convex 1.37 assigns onmessage and parses synchronously. Include SDK dispatch
// in the boundary so an invalid transition cannot escape the socket callback.
export function guardMessages(socket: WebSocket, failed: () => void) {
  let handler: WebSocket["onmessage"] = null;
  let stopped = false;
  const reader = transitionReader(fail);
  function fail() {
    if (stopped) return;
    stopped = true;
    reader.clear();
    socket.terminate();
    failed();
  }
  Object.defineProperty(socket, "onmessage", {
    get: () => handler,
    set: (value: WebSocket["onmessage"]) => {
      handler = value;
    },
  });
  socket.addEventListener("close", () => {
    stopped = true;
    reader.clear();
  });
  socket.addEventListener("message", (event) => {
    if (stopped || !handler) return;
    try {
      const data = reader.read(event.data);
      if (data !== undefined) handler.call(socket, { ...event, data });
    } catch {
      fail();
    }
  });
}
