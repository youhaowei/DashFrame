import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@wystack/ui-react";
import {
  DataPickerContent,
  type DataPickerContentProps,
} from "./DataPickerContent";

interface DataPickerModalProps extends Omit<
  DataPickerContentProps,
  "onCancel"
> {
  /**
   * Whether the modal is open
   */
  isOpen: boolean;
  /**
   * Called when the modal should close
   */
  onClose: () => void;
  /**
   * Modal title displayed in the header
   */
  title: string;
}

/**
 * Modal wrapper for DataPickerContent.
 *
 * Provides a dialog container with configurable title for the data picker.
 * Each flow passes its own title; find the consumers by its call sites.
 *
 * @example Join Flow
 * ```tsx
 * <DataPickerModal
 *   isOpen={showJoinModal}
 *   onClose={() => setShowJoinModal(false)}
 *   title="Join with another dataset"
 *   onTableSelect={handleJoinTableSelect}
 *   excludeTableIds={[currentTableId]}
 * />
 * ```
 */
export function DataPickerModal({
  isOpen,
  onClose,
  title,
  ...pickerProps
}: DataPickerModalProps) {
  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90vh] max-w-2xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {/* The dialog's own close button dismisses it; no second Cancel. */}
        <DataPickerContent {...pickerProps} />
      </DialogContent>
    </Dialog>
  );
}
