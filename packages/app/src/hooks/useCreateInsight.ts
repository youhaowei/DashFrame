import { useMutation } from "convex/react";
import { getAllInsights } from "@/lib/data-access/insights";
import { api } from "@dashframe/convex-backend/api";
import { cmd, type UUID } from "@dashframe/types";
import { useCallback } from "react";
import { toast } from "sonner";

/**
 * Creates the insight a new chart is built on, without opening it anywhere:
 * the caller shows it where the chart is being made — a chart tab in a report.
 */
export function useCreateInsight() {
  const startNewChart = useMutation(api.newCharts.start);

  /**
   * Always a fresh row — two new charts on one table must not share an
   * insight — named after the table, with a numeric suffix when that name is
   * taken. It starts EMPTY: with no fields selected the engine reads the raw
   * table, so the new chart tab shows every source row. The caller picks the
   * id, so it can record the chart before the create is sent. It is created
   * as the caller's unfinished chart `chartId` on report `reportId`, so the
   * chart outlives the session. Failures toast here and resolve to null.
   */
  const createChartInsight = useCallback(
    async (
      tableId: string,
      tableName: string,
      id: UUID,
      chart: { reportId: string; chartId: string },
    ): Promise<UUID | null> => {
      try {
        const allInsights = await getAllInsights();
        const takenNames = new Set(
          allInsights
            .filter(
              (i) =>
                i.source.sourceType === "dataTable" &&
                i.source.sourceId === tableId,
            )
            .map((i) => i.name),
        );
        let name = tableName;
        let suffix = 2;
        while (takenNames.has(name)) {
          name = `${tableName} (${suffix})`;
          suffix++;
        }
        const command = cmd("CreateInsight", {
          id,
          name,
          source: { sourceType: "dataTable", sourceId: tableId as UUID },
          selectedFields: [],
        });
        const { insightId } = await startNewChart({ ...chart, command });
        return insightId as UUID;
      } catch (error) {
        console.error("[useCreateInsight] create chart insight failed:", error);
        toast.error("Couldn't start the chart");
        return null;
      }
    },
    [startNewChart],
  );

  return { createChartInsight };
}
