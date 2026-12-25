# @dashframe/assistant

Shared tools for DashFrame's external agent API and in-browser agent surface.

- `read/` provides privacy-aware artifact graph reads, the `GraphReader` port,
  the value privacy floor, and the command vocabulary guide.
- `tool.ts` provides typed tool handlers and TypeBox argument validation.
- `shared-tools/` defines the tools that MCP, the `dashframe` command line and
  the in-page WebMCP tools all offer. Each surface supplies a `SharedToolPort`.
- `draft-commands.ts` exports the draft-safe command allowlist and credential
  argument fields used by the MCP draft path.

The `@dashframe/assistant/read/floor` and `@dashframe/assistant/shared-tools`
subpaths are safe to load in a browser. The package does not run models or manage model-provider
credentials.
