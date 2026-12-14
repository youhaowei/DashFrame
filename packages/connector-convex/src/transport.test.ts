import { once } from "node:events";
import { WebSocketServer } from "ws";
import { it, expect, vi } from "vite-plus/test";
import { subscribe } from "./index";
import { transitionReader } from "./transport";

it.each([
  "garbage",
  JSON.stringify({ type: "Transition" }),
  JSON.stringify({
    type: "TransitionChunk",
    transitionId: "id",
    totalParts: 257,
    partNumber: 0,
    chunk: "x",
  }),
])("closes a bad socket and survives invalid frames: %s", async (data) => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || !address)
    throw new Error("Missing address");
  const host = "127.0.0.1:" + address.port;
  const connection = once(server, "connection");
  const failed = vi.fn(),
    update = vi.fn();
  const close = await subscribe(
    {
      url: `http://127.0.0.1:${address.port}`,
      path: "datasets:rows",
      args: {},
    },
    new Set([host]),
    update,
    failed,
  );
  try {
    const [socket] = await connection;
    const closed = once(socket, "close");
    socket.send(data);
    await closed;
    expect(failed).toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  } finally {
    await close();
    server.close();
  }
});

it("bounds aggregate UTF-8 bytes, part count and the entire assembly deadline", () => {
  vi.useFakeTimers();
  try {
    const fail = vi.fn();
    const make = () =>
      transitionReader(fail, { bytes: 256, parts: 3, milliseconds: 100 });
    const chunk = (partNumber: number, chunk: string, totalParts = 2) =>
      JSON.stringify({
        type: "TransitionChunk",
        transitionId: "x",
        partNumber,
        totalParts,
        chunk,
      });
    const reader = make();
    expect(reader.read(chunk(0, '{"type":'))).toBeUndefined();
    expect(reader.read(chunk(1, '"Transition"}'))).toBe(
      '{"type":"Transition"}',
    );
    expect(() => reader.read(chunk(0, "x", 4))).toThrow();
    const piece = "é".repeat(65);
    expect(reader.read(chunk(0, piece))).toBeUndefined();
    expect(() => reader.read(chunk(1, piece))).toThrow();
    reader.clear();
    reader.read(chunk(0, "x", 3));
    vi.advanceTimersByTime(75);
    reader.read(chunk(1, "y", 3));
    vi.advanceTimersByTime(25);
    expect(fail).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
