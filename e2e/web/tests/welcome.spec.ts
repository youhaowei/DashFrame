/**
 * First run: an empty project's welcome imports a file straight into Local
 * Files and opens the new table, without making a report first.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "../lib/test-fixtures";

const fixturesDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
);

test.describe("Welcome", () => {
  test("imports a chosen CSV and opens its table", async ({
    page,
    homePage,
  }) => {
    await homePage();

    await page
      .getByLabel("Choose a CSV or JSON file to import")
      .setInputFiles(path.join(fixturesDir, "sales_data.csv"));

    await expect(page).toHaveURL(/\/data-sources\/[^/?]+\?table=/, {
      timeout: 30_000,
    });
    await expect(page.getByText(/5 rows/).first()).toBeVisible({
      timeout: 30_000,
    });
  });
});
