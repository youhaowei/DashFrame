import {
  useAccessCapabilities,
  useAccessConnectionInfo,
  useAccessCredentialMutations,
} from "@/data";
import { useNow } from "@/hooks/useNow";
import { formatRelativeTime } from "@/lib/format-relative-time";
import type { AccessConnectionInfo } from "@dashframe/types";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Spinner,
  Toggle,
} from "@wystack/ui-react";
import { CheckIcon, CopyIcon } from "@wystack/ui-react/icons";
import { type ReactNode, useEffect, useRef, useState } from "react";

import {
  type AgentClient,
  claudeCodeCommand,
  claudeDesktopConfig,
  cursorInstallLink,
  genericConfig,
  KEY_PLACEHOLDER,
} from "./agent-setup";

const CLIENTS: { value: AgentClient; label: string }[] = [
  { value: "claude-code", label: "Claude Code" },
  { value: "claude-desktop", label: "Claude Desktop" },
  { value: "cursor", label: "Cursor" },
  { value: "other", label: "Other" },
];

const FIRST_REQUEST =
  "Look at my DashFrame tables and draft a dashboard with a first chart.";

/** How often to look for a new client while the dialog is open. */
const POLL_MS = 2_000;

export function ConnectAgentButton({ size }: { size?: "sm" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="outline"
        color="secondary"
        size={size}
        label="Connect your agent"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      />
      {/* Mounted only while open, so closing drops any key it showed. */}
      {open && <ConnectAgentDialog open onOpenChange={setOpen} />}
    </>
  );
}

/**
 * Connects an MCP client to this host: pick the app, copy one thing, and see
 * it arrive. A local host needs no key; elsewhere one is created in place.
 */
