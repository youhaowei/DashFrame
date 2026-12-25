# @dashframe/visualization

Pluggable chart rendering system for DashFrame. Provides a unified interface for rendering various chart types using DuckDB as the query engine.

## Installation

```bash
bun add @dashframe/visualization
```

## Quick Start

```tsx
import { VisualizationProvider, Chart } from "@dashframe/visualization";

function App({ connector }) {
  return (
    <VisualizationProvider connector={connector}>
      <Chart
        tableName="my_table"
        visualizationType="barY"
        encoding={{ x: "category", y: "value" }}
      />
    </VisualizationProvider>
  );
}
```

## Architecture

Fetching rows and drawing them are separate steps, so the drawing library can
change without touching the queries.

```
Chart ──► renderer ──┬─► bar, line, area, scatter
                     │     chart-data.ts    reads rows from the host engine
                     │     plot-renderer.ts Observable Plot draws the rows
                     └─► hexbin, heatmap, raster
                           density-renderer.ts Mosaic vgplot bins in the
                                               database and draws
```

The SQL lives in `@dashframe/engine` (`sql/chart-query.ts`). One query
reads a chart's rows. Lines and areas with more than 5,000 points need a second
one, which thins them to the points that keep the drawn shape.

## API Reference

### VisualizationProvider

Wraps your application to provide the Mosaic coordinator on the server engine.

```tsx
<VisualizationProvider connector={serverConnector}>
  {children}
</VisualizationProvider>
```

### useVisualization

Hook to access the chart renderer and engine state.

```tsx
const { renderer, isReady, error } = useVisualization();
```

### Chart

Single entry point for rendering all chart types.

| Prop                | Type                    | Default       | Description               |
| ------------------- | ----------------------- | ------------- | ------------------------- |
| `tableName`         | `string`                | required      | DuckDB table name         |
| `visualizationType` | `VisualizationType`     | required      | Chart type                |
| `encoding`          | `VisualizationEncoding` | required      | Column mappings           |
| `width`             | `number \| "container"` | `"container"` | Chart width               |
| `height`            | `number \| "container"` | `"container"` | Chart height              |
| `preview`           | `boolean`               | `false`       | Minimal chrome for thumbs |
| `theme`             | `ChartTheme`            | `undefined`   | Theme configuration       |
| `fallback`          | `ReactNode`             | `undefined`   | Unsupported type fallback |

### Registry Functions

```tsx
// Register a renderer
registerRenderer(renderer: ChartRenderer): void

// Get renderer for a type
getRenderer(type: VisualizationType): ChartRenderer | undefined

// Check if type is supported
hasRenderer(type: VisualizationType): boolean

// List all supported types
getSupportedTypes(): VisualizationType[]

// Clear all renderers
clearRenderers(): void
```

## Adding Custom Renderers

Implement the `ChartRenderer` interface from `@dashframe/visualization`:

```tsx
import type { ChartRenderer, ChartConfig } from "@dashframe/visualization";
import { registerRenderer } from "@dashframe/visualization";

const myRenderer: ChartRenderer = {
  supportedTypes: ["sankey", "treemap"],

  render(container, type, config) {
    // Your rendering logic
    const { tableName, encoding, width, height } = config;

    // ... render to container ...

    // Return cleanup function
    return () => {
      container.innerHTML = "";
    };
  },
};

registerRenderer(myRenderer);
```

## Supported Chart Types

| Type                                   | Drawn by        |
| -------------------------------------- | --------------- |
| `barY`, `barX`, `line`, `areaY`, `dot` | Observable Plot |
| `hexbin`, `heatmap`, `raster`          | Mosaic vgplot   |

### Special Handling

| Type    | Handling                         |
| ------- | -------------------------------- |
| `table` | Shows fallback, use VirtualTable |

## Dependencies

- `@dashframe/types` - Shared type contracts
- `@observablehq/plot` - Draws bars, lines, areas and points
- `@uwdata/vgplot` - Draws density charts
- `react` - React 18+

## Design Decisions

- **Encoding-driven**: Charts built from encoding at render time, not stored specs
- **Query pushdown**: Aggregations computed in DuckDB, not JavaScript
- **Pluggable**: New chart types only require implementing ChartRenderer
- **SSR-safe**: Uses dynamic imports for client-only rendering
