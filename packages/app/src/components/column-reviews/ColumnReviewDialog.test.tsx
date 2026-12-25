import { nativeQueryMocks } from "@/test/native-query-fixture";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const { state, commitBatch } = vi.hoisted(() => ({
  state: { reviews: [] as unknown[] },
  commitBatch: vi.fn(),
}));
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks(() => ({ data: state.reviews })),
  useMutation: () => commitBatch,
}));
vi.mock("@/hooks/useDataFrameData", () => ({
  useDataFrameData: () => ({
    isLoading: false,
    data: {
      columns: [],
      rows: [{ region: "North", contact: "a@example.com", note: "x" }],
    },
  }),
}));

import { ColumnReviewDialog } from "./ColumnReviewDialog";
import { useColumnReviewDialog } from "./column-reviews";

const field = (name: string) => ({
  id: `field-${name}`,
  tableId: "orders",
  name,
  columnName: name,
  type: "string",
});
const review = (...names: string[]) => ({
  tableId: "orders",
  tableName: "Orders",
  dataFrameId: "frame",
  fields: names.map(field),
  requests: [{ requestId: "r", reason: "Sales by region", fieldIds: [] }],
});

beforeEach(() => {
  commitBatch.mockReset().mockResolvedValue({ results: [] });
  useColumnReviewDialog.setState({ open: false, tableId: undefined });
});

it("answers only the columns on screen, with likely sensitive and unsampled ones held back", async () => {
  const user = userEvent.setup();
  state.reviews = [review("region", "contact", "remarks")];
  const view = render(<ColumnReviewDialog />);
  act(() => useColumnReviewDialog.getState().review());
  expect(screen.getByText("Sales by region")).toBeTruthy();

  // Another column asked for while the dialog is open was never seen.
  state.reviews = [review("region", "contact", "remarks", "note")];
  view.rerender(<ColumnReviewDialog />);
  await user.click(screen.getByRole("button", { name: "Allow 1 column" }));

  await waitFor(() => expect(commitBatch).toHaveBeenCalledTimes(1));
  expect(
    commitBatch.mock.calls[0]![0].commands.map(
      ({ args }: { args: Record<string, never> }) => [
        args.fieldId,
        (args.updates as { sensitivity: string }).sensitivity,
        args.onlyIfSensitivity,
      ],
    ),
  ).toEqual([
    ["field-region", "cleared", "unclassified"],
    ["field-contact", "sensitive", "unclassified"],
    // No values were available to check.
    ["field-remarks", "sensitive", "unclassified"],
  ]);

  // Once nothing waits it stays closed, also when a later request arrives.
  state.reviews = [];
  view.rerender(<ColumnReviewDialog />);
  state.reviews = [review("note")];
  view.rerender(<ColumnReviewDialog />);
  expect(screen.queryByRole("dialog")).toBeNull();
});
