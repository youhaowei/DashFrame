import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { AccessCredentialsDialog } from "./AccessCredentialsDialog";

const SECRET = "dfac_plaintext_secret_value";

vi.mock("@/data", () => ({
  useAccessConnectionInfo: () => ({ data: undefined }),
  useAccessCredentials: () => ({
    data: [],
    isLoading: false,
    refetch: vi.fn().mockResolvedValue(undefined),
  }),
  useAccessCredentialMutations: () => ({
    issue: vi.fn().mockResolvedValue({ accessCredential: SECRET }),
    revoke: vi.fn(),
  }),
}));

describe("AccessCredentialsDialog", () => {
  it("shows a newly issued secret outside any live region", async () => {
    render(<AccessCredentialsDialog open onOpenChange={() => {}} />);
    fireEvent.change(
      screen.getByPlaceholderText("Reporting client on MacBook"),
      { target: { value: "Reporting client" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Issue" }));

    const secret = await screen.findByText(SECRET);
    expect(
      secret.closest('[role="alert"], [role="status"], [aria-live]'),
    ).toBeNull();
    expect(
      screen
        .getByRole("group", { name: "Copy this credential now" })
        .contains(secret),
    ).toBe(true);
  });
});
