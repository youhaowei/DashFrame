import { render } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  useWebMCPTools,
  type WebMCPToolDefinition,
  type WebMCPToolManagerTool,
} from "./webmcp";

const execute = async () => ({});
const TOOLS: WebMCPToolDefinition[] = [
  {
    name: "read",
    title: "Read",
    description: "Reads.",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute,
  },
  {
    name: "propose",
    description: "Proposes.",
    inputSchema: { type: "object" },
    outputSchema: { type: "object", required: ["draftId"] },
    annotations: { readOnlyHint: false, untrustedContentHint: false },
    execute,
  },
];

type EntryPoint = "toolManager" | "document" | "navigator";

function install(entry: EntryPoint, value: object) {
  const [target, key] = {
    toolManager: [window, "toolManager"] as const,
    document: [document, "modelContext"] as const,
    navigator: [navigator, "modelContext"] as const,
  }[entry];
  Object.defineProperty(target, key, { value, configurable: true });
}

function recorder() {
  const registered: { tool: { name: string }; signal?: AbortSignal }[] = [];
  return {
    registered,
    names: () => registered.map(({ tool }) => tool.name),
    registerTool: async (
      tool: { name: string },
      options?: { signal?: AbortSignal },
    ) => {
      registered.push({ tool, signal: options?.signal });
    },
  };
}

function Probe({
  tools = TOOLS,
  ready,
}: {
  tools?: WebMCPToolDefinition[];
  ready?: boolean;
}) {
  useWebMCPTools(tools, ready);
  return null;
}

afterEach(() => {
  delete window.toolManager;
  delete document.modelContext;
  delete navigator.modelContext;
});

describe("useWebMCPTools", () => {
  it.each<{ present: EntryPoint[]; used: EntryPoint }>([
    { present: ["navigator"], used: "navigator" },
    { present: ["navigator", "document"], used: "document" },
    { present: ["navigator", "document", "toolManager"], used: "toolManager" },
  ])(
    "registers only through $used when $present exist",
    ({ present, used }) => {
      const entries = new Map(present.map((entry) => [entry, recorder()]));
      for (const [entry, value] of entries) install(entry, value);
      render(<Probe />);
      for (const [entry, value] of entries)
        expect(value.names()).toEqual(
          entry === used ? ["read", "propose"] : [],
        );
    },
  );

  it("gives toolManager its own tool shape", () => {
    const manager = recorder();
    install("toolManager", manager);
    render(<Probe />);
    const tools = manager.registered.map(
      ({ tool }) => tool as WebMCPToolManagerTool,
    );
    expect(tools).toMatchObject([
      {
        name: "read",
        naturalLanguageProperties: {
          title: "Read",
          description: "Reads.",
          outputSchema: { type: "object" },
          annotations: { effectHint: "none", outputTrustHint: "untrusted" },
        },
      },
      {
        name: "propose",
        naturalLanguageProperties: {
          outputSchema: { type: "object", required: ["draftId"] },
          annotations: { effectHint: "modifies", outputTrustHint: "trusted" },
        },
      },
    ]);
    // The old flat members would be ignored, leaving the tool undescribed.
    expect(tools[0]).not.toHaveProperty("description");
  });

  it("tells the agent why a tool refused, through either entry point", async () => {
    const refusing: WebMCPToolDefinition = {
      ...TOOLS[1]!,
      execute: async () => {
        throw new ConvexError("Draft changed since it was read");
      },
    };
    const context = recorder();
    install("document", context);
    const view = render(<Probe tools={[refusing]} />);
    const viaContext = context.registered[0]!.tool as WebMCPToolDefinition;
    // Chrome would replace a thrown message with "Tool execution failed".
    await expect(viaContext.execute({})).resolves.toEqual({
      error: "Draft changed since it was read",
    });
    expect(viaContext).not.toHaveProperty("outputSchema");
    view.unmount();

    const manager = recorder();
    install("toolManager", manager);
    render(<Probe tools={[refusing]} />);
    const viaManager = manager.registered[0]!.tool as WebMCPToolManagerTool;
    await expect(viaManager.execute({})).rejects.toThrow(
      /^Draft changed since it was read$/,
    );
  });

  it("keeps registering after one tool is refused, and unregisters all on unmount", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const context = recorder();
    install("document", {
      registerTool: (
        tool: { name: string },
        options?: { signal?: AbortSignal },
      ) => {
        if (tool.name === "read") throw new Error("descriptor rejected");
        return context.registerTool(tool, options);
      },
    });
    const view = render(<Probe />);
    expect(context.names()).toEqual(["propose"]);
    expect(warning).toHaveBeenCalledWith(
      "[dashframe] Could not register read",
      expect.any(Error),
    );
    expect(context.registered[0]?.signal?.aborted).toBe(false);
    view.unmount();
    expect(context.registered[0]?.signal?.aborted).toBe(true);
    warning.mockRestore();
  });

  it("holds agents until the lists have loaded", async () => {
    const waits: Promise<unknown>[] = [];
    install("document", {
      ...recorder(),
      waitForToolsUntil: (promise: Promise<unknown>) => waits.push(promise),
    });
    const view = render(<Probe ready={false} />);
    expect(waits).toHaveLength(1);
    const released = vi.fn();
    const settled = waits[0]!.then(released);
    await Promise.resolve();
    expect(released).not.toHaveBeenCalled();
    view.rerender(<Probe ready />);
    await settled;
    expect(released).toHaveBeenCalledOnce();
    expect(waits).toHaveLength(1);
  });
});
