import { describe, expect, it } from "vite-plus/test";
import { undoImpact, type UndoReview } from "./publish-copy";

type Effect = UndoReview["effects"][number];
const effect = (over: Partial<Effect>): Effect => ({
  kind: "visualization",
  id: "c",
  name: "Revenue",
  effect: "revert",
  editedSince: false,
  overwrites: [],
  losesData: false,
  ...over,
});
const review = (over: Partial<UndoReview>): UndoReview => ({
  publicationId: "p",
  signature: "s",
  blocked: null,
  effects: [effect({})],
  alsoAffected: [],
  ...over,
});

// An empty impact is what lets one click undo without asking.
describe("undoImpact", () => {
  it.each<[string, Partial<UndoReview>, string[]]>([
    ["is empty when nobody has edited since", {}, []],
    [
      "names the edits that go",
      {
        effects: [
          effect({
            editedSince: true,
            overwrites: ["name", "tiles", "controls"],
          }),
        ],
      },
      [
        "Chart “Revenue” was edited after this publish. Those edits to its name, tiles and controls will be lost.",
      ],
    ],
    [
      "still speaks up when later edits stay",
      { effects: [effect({ editedSince: true })] },
      ["Chart “Revenue” was edited after this publish. Those edits stay."],
    ],
    [
      "says once that a table goes with its data",
      {
        alsoAffected: [
          {
            kind: "dataTable",
            id: "t",
            name: "Orders",
            effect: "remove",
            losesData: true,
          },
        ],
      },
      [
        "Table “Orders” will be deleted along with its data. This can't be put back.",
      ],
    ],
  ])("%s", (_name, over, expected) => {
    expect(undoImpact(review(over))).toEqual(expected);
  });
});
