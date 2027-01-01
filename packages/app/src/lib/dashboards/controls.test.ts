/**
 * Tests for dashboard controls — broadcast logic and transient state.
 *
 * Named contracts:
 * - A control bound to N cells broadcasts its value → those cells' effective params reflect it.
 * - Binding is opt-in: an unbound cell is NOT affected.
 * - defaultValue applies on load (computeItemOverrides with no transient).
 * - Bound control value (binding = delegation): wins over the cell's own pinned value.
 * - Viewer-transient: a viewer's turn wins over the saved default, and setting it returns a new map.
 */

import type { DashboardControl, DashboardItem, UUID } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import { computeItemOverrides } from "./controls";

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

function makeItem(
  id: UUID,
  overrides?: DashboardItem["overrides"],
): DashboardItem {
  return {
    id,
    type: "visualization",
    visualizationId: `viz-${id}` as UUID,
    x: 0,
    y: 0,
    width: 4,
    height: 4,
    overrides,
  };
}

function makeControl(
  field: string,
  boundInstances: UUID[],
  defaultValue?: unknown,
  id: UUID = `ctrl-${field}` as UUID,
): DashboardControl {
  return {
    id,
    field,
    boundInstances,
    defaultValue,
  };
}

// ---------------------------------------------------------------------------
// computeItemOverrides — broadcast
// ---------------------------------------------------------------------------

describe("computeItemOverrides — broadcast to bound cells", () => {
  const ITEM_A = "item-a" as UUID;
  const ITEM_C = "item-c" as UUID;

  it("binding is opt-in: eligible-but-unbound cell is NOT affected", () => {
    const control = makeControl("region", [ITEM_A], "APAC");
    const itemC = makeItem(ITEM_C); // not in boundInstances

    const ov = computeItemOverrides(itemC, [control]);

    // Returns the item's own overrides (undefined), no control injection.
    expect(ov).toBeUndefined();
  });

  it("blank bound control WIDENS a field the cell had pinned (emits cleared override)", () => {
    // Codex thread: a blank control must clear the field, not silently inherit
    // the cell's own pinned predicate.  The cell pins region=US; the control is
    // bound to region but blank → the effective override must DROP the pin and
    // emit a `cleared` entry so resolveDashboardRuntime widens region.
    const control = makeControl("region", [ITEM_A], undefined);
    const item = makeItem(ITEM_A, {
      filters: [{ field: "region", operator: "eq", value: "US" }],
    });

    const ov = computeItemOverrides(item, [control]);

    // The pinned region=US is gone; a cleared override for region is present.
    const regionFilters = (ov?.filters ?? []).filter(
      (f) => f.field === "region",
    );
    expect(regionFilters).toHaveLength(1);
    expect(regionFilters[0]).toEqual(
      expect.objectContaining({ field: "region", cleared: true }),
    );
    // No concrete value remains for region.
    expect(regionFilters.some((f) => !f.cleared)).toBe(false);
  });

  it("blank bound control preserves the cell's saved sorts/limit", () => {
    const control = makeControl("region", [ITEM_A], undefined);
    const item = makeItem(ITEM_A, {
      sorts: [{ field: "sales", direction: "desc" }],
      limit: 10,
    });

    const ov = computeItemOverrides(item, [control]);

    expect(ov?.sorts).toEqual([{ field: "sales", direction: "desc" }]);
    expect(ov?.limit).toBe(10);
  });

  it("multiple controls on the same item each inject their own field filter", () => {
    const regionCtrl = makeControl("region", [ITEM_A], "APAC");
    const monthCtrl = makeControl("month", [ITEM_A], "2024-01");
    const item = makeItem(ITEM_A);

    const ov = computeItemOverrides(item, [regionCtrl, monthCtrl]);

    expect(ov?.filters).toContainEqual(
      expect.objectContaining({ field: "region", value: "APAC" }),
    );
    expect(ov?.filters).toContainEqual(
      expect.objectContaining({ field: "month", value: "2024-01" }),
    );
  });
});

// ---------------------------------------------------------------------------
// Bound field wins over cell's pinned value (binding = delegation)
// ---------------------------------------------------------------------------

describe("override coalesce §6: bound control value wins over cell pinned value", () => {
  const ITEM_A = "item-a" as UUID;

  it("non-overlapping pinned filters for other fields are preserved", () => {
    const control = makeControl("region", [ITEM_A], "APAC");
    const item = makeItem(ITEM_A, {
      filters: [
        { field: "region", operator: "eq", value: "US" },
        { field: "channel", operator: "eq", value: "online" },
      ],
    });

    const ov = computeItemOverrides(item, [control]);

    // channel filter preserved; region overridden
    expect(ov?.filters).toContainEqual(
      expect.objectContaining({ field: "channel", value: "online" }),
    );
    expect(ov?.filters).toContainEqual(
      expect.objectContaining({ field: "region", value: "APAC" }),
    );
    expect(
      (ov?.filters ?? []).filter((f) => f.field === "region"),
    ).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Viewer-transient: turning a control does NOT mutate saved control
// ---------------------------------------------------------------------------

describe("viewer-transient: control turn does not mutate saved dashboard", () => {
  const ITEM_A = "item-a" as UUID;

  it("transient value overrides saved defaultValue in computeItemOverrides", () => {
    const control = makeControl(
      "region",
      [ITEM_A],
      "EU",
      "ctrl-region" as UUID,
    );
    const item = makeItem(ITEM_A);
    const transient = new Map<string, unknown>([["ctrl-region", "APAC"]]);

    const ov = computeItemOverrides(item, [control], transient);

    // Viewer's transient "APAC" wins over saved "EU"
    const regionFilters = (ov?.filters ?? []).filter(
      (f) => f.field === "region",
    );
    expect(regionFilters).toHaveLength(1);
    expect(regionFilters[0]!.value).toBe("APAC");
    // The report's saved default is left as it was.
    expect(control.defaultValue).toBe("EU");
  });
});
