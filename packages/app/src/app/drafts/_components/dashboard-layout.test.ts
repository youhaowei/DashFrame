import type { PreviewDirectNode } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { proposedLayout } from "./dashboard-layout";

const tile = (id: string, x: number, extra: object = {}) => ({
  id,
  type: "markdown",
  content: id,
  x,
  y: 0,
  width: 4,
  height: 2,
  ...extra,
});

const NODE: PreviewDirectNode = {
  nodeId: "11111111-1111-4111-8111-111111111111",
  kind: "dashboard",
  name: "Weekly sales",
  change: "update",
  intent: [],
  before: { layout: [tile("kept", 0), tile("moved", 4), tile("edited", 8)] },
  proposedDefinition: {
    items: [
      tile("kept", 0),
      tile("moved", 5),
      tile("edited", 8, { content: "new text" }),
      tile("added", 0),
    ],
  },
};

describe("proposedLayout", () => {
  it("marks what the draft adds, moves and edits, and nothing else", () => {
    expect(
      proposedLayout(NODE)?.map(({ item, mark }) => [item.id, mark]),
    ).toEqual([
      ["kept", null],
      ["moved", "Moved"],
      ["edited", "Changed"],
      ["added", "New"],
    ]);
  });
});
