import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { json, object, command } from "./values";
import { agentPermission } from "./agentPermissions";
import {
  cleanupResource,
  hostPrincipal,
  hostBatchState,
} from "./lifecycleValues";
export const artifactFields = {
  workspaceId: v.string(),
  id: v.string(),
  revision: v.number(),
  name: v.string(),
  createdAt: v.number(),
  updatedAt: v.optional(v.number()),
  kind: v.optional(v.string()),
  storage: v.optional(json),
  config: v.optional(object),
  schema: v.optional(json),
  contentHash: v.optional(v.union(v.string(), v.null())),
  rowCount: v.optional(v.union(v.number(), v.null())),
  lastImport: v.optional(v.union(v.number(), v.null())),
  createdBy: v.optional(object),
  parentArtifactId: v.optional(v.union(v.string(), v.null())),
  dataSourceId: v.optional(v.string()),
  table: v.optional(v.string()),
  sourceSchema: v.optional(json),
  fields: v.optional(v.array(object)),
  metrics: v.optional(v.array(object)),
  dataFrameId: v.optional(v.union(v.string(), v.null())),
  lastFetchedAt: v.optional(v.union(v.number(), v.null())),
  refreshRevision: v.optional(v.string()),
  origin: v.optional(object),
  fieldIds: v.optional(v.array(v.string())),
  primaryKey: v.optional(json),
  insightId: v.optional(v.union(v.string(), v.null())),
  sourceId: v.optional(v.union(v.string(), v.null())),
  definitionId: v.optional(v.union(v.string(), v.null())),
  columnCount: v.optional(v.union(v.number(), v.null())),
  // `json` already admits every row. The object only declares the path that
  // `by_workspaceId_and_lifecycle` indexes, which Convex requires of a schema.
  analysis: v.optional(
    v.union(
      json,
      v.object({
        lifecycle: v.object({ kind: v.string() }),
        currentInsightResult: v.optional(v.boolean()),
      }),
    ),
  ),
  lastRefreshedAt: v.optional(v.union(v.number(), v.null())),
  definition: v.optional(object),
  // Missing owner is accepted only to retire old recovery records.
  newChart: v.optional(
    v.object({
      owner: v.optional(v.string()),
      reportId: v.string(),
      chartId: v.string(),
    }),
  ),
  chartType: v.optional(v.string()),
  encoding: v.optional(json),
  options: v.optional(object),
  layout: v.optional(v.array(object)),
  description: v.optional(v.union(v.string(), v.null())),
  controls: v.optional(json),
  // Notes a changed chart may have left behind; see `outdatedNotes.ts`.
  outdatedNotes: v.optional(
    v.array(
      v.object({
        noteId: v.string(),
        // Digests of what the chart showed when the note last held, and of
        // what it shows now.
        charts: v.array(
          v.object({ itemId: v.string(), was: v.string(), shows: v.string() }),
        ),
      }),
    ),
  ),
};
export const artifact = v.object(artifactFields);
export const localImportResult = v.object({
  dataFrameId: v.string(),
  rowCount: v.number(),
  columnCount: v.number(),
  fetchedAt: v.number(),
});
export const localImportState = v.object({
  frameId: v.string(),
  fetchedAt: v.number(),
  status: v.union(v.literal("pending"), v.literal("complete")),
  result: v.union(localImportResult, v.null()),
});
export const localImportClaimKind = v.union(
  v.literal("local-ingest"),
  v.literal("connector-snapshot"),
);
/** One artifact a publish changed, named as it was then. */
export const publicationArtifact = v.object({
  kind: v.union(
    v.literal("dataSource"),
    v.literal("dataTable"),
    v.literal("insight"),
    v.literal("dataFrame"),
    v.literal("visualization"),
    v.literal("dashboard"),
  ),
  id: v.string(),
  name: v.string(),
  change: v.union(
    v.literal("create"),
    v.literal("update"),
    v.literal("delete"),
  ),
});
export const publicationFields = {
  workspaceId: v.string(),
  publicationId: v.string(),
  /** "restore" undoes an undo. */
  action: v.union(
    v.literal("publish"),
    v.literal("undo"),
    v.literal("restore"),
  ),
  publishedAt: v.number(),
  /** The person who published. Agents cannot. */
  publishedBy: v.string(),
  /** Who made the draft. `name` is what the agent called itself. */
  author: v.object({
    kind: v.union(v.literal("user"), v.literal("agent")),
    via: v.union(v.literal("app"), v.literal("host"), v.literal("service")),
    name: v.optional(v.string()),
  }),
  /** What its first step did, for a publish that states no intent. */
  title: v.string(),
  intent: v.optional(v.string()),
  steps: v.array(
    v.object({ summary: v.string(), artifactId: v.optional(v.string()) }),
  ),
  artifacts: v.array(publicationArtifact),
  /** The entry this one undid. */
  undoOf: v.optional(v.string()),
  undoneAt: v.optional(v.number()),
};
const artifactTable = () =>
  defineTable({
    ...artifactFields,
    // Private to the canonical document. Replacements cannot inherit proof
    // from a deleted row with the same application id.
    ga4Migration: v.optional(
      v.object({
        fromRevision: v.number(),
        previousToken: v.optional(v.string()),
        nextToken: v.optional(v.string()),
      }),
    ),
  })
    .index("by_workspaceId_and_id", ["workspaceId", "id"])
    .index("by_workspaceId_and_dataSourceId", ["workspaceId", "dataSourceId"])
    .index("by_workspaceId_and_insightId", ["workspaceId", "insightId"])
    .index("by_workspaceId_and_sourceId", ["workspaceId", "sourceId"])
    .index("by_workspaceId_and_definitionId", ["workspaceId", "definitionId"])
    .index("by_workspaceId_and_dataFrameId", ["workspaceId", "dataFrameId"])
    .index("by_workspaceId_and_parentArtifactId", [
      "workspaceId",
      "parentArtifactId",
    ])
    .index("by_workspaceId_and_kind", ["workspaceId", "kind"]);
