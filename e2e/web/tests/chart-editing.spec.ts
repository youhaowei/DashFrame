/**
 * Chart Editing Tests
 *
 * A chart on a report is edited in its own tab of that report: changing its
 * type edits the saved chart in place.
 */
import { buildCountChart, expectNewChartTab } from "../lib/chart-tab";
import { mutate, queryAll } from "../lib/native-api";
import { expect, test } from "../lib/test-fixtures";

const CHART_TAB = "Count by Product";

test.describe("Chart Editing", () => {
  test.beforeEach(async ({ page, homePage, uploadFile }) => {
    // Setup: a report holding one chart, open in its tab.
    await homePage();
    await uploadFile("sales_data.csv");
    await expectNewChartTab(page, "sales_data");
    await buildCountChart(page, "Product");
  });

  test("a two-row table keeps detail reachable under comparison totals and expands in an embed", async ({
    page,
  }) => {
    const [report] = await queryAll<{ id: string; items: { id: string }[] }>(
      "listDashboards",
      {},
    );
    const [insight] = await queryAll<{ id: string }>("listInsights", {});
    const [source] = await queryAll<{ fields: { id: string; name: string }[] }>(
      "listDataTables",
      {},
    );
    const tile = (height: number) => ({
      path: "updateDashboardItemCmd",
      args: {
        dashboardId: report!.id,
        itemId: report!.items[0]!.id,
        updates: { view: "table", width: 12, height },
      },
    });
    const path = "/dashboards/" + report!.id;
    await mutate("commitBatch", { commands: [tile(6)] });
    await page.goto(path);
    const table = page.locator("[data-table-detail] > div");
    await expect(page.getByText("Laptop", { exact: true })).toBeVisible();
    // A short table should end at the last row instead of filling the card.
    await expect
      .poll(() =>
        table.evaluate(
          (node) => node.clientHeight - node.parentElement!.clientHeight,
        ),
      )
      .toBeLessThan(-100);

    await mutate("commitBatch", {
      commands: [
        tile(2),
        {
          path: "setInsightReporting",
          args: {
            id: insight!.id,
            reporting: {
              totals: true,
              comparison: "previous_period",
              dateRange: {
                fieldId: source!.fields.find((field) => field.name === "Date")!
                  .id,
                range: {
                  type: "absolute",
                  start: "2023-01-03T00:00:00.000Z",
                  end: "2023-01-06T00:00:00.000Z",
                },
              },
            },
          },
        },
      ],
    });
    const summary = page.getByLabel("Totals", { exact: true });
    await expect(summary.getByText(/Previous:/)).toBeVisible();
    const total = page.getByText("Total", { exact: true });
    await total.scrollIntoViewIfNeeded();
    await expect(total).toBeInViewport();
    await expect
      .poll(() => table.evaluate((node) => node.offsetHeight))
      .toBeGreaterThanOrEqual(160);

    await page.goto("/embed" + path);
    await expect(summary.getByText(/Previous:/)).toBeVisible();
    await expect(total).toBeInViewport();
    // The measured embed root must contain the summary and detail together.
    await expect
      .poll(() =>
        summary.evaluate((node) => {
          const content = node.closest("main")!.firstElementChild!;
          const detail = content.querySelector("[data-table-detail]")!;
          return (
            content.getBoundingClientRect().bottom -
              node.getBoundingClientRect().bottom >=
              160 &&
            detail.getBoundingClientRect().bottom <=
              content.getBoundingClientRect().bottom
          );
        }),
      )
      .toBe(true);
  });

  test("can switch between chart types", async ({ page, waitForChart }) => {
    await waitForChart();

    // The chart is category + metric, so only chart types compatible with
    // that result are offered. Switching bar orientation exercises the
    // persisted type and encoding swap in both directions.
    for (const chartType of ["Horizontal bar", "Bar"]) {
      const tile = page.getByRole("button", { name: chartType, exact: true });
      await tile.click();
      await expect(tile).toHaveAttribute("aria-pressed", "true");
      await waitForChart();
    }

    // Editing in place kept one saved chart.
    await expect
      .poll(
        async () => (await queryAll<unknown>("listVisualizations", {})).length,
      )
      .toBe(1);
  });

  test("deleting the chart takes its tile off the report and its unused insight with it", async ({
    page,
    waitForChart,
  }) => {
    await waitForChart();
    const tiles = async () =>
      (await queryAll<{ items: unknown[] }>("listDashboards", {})).flatMap(
        (report) => report.items,
      );
    await expect.poll(async () => (await tiles()).length).toBe(1);

    await page.getByRole("button", { name: "More chart actions" }).click();
    await page.getByRole("menuitem", { name: /Delete chart/ }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();

    await expect
      .poll(
        async () => (await queryAll<unknown>("listVisualizations", {})).length,
      )
      .toBe(0);
    // The client asked only for the chart and its insight; the server took
    // the tile off the report in the same commit.
    expect(await tiles()).toEqual([]);
    expect(await queryAll<unknown>("listInsights", {})).toEqual([]);
  });

  test("keeps the chart's tab and its edits across a reload", async ({
    page,
    waitForChart,
  }) => {
    await waitForChart();
    const horizontal = page.getByRole("button", {
      name: "Horizontal bar",
      exact: true,
    });
    await horizontal.click();
    await expect(horizontal).toHaveAttribute("aria-pressed", "true");

    // The report's tab and the chart's tab both survive a reload; the URL
    // names the one that is active.
    await page
      .getByRole("tab", { name: "Untitled dashboard", exact: true })
      .click();
    await page.reload();
    const chartTab = page.getByRole("tab", { name: CHART_TAB, exact: true });
    await expect(chartTab).toBeVisible({ timeout: 15_000 });
    await chartTab.click();
    await expect(page).toHaveURL(/\?chart=/);

    await expect(
      page.getByRole("button", { name: "Horizontal bar", exact: true }),
    ).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });
    await waitForChart();
  });
});
