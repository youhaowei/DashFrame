import type { UseRetryableQueryResult } from "./repository-base";

export type ConnectorAuthKind = "none" | "credential" | "oauth";

/**
 * Host error message for a connector whose stored OAuth grant is unusable
 * (missing, revoked, expired past refresh). Only a new sign-in fixes it, so the
 * UI matches this exact message instead of parsing provider error text.
 */
export const CONNECTOR_SIGN_IN_EXPIRED = "CONNECTOR_SIGN_IN_EXPIRED";

export type ConnectorFormFieldType =
  | "text"
  | "password"
  | "select"
  | "number"
  | "checkbox"
  | "textarea";

/**
 * Structurally mirrors @dashframe/engine's `FormField` (packages/engine/src/connector/types.ts).
 * Duplicated intentionally, not imported: @dashframe/types is upstream of
 * @dashframe/engine (engine imports Field/SourceSchema from @dashframe/types),
 * so the reverse import would be circular.
 */
export interface ConnectorFormField {
  name: string;
  label: string;
  type: ConnectorFormFieldType;
  placeholder?: string;
  hint?: string;
  required?: boolean;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  rows?: number;
}

/**
 * Source kinds whose tables DashFrame can fetch again on request, so their
 * cached rows may be cleared. A local file's rows are its only copy, and a
 * Convex source writes its own rows from a live subscription.
 */
export const REFETCHABLE_SOURCE_KINDS = [
  "bigquery",
  "googleAnalytics",
  "notion",
  "postgres",
  "rest",
] as const;

export interface ConnectorCatalogEntry {
  id: string;
  name: string;
  description: string;
  sourceType: "file" | "remote-api";
  /**
   * Raw SVG markup rendered directly into the DOM (see ConnectorIcon /
   * svg-sanitization). Server-catalog entries are trusted (Notion/Postgres
   * connector code, or the drift-guarded Local literal) — this is not a
   * generic untrusted-input field.
   */
  icon: string;
  authKind: ConnectorAuthKind;
  formFields: ConnectorFormField[];
  /** Present when this server cannot start setup for the connector. */
  unavailableReason?: string;
  /** File connectors only. */
  accept?: string;
  /** File connectors only. */
  maxSizeMB?: number;
  /** File connectors only: the largest imported table this host stores. */
  maxTableMB?: number;
  /** File connectors only. */
  helperText?: string;
}

export type UseConnectorCatalogResult = UseRetryableQueryResult<
  ConnectorCatalogEntry[]
>;