export default defineSchema({
  admissions: defineTable({
    subject: v.string(),
    status: v.union(v.literal("admitted"), v.literal("revoked")),
    workspaceId: v.optional(v.string()),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    updatedBy: v.string(),
  })
    .index("by_subject", ["subject"])
    .index("by_workspaceId", ["workspaceId"]),
  // hostedCredentials binds ownership before the host exposes a named token.
  credentialOwners: defineTable({
    credentialId: v.string(),
    subject: v.string(),
    workspaceId: v.string(),
  }).index("by_credentialId", ["credentialId"]),
  // One grant per (WorkOS subject, OAuth client). Its current grantId is also a
  // credentialOwners id, so OAuth agents reuse the service-principal path.
  agentGrants: defineTable({
    grantId: v.string(),
    subject: v.string(),
    workspaceId: v.string(),
    clientKey: v.string(),
    permissions: v.array(agentPermission),
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index("by_subject_and_clientKey", ["subject", "clientKey"])
    .index("by_grantId", ["grantId"])
    .index("by_workspaceId", ["workspaceId"]),
  workspaces: defineTable({
    workspaceId: v.string(),
    projectId: v.string(),
    name: v.string(),
    version: v.string(),
    schemaVersion: v.number(),
    createdAt: v.number(),
    createdBy: v.string(),
  }).index("by_workspaceId", ["workspaceId"]),
  dataSources: artifactTable(),
  dataTables: artifactTable(),
  // `lifecycle.kind` is "serverSession" on ephemeral results and absent on
  // every durable frame, so either set reads as its own index range. Ephemeral
  // results from older hosts lack it too; expiry finds those by name.
  dataFrames: artifactTable()
    .index("by_workspaceId_and_lifecycle", [
      "workspaceId",
      "analysis.lifecycle.kind",
    ])
    .index("by_workspaceId_and_name_and_lifecycle", [
      "workspaceId",
      "name",
      "analysis.lifecycle.kind",
    ]),
  insights: artifactTable()
    .index("by_report_owner", [
      "workspaceId",
      "newChart.reportId",
      "newChart.owner",
    ])
    .index("by_chart", ["workspaceId", "newChart.chartId"]),
  visualizations: artifactTable(),
  dashboards: artifactTable(),
  drafts: defineTable({
    workspaceId: v.string(),
    draftId: v.string(),
    owner: v.string(),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    commandCount: v.number(),
    /**
     * "host" when the draft was started through the host's own API (MCP or a
     * host-API client) rather than by the app's UI. Absent on app drafts and
     * on drafts made before this was recorded.
     */
    channel: v.optional(v.literal("host")),
    /** What the agent that made the draft calls itself, for display only. */
    agent: v.optional(v.string()),
    /** What the draft is for, as its author stated it. */
    intent: v.optional(v.string()),
  })
    .index("by_workspaceId_and_draftId", ["workspaceId", "draftId"])
    .index("by_workspaceId_and_owner", ["workspaceId", "owner"]),
  draftLog: defineTable({
    workspaceId: v.string(),
    draftId: v.string(),
    sequence: v.number(),
    command,
  }).index("by_workspaceId_and_draftId_and_sequence", [
    "workspaceId",
    "draftId",
    "sequence",
  ]),
  draftChanges: defineTable({
    workspaceId: v.string(),
    draftId: v.string(),
    table: v.string(),
    id: v.string(),
    editedKeys: v.optional(v.array(v.string())),
    base: v.union(artifact, v.null()),
    value: v.union(artifact, v.null()),
  })
    .index("by_workspaceId_and_draftId", ["workspaceId", "draftId"])
    .index("by_draft_artifact", ["workspaceId", "draftId", "table", "id"]),
  // The history of publishes. It grows for the life of a workspace, so every
  // read pages or selects one publish; nothing here pins a frame or a secret.
  publications: defineTable(publicationFields)
    .index("by_workspaceId", ["workspaceId"])
    .index("by_workspaceId_and_publicationId", [
      "workspaceId",
      "publicationId",
    ]),
  /** Each definition a publish changed, before and after: what undo reads. */
  publicationChanges: defineTable({
    workspaceId: v.string(),
    publicationId: v.string(),
    table: v.string(),
    id: v.string(),
    base: v.union(artifact, v.null()),
    value: v.union(artifact, v.null()),
  }).index("by_workspaceId_and_publicationId", [
    "workspaceId",
    "publicationId",
  ]),
  /** The dashboards each publish showed on when it was made. */
  publicationDashboards: defineTable({
    workspaceId: v.string(),
    publicationId: v.string(),
    dashboardId: v.string(),
  }).index("by_workspaceId_and_dashboardId", ["workspaceId", "dashboardId"]),
  /** What a person asked to change in a draft, and what its author answered. */
  draftFeedback: defineTable({
    workspaceId: v.string(),
    draftId: v.string(),
    feedbackId: v.string(),
    author: v.string(),
    message: v.string(),
    createdAt: v.number(),
    reply: v.optional(v.object({ text: v.string(), createdAt: v.number() })),
  }).index("by_workspaceId_and_draftId", ["workspaceId", "draftId"]),
  /** Agents' requests for a person to classify columns; see columnReviews.ts. */
  columnReviews: defineTable({
    workspaceId: v.string(),
    requestId: v.string(),
    tableId: v.string(),
    fieldIds: v.array(v.string()),
    reason: v.string(),
    createdAt: v.number(),
  }).index("by_workspaceId", ["workspaceId"]),
  revokedCredentials: defineTable({
    workspaceId: v.string(),
    credentialId: v.string(),
  })
    .index("by_workspaceId_and_credentialId", ["workspaceId", "credentialId"])
    .index("by_credentialId", ["credentialId"]),
  connectorSetupSessions: defineTable({
    workspaceId: v.string(),
    id: v.string(),
    stateNonceHash: v.string(),
    state: v.string(),
    updatedAt: v.number(),
    value: object,
  })
    .index("by_workspaceId_and_id", ["workspaceId", "id"])
    .index("by_workspaceId_and_stateNonceHash", [
      "workspaceId",
      "stateNonceHash",
    ])
    .index("by_workspaceId", ["workspaceId"]),
  hostSettings: defineTable({
    workspaceId: v.string(),
    kind: v.string(),
    id: v.string(),
    value: object,
  }).index("by_workspaceId_and_kind_and_id", ["workspaceId", "kind", "id"]),
  localImports: defineTable({
    workspaceId: v.string(),
    operationId: v.string(),
    requestHash: v.string(),
    claimKind: v.optional(localImportClaimKind),
    cancelled: v.boolean(),
    ...localImportState.fields,
  })
    .index("by_workspaceId_and_operationId", ["workspaceId", "operationId"])
    .index("by_workspaceId_and_status_and_cancelled", [
      "workspaceId",
      "status",
      "cancelled",
    ]),
  cleanupJobs: defineTable({
    workspaceId: v.string(),
    cleanupId: v.string(),
    ...cleanupResource.fields,
    state: v.union(v.literal("pending"), v.literal("claimed")),
    claimToken: v.union(v.string(), v.null()),
    scan: v.optional(
      v.object({
        table: v.string(),
        cursor: v.union(v.string(), v.null()),
        smallPage: v.optional(v.boolean()),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_workspaceId", ["workspaceId"])
    .index("by_workspaceId_and_cleanupId", ["workspaceId", "cleanupId"])
    .index("by_workspaceId_and_kind_and_resourceId", [
      "workspaceId",
      "kind",
      "resourceId",
    ]),
  resourceTombstones: defineTable({
    workspaceId: v.string(),
    ...cleanupResource.fields,
  }).index("by_workspaceId_and_kind_and_resourceId", [
    "workspaceId",
    "kind",
    "resourceId",
  ]),
  hostBatches: defineTable({
    workspaceId: v.string(),
    operationId: v.string(),
    owner: v.string(),
    principal: hostPrincipal,
    requestHash: v.string(),
    ...hostBatchState.fields,
    commands: v.optional(v.array(command)),
    mode: v.optional(v.union(v.literal("commit"), v.literal("draft"))),
    draftId: v.optional(v.string()),
    agent: v.optional(v.string()),
    intent: v.optional(v.string()),
    stagedRefs: v.array(v.string()),
    createdAt: v.number(),
  })
    .index("by_workspaceId_and_operationId", ["workspaceId", "operationId"])
    .index("by_workspaceId_and_status", ["workspaceId", "status"]),
  operations: defineTable({
    workspaceId: v.string(),
    operationId: v.string(),
    request: json,
    result: json,
  }).index("by_workspaceId_and_operationId", ["workspaceId", "operationId"]),
});
