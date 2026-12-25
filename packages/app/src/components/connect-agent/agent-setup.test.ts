import { describe, expect, it } from "vite-plus/test";

import {
  claudeCodeCommand,
  claudeDesktopConfig,
  cursorInstallLink,
} from "./agent-setup";

const endpoint = "http://127.0.0.1:4000/mcp";

// Other programs parse these, so a slip only shows as an agent that never connects.
describe("agent setup with an access key", () => {
  it("sends the key from Claude Code", () => {
    expect(claudeCodeCommand({ endpoint, accessKey: "k" })).toBe(
      `claude mcp add --scope user --transport http dashframe ${endpoint} --header "Authorization: Bearer k"`,
    );
  });

  it("keeps spaces out of the Claude Desktop arguments", () => {
    const { dashframe } = JSON.parse(
      claudeDesktopConfig({ endpoint, accessKey: "k" }),
    ).mcpServers;
    expect(dashframe.args.join("")).not.toContain(" ");
    expect(dashframe.env).toEqual({ AUTH_HEADER: "Bearer k" });
  });

  it("encodes a Cursor link that decodes to the server", () => {
    const link = new URL(cursorInstallLink({ endpoint, accessKey: "k" }));
    expect(JSON.parse(atob(link.searchParams.get("config")!))).toEqual({
      url: endpoint,
      headers: { Authorization: "Bearer k" },
    });
  });
});
