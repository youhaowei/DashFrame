import { createServer } from "node:net";
import { once } from "node:events";
import WebSocket, { WebSocketServer } from "ws";
import { it, expect, vi } from "vite-plus/test";
import { runQuery, firstResult } from "./index";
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
  const update = vi.fn();
  const controller = new AbortController();
  const attempt = runQuery(
    {
      url: `http://127.0.0.1:${address.port}`,
      path: "datasets:rows",
      args: {},
    },
    new Set([host]),
    controller.signal,
    update,
  );
  try {
    const [socket] = await connection;
    const closed = once(socket, "close");
    socket.send(data);
    await expect(attempt).rejects.toThrow();
    await closed;
    expect(update).not.toHaveBeenCalled();
  } finally {
    controller.abort();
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

it.each(["cancel", "timeout"])(
  "ends a stalled handshake without waiting for the peer on %s",
  async (reason) => {
    const peer = createServer({ allowHalfOpen: true });
    peer.listen(0, "127.0.0.1");
    await once(peer, "listening");
    const address = peer.address();
    if (!address || typeof address !== "object")
      throw new Error("Missing address");
    const host = "127.0.0.1:" + address.port;
    const controller = new AbortController();
    const accepted = once(peer, "connection");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const preview = firstResult(
      {
        url: `http://127.0.0.1:${address.port}`,
        path: "datasets:rows",
        args: {},
      },
      new Set([host]),
      controller.signal,
    );
    const [socket] = await accepted;
    try {
      const ended = once(socket, "end");
      socket.resume();
      if (reason === "cancel") controller.abort();
      else vi.advanceTimersByTime(10000);
      await expect(preview).rejects.toThrow();
      await ended;
      expect(socket.writable).toBe(true);
    } finally {
      vi.useRealTimers();
      socket.destroy();
      peer.close();
    }
  },
);

it("ends the attempt on SDK inactivity before a late peer close can race a reconnect", async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object")
    throw new Error("Missing address");
  const host = "127.0.0.1:" + address.port;
  const controller = new AbortController();
  const accepted = once(server, "connection");
  const connections = vi.fn();
  server.on("connection", connections);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const close = vi
    .spyOn(WebSocket.prototype, "close")
    .mockImplementation(() => {});
  const terminate = vi
    .spyOn(WebSocket.prototype, "terminate")
    .mockImplementation(() => {});
  try {
    let ready!: () => void;
    const received = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const ended = vi.fn();
    const result = runQuery(
      {
        url: `http://127.0.0.1:${address.port}`,
        path: "datasets:rows",
        args: {},
      },
      new Set([host]),
      controller.signal,
      ready,
    ).catch(ended);
    const [peer] = await accepted;
    peer.send(
      JSON.stringify({
        type: "Transition",
        startVersion: { querySet: 0, ts: "AAAAAAAAAAA=", identity: 0 },
        endVersion: { querySet: 1, ts: "AQAAAAAAAAA=", identity: 0 },
        modifications: [
          {
            type: "QueryUpdated",
            queryId: 0,
            value: [],
            logLines: [],
            journal: null,
          },
        ],
      }),
    );
    await received;
    await vi.advanceTimersByTimeAsync(60000);
    expect(ended).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60000);
    expect(connections).toHaveBeenCalledOnce();
    terminate.mockRestore();
    close.mockRestore();
    const closed = once(peer, "close");
    peer.terminate();
    await closed;
    await result;
  } finally {
    controller.abort();
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const peer of server.clients) peer.terminate();
    server.close();
  }
});
