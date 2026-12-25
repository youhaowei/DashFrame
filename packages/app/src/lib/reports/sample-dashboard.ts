import { getConvexClient } from "@/data/runtime";
import { getDataTable } from "@/lib/data-access/data-tables";
import { handleFileConnectorResult } from "@/lib/local-csv-handler";
import { api } from "@dashframe/convex-backend/api";
import type { FileSourceConnector } from "@dashframe/engine";
import {
  cmd,
  fieldEncoding,
  metricEncoding,
  type ChannelTransform,
  type Command,
  type DataTable,
  type InsightMetric,
  type UUID,
} from "@dashframe/types";

/** Fixed, so trying again after a failure refills this table, not a second one. */
const SAMPLE_TABLE_ID = "5a3b1e0c-7d42-4f6a-9c18-2e90d1f4b7a6" as UUID;
const SAMPLE_FILE_NAME = "sample-orders.csv";

const BY_MONTH: ChannelTransform = {
  type: "date",
  transform: { kind: "temporal", aggregation: "yearMonth" },
};

const INTRO_NOTE = `**Sample data:** orders from a made-up online store, June to September 2025.

Revenue dropped in August. A draft that looks into it is waiting under **Drafts**: see what it would change, then publish or discard it.`;

/** Every figure here is computed from the sample orders; the test checks them. */
export const AUGUST_NOTE = `**August revenue fell 28%,** from $66,363 to $47,735.

Paid Search went from $19,720 to $6,534 and Organic Social from $7,021 to $1,290. The other channels together held steady.`;

export interface SampleDashboardPlan {
  dashboardId: UUID;
  /** Published at once: two charts and a note. */
  publish: Command[];
  /** Left as a draft for the person to review. */
  draft: Command[];
  /** Takes the published part back, when the draft could not be saved. */
  undo: Command[];
}

/** The sample dashboard and its draft, over the imported orders table. */
export function planSampleDashboard(
  table: Pick<DataTable, "id" | "fields">,
): SampleDashboardPlan {
  const fieldId = (columnName: string): UUID => {
    const field = table.fields.find((f) => f.columnName === columnName);
    if (!field) throw new Error(`Sample orders have no ${columnName} column`);
    return field.id;
  };
  const newId = () => crypto.randomUUID() as UUID;
  const revenue = (): InsightMetric => ({
    id: newId(),
    name: "Revenue",
    sourceTable: table.id,
    columnName: "revenue",
    aggregation: "sum",
    format: { style: "currency", currency: "USD", decimals: 0 },
  });
  const orderDate = fieldId("order_date");
  const channel = fieldId("channel");
  const source = { sourceType: "dataTable" as const, sourceId: table.id };

  const dashboardId = newId();
  const noteId = newId();
  const monthInsightId = newId();
  const monthChartId = newId();
  const monthRevenue = revenue();
  const channelInsightId = newId();
  const channelChartId = newId();
  const channelRevenue = revenue();
  const monthEncoding = {
    x: fieldEncoding(orderDate),
    y: metricEncoding(monthRevenue.id),
    xType: "temporal" as const,
    yType: "quantitative" as const,
    xTransform: BY_MONTH,
  };

  return {
    dashboardId,
    publish: [
      // Nobody is behind these rows, so an agent may read them straight away.
      // Marked here, not at import: refilling a table drops earlier marks.
      ...table.fields.map((field) =>
        cmd("UpdateField", {
          nodeId: table.id,
          fieldId: field.id,
          updates: {
            sensitivity: "cleared",
            sensitivityReason: "Made-up sample data",
          },
        }),
      ),
      cmd("CreateInsight", {
        id: monthInsightId,
        name: "Revenue by month",
        source,
        // Both fields from the start, so the draft changes only the chart.
        selectedFields: [orderDate, channel],
        metrics: [monthRevenue],
      }),
      cmd("CreateVisualization", {
        id: monthChartId,
        name: "Revenue by month",
        insightId: monthInsightId,
        visualizationType: "barY",
        spec: {},
        encoding: monthEncoding,
      }),
      cmd("CreateInsight", {
        id: channelInsightId,
        name: "Revenue by channel",
        source,
        selectedFields: [channel],
        metrics: [channelRevenue],
      }),
      cmd("SetInsightSort", {
        id: channelInsightId,
        sorts: [
          {
            field: `metric_${channelRevenue.id.replaceAll("-", "_")}`,
            direction: "desc",
          },
        ],
      }),
      cmd("CreateVisualization", {
        id: channelChartId,
        name: "Revenue by channel",
        insightId: channelInsightId,
        visualizationType: "barX",
        spec: {},
        encoding: {
          x: metricEncoding(channelRevenue.id),
          y: fieldEncoding(channel),
          xType: "quantitative",
          yType: "nominal",
        },
      }),
      cmd("CreateDashboard", { id: dashboardId, name: "Sample store sales" }),
      cmd("AddDashboardItem", {
        dashboardId,
        item: {
          id: noteId,
          type: "markdown",
          content: INTRO_NOTE,
          x: 0,
          y: 0,
          width: 12,
          height: 2,
        },
      }),
      cmd("AddDashboardItem", {
        dashboardId,
        item: {
          id: newId(),
          type: "visualization",
          visualizationId: monthChartId,
          x: 0,
          y: 2,
          width: 6,
          height: 6,
        },
      }),
      cmd("AddDashboardItem", {
        dashboardId,
        item: {
          id: newId(),
          type: "visualization",
          visualizationId: channelChartId,
          x: 6,
          y: 2,
          width: 6,
          height: 6,
        },
      }),
    ],
    draft: [
      cmd("SetChartEncoding", {
        id: monthChartId,
        encoding: { ...monthEncoding, color: fieldEncoding(channel) },
      }),
      cmd("UpdateDashboardItem", {
        dashboardId,
        itemId: noteId,
        updates: { content: AUGUST_NOTE },
      }),
    ],
    undo: [
      dashboardId,
      monthChartId,
      channelChartId,
      monthInsightId,
      channelInsightId,
    ].map((id) => cmd("DeleteNode", { id })),
  };
}

/**
 * Imports the sample orders, publishes a dashboard over them, and leaves a
 * draft that changes it, so a new user can try the review before connecting
 * anything of their own. Resolves the dashboard's id.
 */
export async function createSampleDashboard(
  connector: FileSourceConnector,
): Promise<UUID> {
  const { default: csv } =
    await import("@dashframe/server/sample-data/orders.csv?raw");
  const parsed = await connector.parse(
    new File([csv], SAMPLE_FILE_NAME, { type: "text/csv" }),
    SAMPLE_TABLE_ID,
  );
  await handleFileConnectorResult(SAMPLE_FILE_NAME, parsed, {
    overrideTableId: SAMPLE_TABLE_ID,
  });
  const table = await getDataTable(SAMPLE_TABLE_ID);
  if (!table) throw new Error("The sample table is missing after its import");

  const plan = planSampleDashboard(table);
  const client = getConvexClient();
  await client.mutation(api.app.commitBatch, { commands: plan.publish });
  try {
    await client.mutation(api.app.draftBatch, {
      intent: "Find out why August revenue fell",
      commands: plan.draft,
    });
  } catch (error) {
    // The dashboard's note points at the draft, so neither stands alone.
    await client.mutation(api.app.commitBatch, { commands: plan.undo });
    throw error;
  }
  return plan.dashboardId;
}
