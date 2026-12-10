import type { Field, FieldSensitivity } from "@dashframe/types";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";
import { ColumnInspector } from "./ColumnInspector";

const SENSITIVE_FIELD: Field = {
  id: "field-email",
  name: "email",
  columnName: "email",
  type: "string",
  sensitivity: "sensitive",
  sensitivityReason: "Matches email pattern",
};

describe("ColumnInspector sensitivity control", () => {
  it("preserves a rapid ArrowRight then ArrowLeft choice while the first save is still pending", async () => {
    const user = userEvent.setup();
    const pending: Array<{
      value: FieldSensitivity;
      resolve: () => void;
    }> = [];
    const saved: FieldSensitivity[] = [];
    const onSetSensitivity = vi.fn(
      (value: FieldSensitivity) =>
        new Promise<void>((resolve) => {
          pending.push({
            value,
            resolve: () => {
              saved.push(value);
              resolve();
            },
          });
        }),
    );

    const { rerender } = render(
      <ColumnInspector
        field={SENSITIVE_FIELD}
        sampleValues={["a@example.com"]}
        onRename={async () => true}
        onSetSensitivity={onSetSensitivity}
      />,
    );

    // Tab enters the sensitivity group on the checked segment ("Sensitive")
    // and leaves on the next Tab press.
    const nameInput = screen.getByLabelText("Display name");
    nameInput.focus();
    await user.tab();
    const sensitiveRadio = screen.getByRole("radio", { name: "Sensitive" });
    expect(document.activeElement).toBe(sensitiveRadio);

    // Move right to Safe, then immediately left back to Sensitive before the
    // first async save settles.
    await user.keyboard("{ArrowRight}{ArrowLeft}");
    expect(document.activeElement).toBe(sensitiveRadio);
    expect(sensitiveRadio.getAttribute("aria-checked")).toBe("true");
    expect(pending.map((item) => item.value)).toEqual(["cleared"]);

    // First save settles with "cleared"; the inspector updates field prop from
    // the server response and immediately drains the queued "sensitive" save.
    await act(async () => {
      pending[0]!.resolve();
      await Promise.resolve();
    });
    rerender(
      <ColumnInspector
        field={{ ...SENSITIVE_FIELD, sensitivity: "cleared" }}
        sampleValues={["a@example.com"]}
        onRename={async () => true}
        onSetSensitivity={onSetSensitivity}
      />,
    );

    await waitFor(() => {
      expect(pending.map((item) => item.value)).toEqual([
        "cleared",
        "sensitive",
      ]);
    });

    await act(async () => {
      pending[1]!.resolve();
      await Promise.resolve();
    });
    rerender(
      <ColumnInspector
        field={{ ...SENSITIVE_FIELD, sensitivity: "sensitive" }}
        sampleValues={["a@example.com"]}
        onRename={async () => true}
        onSetSensitivity={onSetSensitivity}
      />,
    );

    expect(saved).toEqual(["cleared", "sensitive"]);
    expect(sensitiveRadio.getAttribute("aria-checked")).toBe("true");
  });
});
