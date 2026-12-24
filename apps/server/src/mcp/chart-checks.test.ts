import { expect, it, vi } from "vite-plus/test";
import type { ApplicationOperations } from "../host/application";
import { checkDraftedCharts } from "./chart-checks";

const FIELD = "11111111-1111-4111-8111-111111111111";
const METRIC = "22222222-2222-4222-8222-222222222222";
const chart = {
  id: "chart",
  name: "Orders",
  insightId: "insight",
  visualizationType: "barY",
  encoding: { x: `field:${FIELD}`, y: `metric:${METRIC}` },
};

function appWith(answers: Record<string, unknown>) {
  const app: ApplicationOperations = {
    async execute(operation, input) {
      const answer = answers[operation];
      if (answer instanceof Error) throw answer;
      if (typeof answer === "function") return answer(input);
      return answer;
    },
    forPrincipal: () => app,
  };
  return app;
}
const readable = {
  getVisualization: chart,
  getInsight: {
    source: { sourceType: "dataTable", sourceId: "table" },
    selectedFields: [FIELD],
    metrics: [{ id: METRIC }],
  },
  fetchData: { status: "ready", dataFrameId: "frame" },
};
const denseDates = {
  mark: "bar",
  count: 6672,
  limit: 100,
  tooDense: true,
  x: "date",
  y: "number",
  dates: {
    from: "2024-01-01",
    to: "2024-10-04",
    counts: { day: 278, week: 40, month: 10, year: 1 },
  },
};
const scope = { principal: {}, draftId: "draft" };

it("gives the agent the counts it needs to choose a fix", async () => {
  const [check] = await checkDraftedCharts(
    appWith({
      ...readable,
      measureFrameDensity: denseDates,
    }),
    scope,
    ["chart"],
  );
  expect(check).toMatchObject({ status: "too_dense", code: "CHART_TOO_DENSE" });
  expect(check?.message).toContain("6,672 bars");
  expect(check?.message).toContain("yearWeek 40");
});

it("reports a chart it can't read as unchecked, never as a failed batch", async () => {
  const checks = [
    appWith({ ...readable, fetchData: { status: "failed" } }),
    appWith({ ...readable, getInsight: new Error("offline") }),
  ].map((app) => checkDraftedCharts(app, scope, ["chart"]));
  expect((await Promise.all(checks)).flat()).toEqual([
    { visualizationId: "chart", status: "unchecked" },
    { visualizationId: "chart", status: "unchecked" },
  ]);
});

it("answers within its budget when a chart's data never arrives", async () => {
  vi.useFakeTimers();
  try {
    const checks = checkDraftedCharts(
      appWith({ ...readable, fetchData: () => Promise.race([]) }),
      scope,
      ["chart", "next"],
    );
    await vi.runAllTimersAsync();
    expect(await checks).toEqual([
      { visualizationId: "chart", status: "unchecked" },
      { visualizationId: "next", status: "unchecked" },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("counts the marks a pivot adds on a dashboard", async () => {
  const PIVOT = "33333333-3333-4333-8333-333333333333";
  const fetchData = vi.fn(() => ({ status: "failed" }));
  await checkDraftedCharts(
    appWith({
      ...readable,
      getInsight: {
        ...readable.getInsight,
        selectedFields: [FIELD, PIVOT],
        reporting: { pivotFields: [PIVOT] },
      },
      fetchData,
    }),
    scope,
    ["chart"],
  );
  expect(fetchData).toHaveBeenCalledWith(
    expect.objectContaining({ presentation: { dimensions: [FIELD, PIVOT] } }),
  );
});

it("offers no date grouping where the chart can't take one", async () => {
  const [check] = await checkDraftedCharts(
    appWith({
      ...readable,
      getVisualization: {
        ...chart,
        encoding: { ...chart.encoding, color: chart.encoding.x },
      },
      measureFrameDensity: denseDates,
    }),
    scope,
    ["chart"],
  );
  expect(check).toMatchObject({ status: "too_dense" });
  expect(check?.dates).toBeUndefined();
  expect(check?.message).not.toContain("yearWeek");
});
