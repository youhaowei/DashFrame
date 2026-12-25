export type AgentClient = "claude-code" | "claude-desktop" | "cursor" | "other";

/** The bridge Claude Desktop needs: its config file only starts programs. */
const MCP_REMOTE = "mcp-remote@0.19.1";

/** Stands in for the access key until there is one to show. */
export const KEY_PLACEHOLDER = "YOUR_ACCESS_KEY";

interface Connection {
  endpoint: string;
  /** Absent when the host takes agents without a credential. */
  accessKey?: string;
}

export function claudeCodeCommand({ endpoint, accessKey }: Connection): string {
  // User scope: the default only covers the folder the command ran in.
  const command = `claude mcp add --scope user --transport http dashframe ${endpoint}`;
  return accessKey
    ? `${command} --header "Authorization: Bearer ${accessKey}"`
    : command;
}

export function claudeDesktopConfig({
  endpoint,
  accessKey,
}: Connection): string {
  return JSON.stringify(
    {
      mcpServers: {
        dashframe: {
          command: "npx",
          args: [
            "-y",
            MCP_REMOTE,
            endpoint,
            // No space after the colon, and the value in `env`: Claude Desktop
            // on Windows splits an argument that contains a space.
            ...(accessKey ? ["--header", "Authorization:${AUTH_HEADER}"] : []),
          ],
          ...(accessKey ? { env: { AUTH_HEADER: `Bearer ${accessKey}` } } : {}),
        },
      },
    },
    null,
    2,
  );
}

function urlServer({ endpoint, accessKey }: Connection) {
  return {
    url: endpoint,
    ...(accessKey ? { headers: { Authorization: `Bearer ${accessKey}` } } : {}),
  };
}

/** Opens Cursor, which shows the server and asks before adding it. */
export function cursorInstallLink(connection: Connection): string {
  const config = btoa(JSON.stringify(urlServer(connection)));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=dashframe&config=${encodeURIComponent(config)}`;
}

export function genericConfig(connection: Connection): string {
  return JSON.stringify(
    { mcpServers: { dashframe: urlServer(connection) } },
    null,
    2,
  );
}
