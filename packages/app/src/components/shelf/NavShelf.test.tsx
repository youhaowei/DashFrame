import { nativeQueryMocks } from "@/test/native-query-fixture";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";

const { server } = vi.hoisted(() => ({
  server: {
    tables: [] as unknown[],
    visualizations: [] as unknown[],
  },
}));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  ...nativeQueryMocks((ref: { _path: string }) => ({
    data: {
      listDataTables: server.tables,
      listVisualizations: server.visualizations,
    }[ref._path],
  })),
}));

import { ShelfScope, useShelf } from "./shelf-scope";
import { putOnShelf, shelfStorageKey } from "./shelf-store";

const P1 = shelfStorageKey("p1");

describe("ShelfScope", () => {
  function Count() {
    return <output data-testid="count">{useShelf().items.length}</output>;
  }

  it("shows the new scope's shelf on its first render after a switch", () => {
    window.localStorage.clear();
    const P2 = shelfStorageKey("p1", "another-account");
    putOnShelf(P1, { kind: "metric", id: "m1", scope: "t1", label: "A" });
    const seen: string[] = [];
    function Spy() {
      seen.push(String(useShelf().items.length));
      return null;
    }
    const { rerender } = render(
      <ShelfScope storageKey={P1}>
        <Spy />
        <Count />
      </ShelfScope>,
    );
    expect(screen.getByTestId("count").textContent).toBe("1");
    seen.length = 0;
    rerender(
      <ShelfScope storageKey={P2}>
        <Spy />
        <Count />
      </ShelfScope>,
    );
    expect(seen[0]).toBe("0");
    expect(screen.getByTestId("count").textContent).toBe("0");
  });
});
