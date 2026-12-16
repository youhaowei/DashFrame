import { useConfirmDialogStore } from "@/lib/stores/confirm-dialog-store";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "@wystack/ui-react";

/**
 * Global confirm dialog component
 *
 * Renders a confirmation dialog controlled by the global confirm dialog store.
 * Should be rendered once at the root layout level.
 *
 * An alert dialog, not a plain dialog: a click outside never dismisses it, so
 * a destructive confirmation needs an explicit Cancel, Confirm, or Escape.
 *
 * @example
 * ```tsx
 * // In your root layout
 * <ConfirmDialog />
 * ```
 */
export function ConfirmDialog() {
  const { isOpen, config, handleConfirm, handleCancel } =
    useConfirmDialogStore();

  if (!config) return null;

  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => !open && handleCancel()}>
      {/* Match Dialog's surface: borderless, surface radius and shadow. */}
      <AlertDialogContent className="max-w-[calc(100%-2rem)] rounded-[var(--surface-radius)] border-0 shadow-[var(--shadow-lg)] sm:max-w-lg sm:rounded-[var(--surface-radius)]">
        <AlertDialogHeader>
          <AlertDialogTitle>{config.title}</AlertDialogTitle>
          <AlertDialogDescription>{config.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            label={config.cancelLabel || "Cancel"}
            variant="outline"
            onClick={handleCancel}
          />
          <Button
            label={config.confirmLabel || "Confirm"}
            color={config.variant === "destructive" ? "danger" : undefined}
            onClick={handleConfirm}
          />
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
