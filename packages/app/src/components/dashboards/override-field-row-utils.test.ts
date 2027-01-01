/**
 * Tests for override-field-row-utils.ts
 *
 * Contracts tested:
 *
 * STATE RESOLUTION — given (item.overrides, controls, fieldName), derive the 4-state machine:
 * 1. inherit: no cell override, no bound control.
 * 2. pinned: cell override entry with a value (non-cleared), no bound control.
 * 3. cleared: cell override entry with `cleared: true`, no bound control.
 * 4. bound: a control with `control.field === fieldName` lists `item.id` in boundInstances.
 *
 * TRANSITION PAYLOADS — given a state + action, assert the written overrides bag:
 * 6. clear: replaces the field's entry with a cleared one, under the declared filter id.
 *
 * SORT ROW — a tile sort override holds one key:
 * 11. sortKeyToPin: Pin saves one key, by a reference the field select shows.
 * 12. formatSortKeys: names every key in priority order.
 * 13. buildSortFieldOptions: every stored reference form maps to one option;
 *     only what the Insight's viewer sort allows is offered.
 *
 * BADGE — hasOverrides truth table.
 * 10. hasOverrides: true on non-empty filters/sorts/limit, false otherwise.
 *
 * OFFER — which rows a tile gets, from what its Insight declares for viewers:
 * 14. overrideOffer: editable when declared, reset-only for an undeclared
 *     override the tile already holds, hidden otherwise.
 * 15. resolveFilterRow: the declared filter a field row edits, resolved for a
 *     held override as the tile runtime resolves it.
 * 17. controlCanDrive: whether a dashboard control can be bound to a row.
 * 16. clampLimit: a limit inside the range the Insight offers.
 */

import type { InsightFilter, InsightFilterOverride } from "@dashframe/types";
import { describe, expect, it } from "vite-plus/test";
import {
  buildSortFieldOptions,
  controlCanDrive,
  resolveFilterRow,
  sortKeyToPin,
} from "./override-field-row-utils";

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

function filter(
  field: string,
  extra?: Partial<InsightFilterOverride>,
): InsightFilterOverride {
  return { field, operator: "eq", value: "v1", ...extra };
}

const FIELD = "created_at";
const OTHER_FIELD = "status";

// ---------------------------------------------------------------------------
// Sort row
// ---------------------------------------------------------------------------

const fieldId = "11111111-1111-4111-8111-111111111111";
const fieldAlias = "field_11111111_1111_4111_8111_111111111111";
const metricId = "22222222-2222-4222-8222-222222222222";
const metricAlias = "metric_22222222_2222_4222_8222_222222222222";

describe("sortKeyToPin — what Pin saves", () => {
  const fields = buildSortFieldOptions(
    [{ id: fieldId, name: "Region", columnName: "region" }],
    [{ id: metricId, name: "Revenue" }],
  );

  it("11d. saves only the first key of a multi-key Insight sort, without its pivot cell", () => {
    expect(
      sortKeyToPin(
        [
          {
            field: metricAlias,
            direction: "desc",
            pivotValues: [{ fieldId, value: "Web" }],
          },
          { field: fieldAlias, direction: "asc" },
        ],
        fields,
      ),
    ).toEqual({ field: metricId, direction: "desc" });
  });
});

describe("buildSortFieldOptions", () => {
  it("13d. keeps joined fields that share a column name apart, and names the shared name by the field the tile sorts by", () => {
    const joined = [
      { id: fieldId, name: "id", columnName: "id", displayName: "orders.id" },
      { id: metricId, name: "id", columnName: "id", displayName: "users.id" },
    ];
    const { options, byReference } = buildSortFieldOptions(joined, []);
    expect(options.map((option) => option.label)).toEqual([
      "orders.id",
      "users.id",
    ]);
    expect(byReference.get("id")?.label).toBe("orders.id");
    expect(byReference.get(metricId)?.label).toBe("users.id");
    // The tile takes the first allowed field the name names.
    expect(
      buildSortFieldOptions(joined, [], [metricId]).byReference.get("id")
        ?.label,
    ).toBe("users.id");
  });

  it("13f. offers only what the Insight's viewer sort allows, and still names the rest", () => {
    const { options, byReference } = buildSortFieldOptions(
      [{ id: fieldId, name: "Region", columnName: "region" }],
      [{ id: metricId, name: "Revenue" }],
      [fieldId],
    );
    expect(options).toEqual([{ value: fieldId, label: "Region" }]);
    expect(byReference.get(metricAlias)?.label).toBe("Revenue");
    // Allowed but unable to run, as a pivoted metric with no pivot-cell sort.
    expect(
      buildSortFieldOptions(
        [{ id: fieldId, name: "Region", columnName: "region" }],
        [{ id: metricId, name: "Revenue" }],
        [fieldId, metricId],
        (id) => id !== metricId,
      ).options,
    ).toEqual(options);
  });
});

