"use client";

import {
  measureChartDensity,
  quoteIdentifier,
  type ChartDensity,
} from "@dashframe/engine";
import {
  CHART_MARK_LIMITS,
  type ChartEncoding,
  type VisualizationType,
} from "@dashframe/types";
import { useEffect, useState } from "react";

import {
  isDateExpression,
  isExpressionBoundColor,
} from "./renderers/vgplot-renderer";
import { useVisualization } from "./VisualizationProvider";

/** A quoted column or a date transform; other expressions aren't countable. */
function axisSql(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (isDateExpression(value)) return value;
  return isExpressionBoundColor(value) ? undefined : quoteIdentifier(value);
}

/**
 * Whether a chart has more marks than a person can read. `isChecking` holds
 * the chart back until the count is known, so an unreadable one never starts
 * drawing. A chart that can't be counted is drawn.
 */
export function useChartDensity(input: {
  tableName: string | null | undefined;
  visualizationType: VisualizationType | undefined;
  encoding: ChartEncoding;
  detailRowsOnly?: boolean;
}): { isChecking: boolean; density: ChartDensity | undefined } {
  const { coordinator } = useVisualization();
  const { tableName, visualizationType, detailRowsOnly = false } = input;
  const x = axisSql(input.encoding.x);
  const y = axisSql(input.encoding.y);
  const key =
    coordinator &&
    tableName &&
    visualizationType &&
    CHART_MARK_LIMITS[visualizationType] &&
    x &&
    y
      ? JSON.stringify([tableName, visualizationType, x, y, detailRowsOnly])
      : undefined;
  const [result, setResult] = useState<{
    key: string;
    density: ChartDensity | undefined;
  }>();

  useEffect(() => {
    if (!key || !coordinator) return;
    const [table, type, xSql, ySql, detail] = JSON.parse(key) as [
      string,
      VisualizationType,
      string,
      string,
      boolean,
    ];
    let cancelled = false;
    measureChartDensity(
      {
        table,
        visualizationType: type,
        x: xSql,
        y: ySql,
        detailRowsOnly: detail,
      },
      async (sql) =>
        (await coordinator.query(sql, { type: "json" })) as Record<
          string,
          unknown
        >[],
    )
      .catch((error: unknown) => {
        console.warn("[useChartDensity] Could not count marks:", error);
        return undefined;
      })
      .then((density) => {
        if (!cancelled) setResult({ key, density });
      });
    return () => {
      cancelled = true;
    };
  }, [key, coordinator]);

  if (!key) return { isChecking: false, density: undefined };
  return result?.key === key
    ? { isChecking: false, density: result.density }
    : { isChecking: true, density: undefined };
}
