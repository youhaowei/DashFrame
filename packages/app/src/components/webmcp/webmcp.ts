import { ConvexError } from "convex/values";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

export interface WebMCPToolExecutionOptions {
  signal: AbortSignal;
}

export interface WebMCPToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    untrustedContentHint?: boolean;
  };
  execute: (
    input: Record<string, unknown>,
    options?: WebMCPToolExecutionOptions,
  ) => unknown | Promise<unknown>;
}

interface RegisterOptions {
  signal?: AbortSignal;
}

interface ToolReadiness {
  /** Chrome 160+. Agents wait for the promise before they read the tools. */
  waitForToolsUntil?(promise: Promise<unknown>): void;
}

/** `document.modelContext`, and `navigator.modelContext` before Chrome 152. */
export interface WebMCPModelContext extends ToolReadiness {
  registerTool(
    tool: WebMCPToolDefinition,
    options?: RegisterOptions,
  ): void | Promise<void>;
}

/** The tool shape `window.toolManager` takes; agents see only the nested part. */
export interface WebMCPToolManagerTool {
  name: string;
  execute: WebMCPToolDefinition["execute"];
  naturalLanguageProperties: {
    title?: string;
    description: string;
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    annotations: {
      effectHint: "unknown" | "none" | "modifies" | "consequential";
      outputTrustHint: "unknown" | "trusted" | "untrusted";
      audienceHint: "unknown" | "user" | "developer";
    };
  };
}

export interface WebMCPToolManager extends ToolReadiness {
  registerTool(
    tool: WebMCPToolManagerTool,
    options?: RegisterOptions,
  ): Promise<void>;
}

declare global {
  interface Window {
    toolManager?: WebMCPToolManager;
  }
  interface Document {
    modelContext?: WebMCPModelContext;
  }
  interface Navigator {
    modelContext?: WebMCPModelContext;
  }
}

/** Every tool returns a plain object; `toolManager` requires a schema for it. */
const ANY_OBJECT = { type: "object" } as const;

function toToolManagerTool({
  name,
  title,
  description,
  inputSchema,
  outputSchema,
  annotations,
  execute,
}: WebMCPToolDefinition): WebMCPToolManagerTool {
  let outputTrustHint: "unknown" | "trusted" | "untrusted" = "unknown";
  if (annotations?.untrustedContentHint !== undefined)
    outputTrustHint = annotations.untrustedContentHint
      ? "untrusted"
      : "trusted";
  return {
    name,
    execute,
    naturalLanguageProperties: {
      ...(title ? { title } : {}),
      description,
      inputSchema,
      outputSchema: outputSchema ?? ANY_OBJECT,
      annotations: {
        // Every tool that is not a read stages a draft or moves the view, and
        // both are undone in a click. None is "consequential".
        effectHint: annotations?.readOnlyHint ? "none" : "modifies",
        outputTrustHint,
        audienceHint: "user",
      },
    },
  };
}

/**
 * Why a tool refused, in words an agent can act on. Over the network a
 * deliberate backend refusal carries its text in `data`; `message` is only a
 * generic server error.
 */
function refusal(error: unknown): string {
  if (error instanceof ConvexError && typeof error.data === "string")
    return error.data;
  return error instanceof Error ? error.message : String(error);
}

/** `toolManager` hands a thrown message to the agent, so throw a clear one. */
function throwingRefusals(tool: WebMCPToolDefinition): WebMCPToolDefinition {
  return {
    ...tool,
    execute: async (input, options) => {
      try {
        return await tool.execute(input, options);
      } catch (error) {
        throw new Error(refusal(error), { cause: error });
      }
    },
  };
}

/**
 * `modelContext` replaces any thrown error with "Tool execution failed", so
 * the agent cannot tell a typo from a page that is still loading. Return the
 * reason instead, and leave out the output schema that a refusal would break.
 */
