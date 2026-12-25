# DashFrame glossary

Canonical product terms for UI copy, documentation, and code naming. See [PRODUCT.md](PRODUCT.md) for what the product is, and [DESIGN.md](DESIGN.md) for presentation and interaction rules.

## Terms

These are the canonical target terms. Model types live in `@dashframe/types`. New surfaces and new copy use this vocabulary. Where shipped copy still uses an older word, the entry says so: that word is debt, not an alternative spelling. Do not introduce it into new copy, and prefer the canonical term when you are already editing a surface that uses it.

### Data source

A configured origin for tables, such as a database or SaaS connection. Local file imports share the **Local Files** data source; each imported file becomes a table, not a separate data source.

Model: `DataSource`

### Table

A source table, or an insight's result used as a table.

Model: `DataTable`, `Insight`

### Insight

A saved query: source, joins, fields, metrics, filters, sort, and viewer controls. Returns a table.

Model: `Insight`

Do not use “query” as the name of an insight in user-facing copy; definitions and code may still describe an insight as a saved query.

### Field

A user-facing column owned by a data table. An insight selects fields by id; it does not own them.

Model: `Field`

### Metric

An aggregation definition — sum, count, avg. Row counts (`count()`) need no column; other aggregations target a column. Either saved on a table for reuse, or defined inside one insight.

Model: `Metric` (table-owned), `InsightMetric` (insight-local)

The engine's aggregation contract is called a **measure** in code (`MeasureContract`, `measureId`). That word names the engine-level type only; user-facing copy always says metric.

### Filter

A row condition, phrased as “channel is not beta”.

Model: `InsightFilter`

### Viewer controls

Values a dashboard viewer may change through exposed field-filter controls. The insight runtime declaration defines allowed filters, sort, and limit, but the shipped dashboard viewer UI exposes only filter values. Sort and limit are author-owned item overrides available in edit mode.

Model: `DashboardControl` (viewer inputs), `InsightRuntimeDeclaration` (allowed runtime inputs)

### Visualization

A chart of an insight's result, with encodings and appearance. An insight may have many.

Model: `Visualization`, `VisualizationEncoding`

User-facing copy calls a visualization a **chart**; the dashboard list counts a dashboard's charts.

### Dashboard

An arrangement of visualizations and text, with controls. Its text tiles are **notes**; its subtitle counts “3 charts · 1 note”.

Model: `Dashboard`, `DashboardControl`

Code still says `report` (`lib/reports/`, `Report*` components), and the MCP surface in `apps/server/src/mcp/` calls its inline chart or table a report. User-facing app copy always says dashboard.

### Publish history

The record of published drafts: who made each, when, why, and what it changed. **Undo** takes one publish back and is itself an entry that can be undone. Not a version history: edits made directly in the app are not listed.

Model: `publications`, `publicationChanges`

### Shelf

A per-device holding place, in the navigation, for items the user carries to another page or another open tab: charts and metrics. It keeps references, never data; an item whose artifact is deleted stays, marked as no longer existing, until removed.

- **Put on shelf:** the action that adds an item. Use this verb for every button, menu item, and drop label that adds one.
- **Pinned:** items kept until unpinned.
- **Recent:** the latest items put on the shelf; the oldest unpinned one drops off past the limit.
- **Not for this page:** the folded group of items no drop target on the current page accepts.

Not a model type: the shelf lives in local storage, per project.

### Cached result

Not a user-facing artifact. A data frame (`DataFrame`, `dataFrameId`) is the internal materialized result DuckDB reads for tables, insights, pagination, and MCP tools. Users see it only as a table's rows and its **Clear cached data** action on remote tables; never add a page, list, or navigation entry for frames.

## Workbench

The authoring layout: a central work canvas with configuration panes on either side. “Workbench” names the layout, not a saved artifact or model type. Pane responsibilities are defined in [DESIGN.md](DESIGN.md#workbench).

## Grouping, pivots, and limits

Accepted behavioral targets. The model gaps below distinguish intended behavior from current support; presentation rules live in [DESIGN.md](DESIGN.md#workbench).

- **Date grouping:** group a date field by granularity (day, week, month, quarter, year) or date part (month of year, day of week, quarter of year). Today `Insight.selectedFields` holds IDs only; `DateTransform` lives on chart encodings.
- **Pivot:** spread a field's values across columns. Any number of fields may pivot, nested in selected-field order, with one column per value per metric. A pivot remains a dimension, not a metric. Insight-level pivots are not yet modeled.
- **Result limit:** maximum rows returned by a run. No saved result-limit property exists on `Insight`; `runtimeControls.limit` sets allowed bounds and `InsightRuntimeInput.limit` supplies a run's value.

Persisted visualization encodings use `VisualizationEncoding`; rendering uses the resolved `ChartEncoding`.
