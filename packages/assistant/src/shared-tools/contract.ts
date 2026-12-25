/**
 * One definition per agent tool, shared by every surface that offers it.
 *
 * The MCP server, the `dashframe` command line and the in-page WebMCP tools all
 * read the same name, description, schema and behavior from here. A surface
 * supplies only a `SharedToolPort`: how it reads the project, reads rows and
 * stages a draft. Nothing in the port can publish.
 *
 * Browser-safe: no Node imports, and nothing here depends on MCP or React.
 */
import type {
  Command,
  ConnectorCatalogEntry,
  Dashboard,
  DataSource,
  DataTable,
  Insight,
  UUID,
  Visualization,
} from "@dashframe/types";

export type JsonSchema = Record<string, unknown>;

/** The project lists a tool can read, through a draft's overlay when named. */
export interface ProjectLists {
  dataSources: DataSource;
  dataTables: DataTable;
  insights: Insight;
  visualizations: Visualization;
  dashboards: Dashboard;
}

export type RowPage =
  | {
      status: "ready";
      /** Columns the host left out are marked restricted. */
      schema?: readonly { id: string; restricted?: true }[];
      rows: readonly Record<string, unknown>[];
      totalCount: number;
      page: { offset: number; limit: number; returned: number };
      /** The host's note naming columns it left out, when it did. */
      withheld?: string;
    }
  | { status: "failed"; message: string };

export interface StagedDraft {
  draftId: string;
  /** Where a person reviews the draft, when the surface has a web address. */
  reviewUrl?: string;
  /** Problems the draft already has, such as a chart with too many marks. */
  warnings?: readonly string[];
}

/** What the project records when an agent asks a person about columns. */
export interface ColumnReview {
  requestId: string | null;
  tableId: string;
  dataSourceId: string;
  status: "pending" | "nothing_to_review";
  columns: { id: string; name: string }[];
  notRequested: {
    id: string;
    name: string;
    sensitivity: "cleared" | "sensitive";
  }[];
}

export interface SharedToolPort {
  /** Web address of an app page, when the surface knows it. */
  appUrl?(route: string): string | undefined;
  listConnectors(): Promise<readonly ConnectorCatalogEntry[]>;
  list<K extends keyof ProjectLists>(
    kind: K,
    draftId?: string,
  ): Promise<readonly ProjectLists[K][]>;
  queryRows(
    dataFrameId: UUID,
    options: {
      offset?: number;
      limit?: number;
      sort?: { fieldId: UUID; direction: "asc" | "desc" }[];
    },
  ): Promise<RowPage>;
  /** Asks a person to classify columns. It changes no column and no access. */
  requestColumnReview(request: {
    tableId: string;
    fieldIds: string[];
    reason: string;
  }): Promise<ColumnReview>;
  /** The only write to artifacts. It opens a draft, or appends to one. */
  stageDraft(request: {
    commands: readonly Command[];
    draftId?: string;
    intent?: string;
  }): Promise<StagedDraft>;
}

export interface SharedTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  annotations: {
    readOnlyHint: boolean;
    /** Repeating the call changes nothing more. Reads always are. */
    idempotentHint?: boolean;
    /** The result carries text from the project's data, not from DashFrame. */
    untrustedContentHint: boolean;
  };
  /** Always resolves to a plain object that matches `outputSchema`. */
  run(port: SharedToolPort, input: unknown): Promise<Record<string, unknown>>;
}
