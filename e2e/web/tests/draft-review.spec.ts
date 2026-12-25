import { expect, test } from "../lib/test-fixtures";
import { mutate, queryAll } from "../lib/native-api";

/** Every seeded draft starts by creating this source, which titles its tab. */
const DRAFT_TITLE = 'Create data source "Review source"';

interface SeededDraft {
  draftId: string;
  sourceId: string;
  insightId: string;
}

/**
 * An API-drafted batch: three commands that create nodes, one dashboard the
 * reviewer is expected to remove, and — unless `lateBound` is turned off — a
 * filter carrying an unbound placeholder, which blocks publish.
 * Pass `{ lateBound: false }` when the test needs a draft that can publish
 * as-is.
 */
async function seedDraft({
  lateBound = true,
}: { lateBound?: boolean } = {}): Promise<SeededDraft> {
  const sourceId = crypto.randomUUID();
  const tableId = crypto.randomUUID();
  const insightId = crypto.randomUUID();
  const dashboardId = crypto.randomUUID();
  const commands = [
    {
      path: "createDataSource",
      args: {
        id: sourceId,
        type: "csv",
        name: "Review source",
        createdBy: { kind: "agent" },
      },
    },
    {
      path: "createDataTable",
      args: {
        id: tableId,
        dataSourceId: sourceId,
        name: "Review table",
        table: "review.csv",
      },
    },
    {
      path: "createInsightCmd",
      args: {
        id: insightId,
        name: "Review insight",
        source: { sourceType: "dataTable", sourceId: tableId },
      },
    },
    ...(lateBound
      ? [
          {
            path: "setInsightFilter",
            args: {
              id: insightId,
              filters: [
                {
                  field: "region",
                  operator: "eq",
                  value: {
                    kind: "lateBound",
                    ref: { type: "placeholder", prompt: "Region" },
                  },
                },
              ],
            },
          },
        ]
      : []),
    {
      path: "createDashboardCmd",
      args: { id: dashboardId, name: "Remove me" },
    },
  ];

  const drafted = await mutate<{ draftId: string }>("draftBatch", { commands });
  return { draftId: drafted.draftId, sourceId, insightId };
}

test.describe("draft review", () => {
  test("an API draft never touches canonical until the reviewer publishes it", async ({
    page,
    workerBaseURL,
  }) => {
    const { draftId, sourceId, insightId } = await seedDraft();

    expect(await queryAll<unknown>("listDataSources", {})).toHaveLength(0);
    expect(await queryAll<unknown>("listInsights", {})).toHaveLength(0);

    // The only draft opens on its own; its link names it.
    await page.goto(`${workerBaseURL}/drafts`);
    await expect(
      page.getByRole("heading", { level: 1, name: DRAFT_TITLE }),
    ).toBeVisible();
    await page.goto(`${workerBaseURL}/drafts/${draftId}`);
    await expect(page.getByRole("tab", { name: DRAFT_TITLE })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      page.getByText("Review source", { exact: true }),
    ).toBeVisible();
    // The new insight's row names this table too, so look for the table's row.
    await expect(
      page.getByRole("button", { name: /^Review table Table/ }),
    ).toBeVisible();
    await expect(
      page.getByText("Review insight", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Remove me", { exact: true })).toBeVisible();
    await expect(
      page.getByText("1 value still needs to be filled in before publishing."),
    ).toBeVisible();

    // Fix in place: bind the placeholder, then drop the unwanted dashboard.
    const valueInput = page.getByRole("textbox", { name: /Value.*Region/ });
    await valueInput.fill("EMEA");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(
      page.getByText("1 value still needs to be filled in before publishing."),
    ).not.toBeVisible();

    // The dashboard's change opens in the inspector, which removes it.
    await page.getByRole("button", { name: /^Remove me/ }).click();
    const dashboardStep = page.getByRole("listitem", {
      name: 'Create dashboard "Remove me"',
    });
    await dashboardStep.getByRole("button", { name: "Remove" }).click();
    await expect(
      dashboardStep.getByText("Remove this change from the draft?"),
    ).toBeVisible();
    await dashboardStep.getByRole("button", { name: "Remove change" }).click();
    await expect(page.getByText("3 changes", { exact: true })).toBeVisible();
    await expect(page.getByText("4 steps", { exact: true })).toBeVisible();

    // Still nothing in canonical — revision is not publication.
    expect(await queryAll<unknown>("listDataSources", {})).toHaveLength(0);
    expect(await queryAll<unknown>("listInsights", {})).toHaveLength(0);

    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${workerBaseURL}/dashboards/?$`));

    const sources = await queryAll<{ id: string }>("listDataSources", {});
    const insights = await queryAll<{
      id: string;
      filters: Array<{ value: { kind: string; v: unknown } }>;
    }>("listInsights", {});
    expect(sources.map((source) => source.id)).toContain(sourceId);
    expect(
      insights.find((insight) => insight.id === insightId)?.filters,
    ).toMatchObject([{ value: { kind: "value", v: "EMEA" } }]);

    await page.goto(`${workerBaseURL}/drafts`);
    await expect(
      page.getByText("No changes waiting for review", { exact: true }),
    ).toBeVisible();
  });

  test("the inbox and nav badge react to a new API draft without a reload", async ({
    page,
    workerBaseURL,
  }) => {
    await page.goto(`${workerBaseURL}/drafts`);
    await expect(
      page.getByText("No changes waiting for review", { exact: true }),
    ).toBeVisible();

    // The list query is already mounted. An external service mutation must
    // invalidate it over the live subscription — no navigation, no reload.
    await seedDraft();

    await expect(page.getByRole("link", { name: /Drafts 1/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: DRAFT_TITLE })).toBeVisible();
  });

  test("a lifecycle exit elsewhere clears the inbox without a reload", async ({
    page,
    workerBaseURL,
  }) => {
    // Observe lifecycle mutations from an already-mounted native subscription.
    // No reload or explicit query invalidation may be needed in this tab.
    const publishable = await seedDraft({ lateBound: false });
    const discardable = await seedDraft({ lateBound: false });

    await page.goto(`${workerBaseURL}/drafts`);
    await expect(page.getByRole("tab", { name: DRAFT_TITLE })).toHaveCount(2);
    await expect(page.getByLabel("2 drafts waiting for review")).toBeVisible();

    await mutate("publishDraft", { draftId: publishable.draftId });
    await expect(page.getByLabel("1 draft waiting for review")).toBeVisible();

    await mutate("discardDraft", { draftId: discardable.draftId });
    await expect(
      page.getByText("No changes waiting for review", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel(/waiting for review/)).toHaveCount(0);
  });
});