describe("resolveFilterRow — the declared filter a row edits", () => {
  const fieldId = "20000000-0000-4000-8000-000000000001";
  const alias = "field_20000000_0000_4000_8000_000000000001";
  // Two saved filters on one field, as a range has.
  const range = [
    { id: "filter-1", field: FIELD, operator: "gte" as const, value: 10 },
    { id: "filter-2", field: FIELD, operator: "lte" as const, value: 20 },
  ];
  const minimum = { key: "minimum", filterId: "filter-1", label: "Minimum" };
  const maximum = {
    key: "maximum",
    filterId: "filter-2",
    label: "Maximum",
    allowClear: true,
  };
  type Runtime = NonNullable<
    Parameters<typeof resolveFilterRow>[2]["runtimeControls"]
  >["filters"];
  const row = (
    held: InsightFilterOverride | undefined,
    filters: InsightFilter[],
    runtime: Runtime,
    fields?: Parameters<typeof resolveFilterRow>[3],
  ) =>
    resolveFilterRow(
      FIELD,
      held,
      { filters, runtimeControls: { filters: runtime } },
      fields,
    );

  it.each([
    {
      name: "two declarations target the same field",
      runtime: [minimum, maximum],
    },
    {
      name: "the declaration references a missing predicate",
      runtime: [{ key: "missing", filterId: "missing", label: "Missing" }],
    },
  ])("15c. does not guess, with nothing held, when $name", ({ runtime }) => {
    expect(row(undefined, range, runtime)).toBeUndefined();
  });

  it("15d. takes the declaration a held override runs through when a field has two", () => {
    const both = [minimum, maximum];
    // By the saved filter's id, whatever operator the override carries.
    expect(
      row(
        filter(FIELD, { id: "filter-2", operator: "eq", value: 15 }),
        range,
        both,
      ),
    ).toEqual({ declaration: maximum, filter: range[1] });
    // Without an id, by the operator, as the tile runtime does.
    expect(
      row(filter(FIELD, { operator: "gte", value: 15 }), range, both),
    ).toEqual({
      declaration: minimum,
      filter: range[0],
    });
    // An equality matches neither bound, and a clear matches both.
    expect(row(filter(FIELD), range, both)).toBeUndefined();
    expect(row(filter(FIELD, { cleared: true }), range, both)).toBeUndefined();
  });

  it("15f. has no declaration for a held override whose id names another field's filter", () => {
    const saved = [
      { id: "filter-1", field: OTHER_FIELD, operator: "eq" as const, value: 1 },
    ];
    expect(
      row(filter(FIELD, { id: "filter-1" }), saved, [minimum]),
    ).toBeUndefined();
  });

  it("15g. finds a saved filter stored by the field's result-column alias", () => {
    const saved = [
      { id: "filter-1", field: alias, operator: "eq" as const, value: "v0" },
    ];
    const fields = [{ id: fieldId, name: "Created", columnName: FIELD }];
    const declared = { declaration: minimum, filter: saved[0] };

    expect(row(undefined, saved, [minimum], fields)).toEqual(declared);
    // A control bound by column name runs through it too.
    expect(row(filter(FIELD), saved, [minimum], fields)).toEqual(declared);
    // Without the fields the alias names nothing.
    expect(row(undefined, saved, [minimum])).toBeUndefined();
    // Another field's alias is not this row's.
    expect(
      resolveFilterRow(
        OTHER_FIELD,
        undefined,
        { filters: saved, runtimeControls: { filters: [minimum] } },
        fields,
      ),
    ).toBeUndefined();
  });
});

describe("controlCanDrive — whether a control may be bound to a row", () => {
  const equality: InsightFilter = {
    id: "filter-1",
    field: FIELD,
    operator: "eq",
    value: "a",
  };
  const clearable = {
    key: "k",
    filterId: "filter-1",
    label: "Created",
    allowClear: true,
  };
  /** Whether a control can drive the first declaration of `declarations`. */
  const drives = (
    filters: InsightFilter[],
    declarations: (typeof clearable | Omit<typeof clearable, "allowClear">)[],
  ) =>
    controlCanDrive(
      FIELD,
      { declaration: declarations[0]!, filter: filters[0]! },
      { filters, runtimeControls: { filters: declarations } },
    );

  it("17e. not when another declared filter on the field would take the control's override", () => {
    const second = { ...clearable, key: "k2", filterId: "filter-2" };
    // A second equality: the control's value matches both.
    expect(
      drives([equality, { ...equality, id: "filter-2" }], [clearable, second]),
    ).toBe(false);
    // Another operator: the value finds the equality, but a blank control's
    // clear matches both.
    expect(
      drives(
        [equality, { ...equality, id: "filter-2", operator: "gte" }],
        [clearable, second],
      ),
    ).toBe(false);
  });
});