function returningRefusals({
  outputSchema: _outputSchema,
  ...tool
}: WebMCPToolDefinition): WebMCPToolDefinition {
  return {
    ...tool,
    execute: async (input, options) => {
      try {
        return await tool.execute(input, options);
      } catch (error) {
        if (options?.signal?.aborted) throw error;
        return { error: refusal(error) };
      }
    },
  };
}

interface WebMCPRegistry {
  register(tool: WebMCPToolDefinition, signal: AbortSignal): unknown;
  waitForToolsUntil(promise: Promise<unknown>): void;
}

/**
 * Three entry points are live, so we cannot pick one.
 *
 * The December 2026 draft registers tools on `window.toolManager`, with a new
 * tool shape. Chrome 161 ships it beside `document.modelContext`, which goes
 * once its use drops. Chrome 149 to 151 origin-trial visitors may have only
 * `navigator.modelContext`. Missing one fails silently: the page looks fine
 * and simply has no tools. Take the newest, and only one, since a second
 * registration of the same name is refused.
 */
function resolveRegistry(): WebMCPRegistry | undefined {
  if (typeof window === "undefined") return undefined;
  const manager = window.toolManager;
  if (typeof manager?.registerTool === "function")
    return {
      register: (tool, signal) =>
        manager.registerTool(toToolManagerTool(throwingRefusals(tool)), {
          signal,
        }),
      waitForToolsUntil: (promise) => manager.waitForToolsUntil?.(promise),
    };
  const context = [document.modelContext, navigator.modelContext].find(
    (candidate) => typeof candidate?.registerTool === "function",
  );
  if (!context) return undefined;
  return {
    register: (tool, signal) =>
      context.registerTool(returningRefusals(tool), { signal }),
    waitForToolsUntil: (promise) => context.waitForToolsUntil?.(promise),
  };
}

function descriptorKey(tools: readonly WebMCPToolDefinition[]): string {
  return JSON.stringify(
    tools.map(({ execute: _execute, ...descriptor }) => descriptor),
  );
}

function executeCurrentTool(
  toolsRef: { current: readonly WebMCPToolDefinition[] },
  name: string,
  input: Record<string, unknown>,
  options?: WebMCPToolExecutionOptions,
) {
  const current = toolsRef.current.find((candidate) => candidate.name === name);
  if (!current) throw new Error(`WebMCP tool ${name} is unavailable.`);
  return current.execute(input, options);
}

/**
 * Register one stable tool set for a React mount and abort it on unmount.
 * While `ready` is false, agents are asked to wait: the tools exist, but the
 * lists they read are still loading.
 */
export function useWebMCPTools(
  tools: readonly WebMCPToolDefinition[],
  ready = true,
): void {
  useEffect(() => {
    if (ready) return;
    let release: (() => void) | undefined;
    resolveRegistry()?.waitForToolsUntil(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return () => release?.();
  }, [ready]);

  const toolsRef = useRef(tools);
  useLayoutEffect(() => {
    toolsRef.current = tools;
  }, [tools]);

  const key = descriptorKey(tools);
  const registeredTools = useMemo(
    () =>
      tools.map(({ execute: _execute, ...descriptor }) => ({
        ...descriptor,
        execute: (
          input: Record<string, unknown>,
          options?: WebMCPToolExecutionOptions,
        ) => executeCurrentTool(toolsRef, descriptor.name, input, options),
      })),
    // oxlint-disable-next-line react-hooks-js/exhaustive-deps -- executors stay live through toolsRef; only descriptor changes register
    [key],
  );

  useEffect(() => {
    const registry = resolveRegistry();
    if (!registry) return;

    const controller = new AbortController();
    for (const tool of registeredTools) {
      try {
        Promise.resolve(registry.register(tool, controller.signal)).catch(
          (error: unknown) => {
            if (!controller.signal.aborted)
              console.warn(
                `[dashframe] Could not register ${tool.name}`,
                error,
              );
          },
        );
      } catch (error) {
        if (!controller.signal.aborted)
          console.warn(`[dashframe] Could not register ${tool.name}`, error);
      }
    }
    return () => controller.abort();
  }, [registeredTools]);
}
