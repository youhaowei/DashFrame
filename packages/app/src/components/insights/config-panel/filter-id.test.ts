import type { InsightFilter } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import {
  applyFilterSave,
  NEW_FILTER_ID,
  prepareFilterForSave,
  withFilterIds,
} from "./filter-id";
import type { FilterWithId } from "./FiltersSection";

describe("applyFilterSave with a stable persisted id", () => {
  it("routes the save to the correct predicate after a concurrent reorder", () => {
    // Open the editor for filter B (id uuid-b) when the list is [A, B, C].
    const original: InsightFilter[] = [
      { id: "uuid-a", field: "region", operator: "eq", value: "north" },
      { id: "uuid-b", field: "amount", operator: "gt", value: 100 },
      { id: "uuid-c", field: "status", operator: "eq", value: "open" },
    ];
    const beforeEdit = withFilterIds(original);
    const openedForEdit = beforeEdit[1]; // filter B
    expect(openedForEdit._id).toBe("uuid-b");

    // A subscription fires mid-edit and reorders the array to [C, B, A].
    const reordered: InsightFilter[] = [original[2], original[1], original[0]];
    const afterReorder = withFilterIds(reordered);

    // User saves an edit to B (value 100 → 200), carrying B's stable _id.
    const saved: FilterWithId = { ...openedForEdit, value: 200 };
    const result = applyFilterSave(afterReorder, saved);

    // The list length is unchanged — no duplicate appended.
    expect(result).toHaveLength(3);
    // B was updated in place (still at its reordered position), not duplicated.
    const updatedB = result.filter((f) => f._id === "uuid-b");
    expect(updatedB).toHaveLength(1);
    expect(updatedB[0].value).toBe(200);
    // A and C are untouched.
    expect(result.find((f) => f._id === "uuid-a")?.value).toBe("north");
    expect(result.find((f) => f._id === "uuid-c")?.value).toBe("open");
  });

  it("rejects an edit whose row was concurrently deleted", () => {
    const opened = withFilterIds([
      { id: "uuid-a", field: "region", operator: "eq", value: "north" },
    ])[0]!;
    const saved = prepareFilterForSave({ ...opened, value: "south" });

    expect(() => applyFilterSave([], saved)).toThrow(
      "Filter uuid-a no longer exists",
    );
  });
});

describe("prepareFilterForSave — distinct id per Add (data-loss guard)", () => {
  it("two consecutive Adds yield distinct ids — second does NOT overwrite first", () => {
    // Repro of the data-loss bug: FilterEditDialog is permanently mounted, so a
    // mount-scoped id would be reused. prepareFilterForSave generates per save,
    // so Add A then Add B produce two distinct filters.
    const ids = ["uuid-A", "uuid-B"];
    let i = 0;
    const gen = () => ids[i++];

    let list: FilterWithId[] = [];

    // Add filter A.
    const a = prepareFilterForSave(
      { _id: NEW_FILTER_ID, field: "amount", operator: "eq", value: 1 },
      gen,
    );
    list = applyFilterSave(list, a);

    // Re-derive client ids from the persisted list (as InsightConfigPanel does
    // after the array updates), then Add filter B from a fresh "new" draft.
    list = withFilterIds(list);
    const b = prepareFilterForSave(
      { _id: NEW_FILTER_ID, field: "region", operator: "eq", value: "north" },
      gen,
    );
    list = applyFilterSave(list, b);

    // BOTH filters persist, with distinct ids — no overwrite.
    expect(list).toHaveLength(2);
    expect(list.map((f) => f.id).sort()).toEqual(["uuid-A", "uuid-B"]);
    expect(list.find((f) => f.id === "uuid-A")?.value).toBe(1);
    expect(list.find((f) => f.id === "uuid-B")?.value).toBe("north");
  });

  it("gives byte-identical legacy predicates distinct identities", () => {
    // Two rows can hold the same field/operator/value and still be separate
    // entries. A purely content-derived identity would collapse them, and both
    // `applyFilterSave` (map) and the panel's remove (filter) act on EVERY
    // `_id` match — so editing one would edit both, and removing one would
    // remove both. React would also see duplicate keys.
    const same = { field: "amount", operator: "eq" as const, value: 1 };
    const hydrated = withFilterIds([same, same]);

    expect(hydrated).toHaveLength(2);
    expect(hydrated[0]!._id).not.toBe(hydrated[1]!._id);

    // The ids keep rendering/removal distinct, but an edit is rejected while
    // they remain ordinal-derived: after a concurrent reorder there is no
    // persisted fact that could identify which byte-identical row moved.
    expect(() =>
      applyFilterSave(
        hydrated,
        prepareFilterForSave({ ...hydrated[0]!, value: 2 }),
      ),
    ).toThrow(/legacy duplicate.*ambiguous/i);

    // Removing the second — the panel's `_id` filter — must leave the first.
    const removed = hydrated.filter((f) => f._id !== hydrated[1]!._id);
    expect(removed).toHaveLength(1);
    expect(removed[0]!._id).toBe(hydrated[0]!._id);

    // And the occurrence suffix is stable across a refetch, so a save opened
    // from one hydration still merges into the next.
    expect(withFilterIds([same, same]).map((f) => f._id)).toEqual(
      hydrated.map((f) => f._id),
    );
  });

  it("treats an empty stored id as absent rather than throwing", () => {
    // `""` is not nullish, so it slips past a `??` fallback and then fails the
    // emptiness check in `deriveFilterId` — a throw during render. The server
    // rejects such values on write but cannot repair an already-stored row.
    const stored = [
      { id: "", field: "amount", operator: "eq" as const, value: 1 },
    ];

    const hydrated = withFilterIds(stored);
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]!._id).toBeTruthy();
    expect(hydrated[0]!.id).toBe(hydrated[0]!._id);

    // Saving promotes the derived identity, so the row stops being broken.
    const saved = prepareFilterForSave({ ...hydrated[0]!, value: 2 });
    expect(saved.id).toBe(hydrated[0]!._id);
    expect(applyFilterSave(hydrated, saved)).toHaveLength(1);
  });

  it("keeps legacy identities stable when the stored order changes", () => {
    // A concurrent update can reorder the array. Identity must follow the
    // predicate, not its index, or the edit misroutes to its neighbour.
    const a = { field: "amount", operator: "eq" as const, value: 1 };
    const b = { field: "region", operator: "eq" as const, value: "north" };

    const opened = withFilterIds([a, b])[0]!;
    const reordered = withFilterIds([b, a]);

    const merged = applyFilterSave(
      reordered,
      prepareFilterForSave({ ...opened, value: 2 }),
    );

    expect(merged).toHaveLength(2);
    expect(merged.find((f) => f.field === "amount")?.value).toBe(2);
    expect(merged.find((f) => f.field === "region")?.value).toBe("north");
  });
});
