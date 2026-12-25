import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { JsonSchemaLike } from "./args";

/** Longer than the server's own limit on running a query. */
const CALL_TIMEOUT_MS = 180_000;

export interface CliTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: JsonSchemaLike;
  _meta?: Record<string, unknown>;
}

export interface ToolOutcome {
  isError: boolean;
  text: string;
  data?: unknown;
}

export interface Connection {
  url: string;
  tools: CliTool[];
  call(name: string, input: Record<string, unknown>): Promise<ToolOutcome>;
  /** A host operation, for what reads the caller's disk. */
  host(operation: string, input: object): Promise<unknown>;
  close(): Promise<void>;
}

function unreachable(url: string, cause: unknown): Error {
  const code = (cause as { code?: unknown }).code;
  if (code === 401 || String(cause).includes("Unauthorized"))
    return new Error(
      `DashFrame at ${url} needs a token. Set DASHFRAME_TOKEN to the server's token or to a named access credential.`,
      { cause },
    );
  return new Error(
    `Could not reach DashFrame at ${url}. Start it with "dashframe serve", or set DASHFRAME_URL.`,
    { cause },
  );
}

/** Imported bytes travel beside the JSON, as `readOperationInput` expects. */
function hostRequest(
  input: object,
  headers: Record<string, string>,
): Pick<RequestInit, "body" | "headers"> {
  if (!("arrow" in input) || !(input.arrow instanceof Uint8Array))
    return {
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    };
  const { arrow, ...rest } = input;
  const body = new FormData();
  body.set("input", JSON.stringify(rest));
  body.set("arrow", new Blob([arrow as Uint8Array<ArrayBuffer>]));
  return { headers, body };
}

export async function connect(
  url: string,
  token: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<Connection> {
  const headers: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};
  const client = new Client({ name: "dashframe-cli", version: "0.1.0" });
  const transport = new StreamableHTTPClientTransport(new URL("/mcp", url), {
    requestInit: { headers },
    fetch: fetchImpl,
  });
  let tools: CliTool[];
  try {
    await client.connect(transport);
    tools = (await client.listTools()).tools as CliTool[];
  } catch (error) {
    await client.close().catch(() => undefined);
    throw unreachable(url, error);
  }
  return {
    url,
    // A tool only a view inside a chat may call is not a command.
    tools: tools.filter((tool) => {
      const ui = tool._meta?.ui as { visibility?: string[] } | undefined;
      return !ui?.visibility || ui.visibility.includes("model");
    }),
    async call(name, input) {
      const result = await client.callTool(
        { name, arguments: input },
        undefined,
        { timeout: CALL_TIMEOUT_MS },
      );
      const content = (result.content ?? []) as { text?: string }[];
      return {
        isError: result.isError === true,
        text: content.flatMap(({ text }) => (text ? [text] : [])).join("\n"),
        ...(result.structuredContent === undefined
          ? {}
          : { data: result.structuredContent }),
      };
    },
    async host(operation, input) {
      const response = await fetchImpl(new URL(`/api/host/${operation}`, url), {
        method: "POST",
        ...hostRequest(input, headers),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok)
        throw new HostError(
          body.error ?? `DashFrame answered ${response.status}.`,
          response.status,
        );
      return body;
    },
    async close() {
      // Ends the server's session now instead of at its idle limit.
      await transport.terminateSession().catch(() => undefined);
      await client.close();
    },
  };
}

export class HostError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
