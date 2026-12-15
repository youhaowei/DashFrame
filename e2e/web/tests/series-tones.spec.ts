import { addField, buildCountChart, expectNewChartTab } from "../lib/chart-tab";
import { mutate, queryAll } from "../lib/native-api";
import { test, expect } from "../lib/test-fixtures";
test("stacked ticks and wrapped legend fit the embedded tile", async ({
  page,
  homePage,
  uploadBuffer,
}) => {
  test.setTimeout(120000);
  const values = [
    "Claude Fable",
    "Claude Opus",
    "Claude Sonnet",
    "Claude Haiku",
    "Claude 其他",
    "GPT Astra",
    "GPT Sol",
    "GPT 其他",
    "Gemini Neon",
    "Gemini Carbon",
    "Gemini 其他",
  ];
  const colors = [
    "tone-2-1",
    "tone-2-2",
    "tone-2-3",
    "tone-2-4",
    "soft-2",
    "tone-3-1",
    "tone-3-2",
    "tone-3-4",
    "tone-1-1",
    "tone-1-2",
    "tone-1-4",
  ];
  const rows = ["Period,model_tier"];
  for (let day = 1; day <= 10; day++)
    values.forEach((name, i) => {
      for (let n = 0; n < 105 + ((i * 73 + day * 31) % 170) + day * 10; n++)
        rows.push("Dec " + String(day).padStart(2, "0") + "," + name);
    });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await homePage();
  await uploadBuffer("model_runs.csv", rows.join("\n"), "text/csv");
  await expectNewChartTab(page, "model_runs");
  await buildCountChart(page, "Period");
  await addField(page, "model_tier");
  const [v] = await queryAll<{ id: string; encoding: object }>(
    "listVisualizations",
    {},
  );
  const [t] = await queryAll<{ fields: { id: string; name: string }[] }>(
    "listDataTables",
    {},
  );
  const [d] = await queryAll<{ id: string; items: { id: string }[] }>(
    "listDashboards",
    {},
  );
  const encoding = {
    ...v!.encoding,
    color: "field:" + t!.fields.find((f) => f.name === "model_tier")!.id,
    seriesColors: values.map((value, i) => ({ value, color: colors[i] })),
  };
  await mutate("commitBatch", {
    commands: [
      {
        path: "updateDashboardItemCmd",
        args: {
          dashboardId: d!.id,
          itemId: d!.items[0]!.id,
          updates: { width: 12, height: 4 },
        },
      },
      { path: "setChartEncoding", args: { id: v!.id, encoding } },
      { path: "renameNode", args: { id: v!.id, name: "模型用量（按模型）" } },
    ],
  });
  const sel = page.getByLabel("Color for Claude Fable");
  await expect(sel).toHaveValue("tone-2-1");
  if (process.env.TONE_SCREENSHOTS) {
    await expect(
      page
        .locator(
          '.dashframe-chart [aria-label="bar"] [fill="var(--dashframe-tone-2-1)"]',
        )
        .first(),
    ).toBeVisible();
    await sel.focus();
    await page.screenshot({
      path: `${process.env.TONE_SCREENSHOTS}/tones-panel.png`,
    });
  }
  for (const colorScheme of ["light", "dark"] as const)
    for (const width of [1440, 390]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/embed/dashboards/" + d!.id);
      const chart = page.locator(".dashframe-chart:has(> svg)");
      const legend = chart.locator(".legend");
      await expect(legend.locator("span")).toHaveCount(values.length);
      await expect(chart.getByText("2,000", { exact: true })).toBeVisible();
      await expect
        .poll(() =>
          chart.evaluate((el) => {
            const svg = el
              .querySelector(":scope > svg")
              ?.getBoundingClientRect();
            const ticks = el.querySelectorAll(
              '[aria-label="y-axis tick label"] text',
            );
            const key = el.querySelector<HTMLElement>(".legend");
            // Growing the grid replaces the chart. Wait for the resized render.
            if (!svg || !key) return false;
            return (
              key.querySelectorAll("span").length === 11 &&
              (window.innerWidth > 390 ||
                (svg.height >= 160 &&
                  new Set(
                    Array.from(
                      key.querySelectorAll("span"),
                      (i) => i.getBoundingClientRect().top,
                    ),
                  ).size > 2)) &&
              ticks.length > 0 &&
              Array.from(ticks).every(
                (t) => t.getBoundingClientRect().left >= svg.left,
              ) &&
              key.scrollWidth <= key.clientWidth &&
              key.scrollHeight <= key.clientHeight &&
              el.scrollHeight <= el.clientHeight + 1
            );
          }),
        )
        .toBe(true);
      if (process.env.TONE_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.TONE_SCREENSHOTS}/tones-${width}-${colorScheme}.png`,
          animations: "disabled",
        });
    }
});
