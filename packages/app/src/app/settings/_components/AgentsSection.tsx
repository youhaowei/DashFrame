import { ConnectAgentButton } from "@/components/connect-agent/ConnectAgentDialog";

import { SettingsSection } from "./SettingsSection";

export function AgentsSection() {
  return (
    <SettingsSection
      id="agents"
      title="Agents"
      description="Let Claude Code, Claude Desktop, Cursor, and other MCP clients read your tables and draft dashboards."
    >
      <ConnectAgentButton size="sm" />
    </SettingsSection>
  );
}
