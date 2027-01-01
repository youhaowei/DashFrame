/**
 * Unit tests for confirm-dialog-store module
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { useConfirmDialogStore } from "./confirm-dialog-store";

describe("confirm-dialog-store", () => {
  // Reset store state before each test
  beforeEach(() => {
    useConfirmDialogStore.setState({ isOpen: false, config: null });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("confirm()", () => {
    it("cancels the pending dialog before replacing its config", async () => {
      const { confirm } = useConfirmDialogStore.getState();
      let resolveFirstDialog: (result: boolean) => void;
      const firstDialog = new Promise<boolean>((resolve) => {
        resolveFirstDialog = resolve;
      });

      confirm({
        title: "First dialog",
        description: "First description",
        onConfirm: vi.fn(),
        onCancel: () => resolveFirstDialog(false),
      });
      confirm({
        title: "Second dialog",
        description: "Second description",
        onConfirm: vi.fn(),
      });

      await expect(firstDialog).resolves.toBe(false);
      expect(useConfirmDialogStore.getState().config?.title).toBe(
        "Second dialog",
      );
      expect(useConfirmDialogStore.getState().isOpen).toBe(true);
    });
  });

  describe("handleCancel()", () => {
    it("should call onCancel callback when provided", () => {
      const { confirm, handleCancel } = useConfirmDialogStore.getState();
      const mockOnConfirm = vi.fn();
      const mockOnCancel = vi.fn();

      confirm({
        title: "Test dialog",
        description: "Test description",
        onConfirm: mockOnConfirm,
        onCancel: mockOnCancel,
      });

      handleCancel();

      expect(mockOnCancel).toHaveBeenCalledTimes(1);
      expect(mockOnConfirm).not.toHaveBeenCalled();
      expect(useConfirmDialogStore.getState().isOpen).toBe(false);
      expect(useConfirmDialogStore.getState().config).toBeNull();
    });
  });
});
