import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));

import {
  ArtifactCard,
  ArtifactCollection,
  ArtifactEmptyState,
  ArtifactGrid,
} from "./ArtifactCollection";

function PopulatedCollectionFilteredToNoMatches() {
  const [searchQuery, setSearchQuery] = useState("missing");

  return (
    <ArtifactCollection
      title="Drafts"
      itemCount={2}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      searchPlaceholder="Search drafts..."
      searchLabel="Search drafts"
    >
      {searchQuery ? (
        <ArtifactEmptyState
          title="No drafts found"
          action={
            <button type="button" onClick={() => setSearchQuery("")}>
              Clear search
            </button>
          }
        />
      ) : (
        <ArtifactGrid>
          <ArtifactCard name="Alpha" />
          <ArtifactCard name="Beta" />
        </ArtifactGrid>
      )}
    </ArtifactCollection>
  );
}

describe("ArtifactCollection structure", () => {
  it("moves focus to search when clearing a no-match query in a populated collection", async () => {
    render(<PopulatedCollectionFilteredToNoMatches />);
    const clearSearch = screen.getByRole("button", { name: "Clear search" });
    clearSearch.focus();

    fireEvent.click(clearSearch);

    const searchInput = screen.getByRole("textbox", { name: "Search drafts" });
    await waitFor(() => expect(document.activeElement).toBe(searchInput));
    expect(document.activeElement).not.toBe(document.body);
  });
});