export function ConnectAgentDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const connection = useAccessConnectionInfo({ refetchInterval: POLL_MS });

  let body: ReactNode;
  if (connection.data) body = <Setup connection={connection.data} />;
  else if (connection.isError)
    body = (
      <div className="flex items-center gap-2 text-sm text-neutral-fg-subtle">
        <span role="alert">Couldn't get this host's address.</span>
        <Button
          variant="ghost"
          color="secondary"
          size="sm"
          label="Try again"
          onClick={() => connection.refetch?.()}
        />
      </div>
    );
  else body = <Spinner size="sm" aria-label="Loading" />;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] w-[calc(100%-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Connect your agent</DialogTitle>
          <DialogDescription>
            It can read your tables and draft dashboards. You review each draft
            before it changes anything.
          </DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}

function Setup({ connection }: { connection: AccessConnectionInfo }) {
  const [client, setClient] = useState<AgentClient>("claude-code");
  const [accessKey, setAccessKey] = useState<string>();
  const needsKey = connection.authentication === "Bearer";
  const target = {
    endpoint: connection.endpoint,
    accessKey: needsKey ? (accessKey ?? KEY_PLACEHOLDER) : undefined,
  };

  return (
    <div className="min-w-0 space-y-5">
      <Toggle
        size="sm"
        value={client}
        options={CLIENTS}
        onValueChange={setClient}
        className="max-w-full overflow-x-auto"
      />
      {needsKey && !accessKey && (
        <AccessKeyStep
          name={CLIENTS.find((entry) => entry.value === client)!.label}
          onCreated={setAccessKey}
        />
      )}
      <ClientSteps client={client} target={target} />
      <div className="space-y-2">
        <StepText>Then ask it for a first chart:</StepText>
        <CopyBlock text={FIRST_REQUEST} label="Copy request" />
      </div>
      {connection.lastClient !== undefined && (
        <ConnectionStatus lastClient={connection.lastClient} />
      )}
    </div>
  );
}

function ClientSteps({
  client,
  target,
}: {
  client: AgentClient;
  target: { endpoint: string; accessKey?: string };
}) {
  switch (client) {
    case "claude-code":
      return (
        <div className="space-y-2">
          <StepText>
            Run this in a terminal, then start a new Claude Code session:
          </StepText>
          <CopyBlock text={claudeCodeCommand(target)} label="Copy command" />
        </div>
      );
    case "claude-desktop":
      return (
        <div className="space-y-2">
          <StepText>
            In Claude Desktop, open Settings → Developer → Edit Config. Add this
            to the file, then quit and reopen Claude Desktop. It needs{" "}
            <a
              href="https://nodejs.org/"
              target="_blank"
              rel="noreferrer"
              className="rounded-sm underline hover:text-neutral-fg focus-visible:ring-2 focus-visible:ring-neutral-ring focus-visible:outline-none"
            >
              Node.js
            </a>
            .
          </StepText>
          <CopyBlock text={claudeDesktopConfig(target)} label="Copy config" />
        </div>
      );
    case "cursor":
      return (
        <div className="space-y-2">
          <StepText>
            Add DashFrame in Cursor, or put this in ~/.cursor/mcp.json:
          </StepText>
          <Button
            size="sm"
            label="Add to Cursor"
            // A link built around the placeholder would install a broken server.
            disabled={target.accessKey === KEY_PLACEHOLDER}
            onClick={() => window.open(cursorInstallLink(target), "_blank")}
          />
          <CopyBlock text={genericConfig(target)} label="Copy config" />
        </div>
      );
    case "other":
      return (
        <div className="space-y-2">
          <StepText>
            Any app that supports MCP over HTTP can connect to this address:
          </StepText>
          <CopyBlock text={target.endpoint} label="Copy address" />
          {target.accessKey && (
            <>
              <StepText>Send this header with each request:</StepText>
              <CopyBlock
                text={`Authorization: Bearer ${target.accessKey}`}
                label="Copy header"
              />
            </>
          )}
        </div>
      );
  }
}

/** Creates a named, revocable key without leaving the dialog. */
function AccessKeyStep({
  name,
  onCreated,
}: {
  name: string;
  onCreated: (key: string) => void;
}) {
  const capabilities = useAccessCapabilities();
  const { issue } = useAccessCredentialMutations();
  const [state, setState] = useState<"idle" | "creating" | "failed">("idle");

  if (capabilities.isLoading) return <Spinner size="sm" aria-label="Loading" />;
  if (!capabilities.data?.canManageCredentials)
    return (
      <StepText>
        {capabilities.data?.unavailableReason === "not-owner"
          ? "This host needs an access key. Ask the workspace owner for one"
          : "This host needs an access key. Use the token it was started with"}
        , and put it in place of <code>{KEY_PLACEHOLDER}</code>.
      </StepText>
    );

  const create = async () => {
    setState("creating");
    try {
      onCreated((await issue(name)).accessCredential);
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="space-y-2">
      <StepText>
        This host needs an access key. Create one and it is filled in below. It
        is shown only now; you can revoke it in Settings.
      </StepText>
      <Button
        size="sm"
        label={state === "creating" ? "Creating…" : "Create access key"}
        disabled={state === "creating"}
        onClick={create}
      />
      {state === "failed" && (
        <p role="alert" className="text-sm text-palette-danger">
          Couldn't create the key. Please try again.
        </p>
      )}
    </div>
  );
}

/** Says whether an agent has reached the host, so nobody has to guess. */
function ConnectionStatus({
  lastClient,
}: {
  lastClient: NonNullable<AccessConnectionInfo["lastClient"]> | null;
}) {
  const now = useNow();
  return (
    <p
      role="status"
      className="flex items-center gap-2 text-sm text-neutral-fg-subtle"
    >
      {lastClient ? (
        <>
          <CheckIcon
            aria-hidden
            className="size-4 shrink-0 text-palette-success"
          />
          <span className="min-w-0 truncate">
            {lastClient.name} connected{" "}
            {formatRelativeTime(now, lastClient.connectedAt)}
          </span>
        </>
      ) : (
        <>
          <Spinner size="sm" aria-hidden />
          Waiting for an agent to connect…
        </>
      )}
    </p>
  );
}

function StepText({ children }: { children: ReactNode }) {
  return <p className="text-sm text-neutral-fg-subtle">{children}</p>;
}

function CopyBlock({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    let next: typeof state = "copied";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      next = "failed";
    }
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1500);
  };
  const labels = { idle: label, copied: "Copied", failed: "Couldn't copy" };
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-md bg-neutral-bg-subtle p-2.5">
      <pre className="min-w-48 flex-1 py-1 font-mono text-xs break-words whitespace-pre-wrap text-neutral-fg">
        {text}
      </pre>
      <Button
        size="sm"
        variant="outline"
        color="secondary"
        icon={state === "copied" ? CheckIcon : CopyIcon}
        label={labels[state]}
        onClick={copy}
      />
    </div>
  );
}
