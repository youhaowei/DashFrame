/**
 * Unit tests for useConnectorForm hook
 *
 * Tests cover:
 * - Validation failures stop the action
 * - Successful action execution with form data
 * - Error handling for failed actions
 */
import type {
  BaseConnector,
  FormField,
  ValidationResult,
} from "@dashframe/engine";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useConnectorForm } from "./useConnectorForm";

// Create a mock connector for testing
function createMockConnector(options: {
  formFields?: FormField[];
  validateFn?: (data: Record<string, unknown>) => ValidationResult;
}): BaseConnector {
  return {
    id: "mock-connector",
    name: "Mock Connector",
    description: "A mock connector for testing",
    sourceType: "file" as const,
    icon: "<svg></svg>",
    getFormFields: () => options.formFields ?? [],
    validate: options.validateFn ?? (() => ({ valid: true })),
  };
}

describe("useConnectorForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("execute - validation errors", () => {
    it("shows the message on its field instead of running the action", async () => {
      const connector = createMockConnector({
        formFields: [
          {
            name: "apiKey",
            label: "API Key",
            type: "password",
            required: true,
          },
        ],
        validateFn: () => ({
          valid: false,
          errors: { apiKey: "API key is required" },
        }),
      });

      const { result } = renderHook(() => useConnectorForm(connector));

      let actionResult: unknown;
      await act(async () => {
        actionResult = await result.current.execute(async () => "success");
      });

      expect(result.current.form.getFieldMeta("apiKey")?.errors).toEqual([
        "API key is required",
      ]);
      expect(actionResult).toBeNull();
      expect(result.current.submitError).toBeNull();
    });
  });

  describe("execute - action errors", () => {
    it("shows the caller's message for errors it recognizes", async () => {
      const connector = createMockConnector({});

      const { result } = renderHook(() => useConnectorForm(connector));

      await act(async () => {
        await result.current.execute(
          async () => {
            throw new Error("Google Analytics OAuth is not configured");
          },
          { errorMessage: (error) => (error as Error).message },
        );
      });

      expect(result.current.submitError).toBe(
        "Google Analytics OAuth is not configured",
      );
    });
  });
});
