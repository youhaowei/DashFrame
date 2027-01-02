/**
 * A file that cannot be imported says why, and the next file can still be
 * chosen.
 */
import { expect, test } from "../lib/test-fixtures";

test.describe("Error Handling", () => {
  test("says why an empty, invalid or unsupported file was not imported", async ({
    page,
    homePage,
    uploadBuffer,
  }) => {
    await homePage();

    await uploadBuffer("empty.csv", "", "text/csv");
    await expect(page.getByText(/empty|no data/i)).toBeVisible({
      timeout: 10_000,
    });

    await uploadBuffer(
      "invalid.json",
      "{invalid json syntax}",
      "application/json",
    );
    await expect(page.getByText(/file isn.t valid JSON/)).toBeVisible({
      timeout: 10_000,
    });

    await uploadBuffer("document.txt", "This is plain text", "text/plain");
    await expect(page.getByText(/unsupported|not supported/i)).toBeVisible({
      timeout: 10_000,
    });
  });
});
