import { LOCAL_FILE_ACCEPT, type DataTable } from "@dashframe/types";
import { localFilesConnector } from "@/lib/connectors/local-files";
import { Button } from "@wystack/ui-react";
import { RefreshIcon } from "@wystack/ui-react/icons";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { importErrorMessage, useFileTableImport } from "./useFileTableImport";

/**
 * Puts a newer file's rows in a table that came from a file, so dashboards on
 * it stay. Key this control by table id so a running update stays with it.
 */
export function UpdateFileTableButton({ table }: { table: DataTable }) {
  const importFile = useFileTableImport();
  const inputRef = useRef<HTMLInputElement>(null);
  const [updating, setUpdating] = useState(false);

  const update = async (file: File | undefined) => {
    if (!file || updating) return;
    setUpdating(true);
    try {
      const connector = localFilesConnector();
      if (!connector)
        throw new Error("File import isn't ready yet. Try again in a moment.");
      await importFile(connector, file, table);
    } catch (error) {
      toast.error(importErrorMessage(error));
    } finally {
      setUpdating(false);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        icon={RefreshIcon}
        label={updating ? "Updating…" : "Update data"}
        disabled={updating}
        onClick={() => inputRef.current?.click()}
      />
      <input
        ref={inputRef}
        type="file"
        accept={LOCAL_FILE_ACCEPT}
        aria-label={`Choose a file with new rows for ${table.name}`}
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const input = event.target;
          // Choosing the same file again still updates.
          update(input.files?.[0]).finally(() => {
            input.value = "";
          });
        }}
      />
    </>
  );
}
