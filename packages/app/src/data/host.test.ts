import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { onAccessInvalidated, scheduleInsight } = vi.hoisted(() => ({
  onAccessInvalidated: vi.fn(),
  scheduleInsight: vi.fn(<T>(run: () => Promise<T>) => run()),
}));

vi.mock("./runtime", () => ({
  getRuntimeConfig: () => ({
    url: "http://127.0.0.1:4000",
    token: "host-token",
    scheduleInsight,
    onAccessInvalidated,
  }),
  hostHeaders: () => ({ Authorization: "Bearer host-token" }),
}));
import { requestHost, HostOperationError } from "./host";

describe("host resource transport", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    onAccessInvalidated.mockClear();
    scheduleInsight.mockClear();
  });

  it("sends host credentials and connector arguments without wrapping the response", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({ sessionId: "setup-1", state: "connected" }),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(
      requestHost("getConnectorSetupSession", { sessionId: "setup-1" }),
    ).resolves.toMatchObject({ sessionId: "setup-1" });
    expect(fetch).toHaveBeenCalledWith(
      new URL("http://127.0.0.1:4000/api/host/getConnectorSetupSession"),
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer host-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ sessionId: "setup-1" }),
      }),
    );
  });

  it("sends imported bytes unencoded beside the JSON arguments", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ dataFrameId: "frame-1" }),
    );
    vi.stubGlobal("fetch", fetch);
    const arrow = new Uint8Array([0, 200, 255]);
    await requestHost("ingestLocalDataFrame", {
      dataTableId: "table-1",
      arrow,
    });
    const init = fetch.mock.calls[0]![1]!;
    // An explicit content type would lack the multipart boundary.
    expect(init.headers).toEqual({ Authorization: "Bearer host-token" });
    const form = init.body as FormData;
    expect(JSON.parse(String(form.get("input")))).toEqual({
      dataTableId: "table-1",
    });
    const reader = new FileReader();
    reader.readAsArrayBuffer(form.get("arrow") as Blob);
    await vi.waitFor(() => expect(reader.readyState).toBe(FileReader.DONE));
    expect(new Uint8Array(reader.result as ArrayBuffer)).toEqual(arrow);
  });

  it("interrupts a scheduled Insight even if only the response body stalls", async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(
        async (_url, init) =>
          new Response(
            new ReadableStream({
              start(controller) {
                init?.signal?.addEventListener("abort", () =>
                  controller.error(new Error("deadline")),
                );
              },
            }),
          ),
      )
      .mockResolvedValueOnce(Response.json({ status: "ready" }));
    vi.stubGlobal("fetch", fetch);
    const first = requestHost("runInsight", { insightId: "one" });
    await Promise.resolve();
    deadline.abort();
    await expect(first).rejects.toMatchObject({ code: "HOST_UNREACHABLE" });
    await expect(
      requestHost("runInsight", {
        insightId: "two",
        presentation: { dimensions: [] },
      }),
    ).resolves.toMatchObject({ status: "ready" });
    // A chart presentation overtakes waiting canonical calls.
    expect(scheduleInsight.mock.calls.map((call) => call[1])).toEqual([
      "normal",
      "high",
    ]);
  });

  it("asks for one unsaved result at a time, skips unwanted ones, and goes on after a failure", async () => {
    const answers: Array<(response: Response) => void> = [];
    const fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answers.push(resolve);
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const first = requestHost("fetchData", { insight: 1 });
    let wanted = true;
    const left = requestHost("fetchData", { insight: 3 }, () => wanted);
    const second = requestHost("fetchData", { insight: 2 });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledTimes(1);

    wanted = false;
    answers[0]!(Response.json({}, { status: 500 }));
    await expect(first).rejects.toThrow();
    await expect(left).rejects.toThrow("no longer needed");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    answers[1]!(Response.json({ status: "ready" }));
    await expect(second).resolves.toMatchObject({ status: "ready" });
  });

  it("surfaces authorization failures instead of treating error payloads as data", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(
            { error: "Access credential revoked" },
            { status: 401 },
          ),
        ),
    );
    await expect(requestHost("getAccessCapabilities", {})).rejects.toThrow(
      "Access credential revoked",
    );
    expect(onAccessInvalidated).toHaveBeenCalledWith("denied");
  });
  it.each([
    ["network", () => Promise.reject(new TypeError("Failed to fetch"))],
    [
      "cut-off",
      () => Promise.resolve(new Response('{"dataFr', { status: 200 })),
    ],
    ["proxy error", () => Promise.resolve(new Response("", { status: 502 }))],
  ])(
    "reports a %s response as an interrupted connection, not a parse error",
    async (_, respond) => {
      vi.stubGlobal("fetch", vi.fn().mockImplementation(respond));
      await expect(
        requestHost("getConnectorSetupSession", { sessionId: "setup-1" }),
      ).rejects.toMatchObject({
        code: "HOST_UNREACHABLE",
        message: expect.stringContaining("Check that DashFrame is running"),
      });
    },
  );
  it.each(["network", "unconfirmed", "malformed"])(
    "preserves the batch retry identity after a %s response",
    async (failure) => {
      const fetch = vi.fn();
      if (failure === "network") fetch.mockRejectedValue(new Error("offline"));
      else if (failure === "malformed")
        fetch.mockResolvedValue(new Response("invalid json"));
      else
        fetch.mockResolvedValue(
          Response.json(
            { error: "Unknown outcome", code: "HOST_BATCH_OUTCOME_UNKNOWN" },
            { status: 503 },
          ),
        );
      vi.stubGlobal("fetch", fetch);
      const result = await requestHost("commitBatch", { commands: [] }).catch(
        (error: unknown) => error,
      );
      expect(result).toBeInstanceOf(HostOperationError);
      const sent = JSON.parse(fetch.mock.calls[0]![1].body) as {
        operationId: string;
      };
      expect(result).toMatchObject({
        operationId: sent.operationId,
        code: "HOST_BATCH_OUTCOME_UNKNOWN",
      });
      fetch.mockResolvedValue(
        Response.json({
          mode: "commit",
          commands: [],
          results: [],
          tablesWritten: [],
        }),
      );
      await requestHost("commitBatch", {
        commands: [],
        operationId: sent.operationId,
      });
      expect(JSON.parse(fetch.mock.calls[1]![1].body)).toMatchObject(sent);
    },
  );
});
