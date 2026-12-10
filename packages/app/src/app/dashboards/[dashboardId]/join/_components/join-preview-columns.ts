import { formatCellValue } from "@/lib/cell-formatter";
import { fieldIdToColumnAlias } from "@dashframe/engine";
import type { ColumnType, Field } from "@dashframe/types";
import type {
  VirtualTableColumn,
  VirtualTableColumnConfig,
} from "@dashframe/ui";

/** A column as a DataFrame page or a materialized preview reports it. */
type TypedColumn = Readonly<{ name: string; type?: string }>;

function columnTypeOf(
  reported: string | undefined,
  field: Field | undefined,
): ColumnType | undefined {
  // The result schema is what the cells carry (the main data grid formats by
  // it too); the field's declared type covers a column the schema left untyped.
  if (reported && reported !== "unknown") return reported as ColumnType;
  return field?.type;
}

function formatterFor(type: ColumnType | undefined) {
  return type === undefined
    ? undefined
    : (value: unknown) => formatCellValue(value, type);
}

/**
 * Header labels and cell formatting for a source preview (left source or join
 * table). Rows are keyed by the field's column name, so the key is unchanged;
 * the header shows the field's name and dates read as dates, not epoch ms.
 */
export function buildJoinSourceColumnConfigs(
  fields: readonly Field[],
  columns: readonly TypedColumn[],
  highlightFieldId: string | null,
): VirtualTableColumnConfig[] {
  const reportedTypes = new Map(columns.map((col) => [col.name, col.type]));
  return fields
    .filter((field) => !field.name.startsWith("_"))
    .map((field) => {
      const id = field.columnName ?? field.name;
      return {
        id,
        label: field.name,
        format: formatterFor(columnTypeOf(reportedTypes.get(id), field)),
        ...(field.id === highlightFieldId ? { highlight: true } : {}),
      };
    });
}

type PreviewOrigin = "base" | "join";

/**
 * Header labels, highlights and cell formatting for the join preview result.
 *
 * Result columns are SQL aliases (`field_<uuid>`, `_j<n>` for a repeat join),
 * so each resolves to the field it came from. A name both sides share
 * (`Plan` on the left source and on the join table) is qualified with the
 * side's name so the two columns can be told apart.
 */
export function buildJoinPreviewColumnConfigs({
  columns,
  baseFields,
  joinFields,
  displayNames,
  leftSourceName,
  joinTableName,
}: {
  columns: readonly VirtualTableColumn[];
  baseFields: readonly Field[];
  joinFields: readonly Field[];
  displayNames: Readonly<Record<string, string>>;
  leftSourceName: string;
  joinTableName: string;
}): VirtualTableColumnConfig[] {
  const baseByAlias = new Map(
    baseFields.map((field) => [fieldIdToColumnAlias(field.id), field]),
  );
  const joinByAlias = new Map(
    joinFields.map((field) => [fieldIdToColumnAlias(field.id), field]),
  );
  const resolveJoinField = (name: string) => {
    const exact = joinByAlias.get(name);
    if (exact) return exact;
    const suffix = /_j\d+$/.exec(name);
    return suffix ? joinByAlias.get(name.slice(0, suffix.index)) : undefined;
  };

  const resolved = columns.map((column) => {
    const baseField = baseByAlias.get(column.name);
    const joinField = baseField ? undefined : resolveJoinField(column.name);
    const field = baseField ?? joinField;
    let origin: PreviewOrigin | undefined;
    if (baseField) origin = "base";
    else if (joinField) origin = "join";
    const displayName = displayNames[column.name];
    const label =
      displayName && displayName !== column.name
        ? displayName
        : (field?.name ?? column.name);
    return { column, field, origin, label };
  });

  const originsByLabel = new Map<string, Set<PreviewOrigin>>();
  for (const { label, origin } of resolved) {
    if (!origin) continue;
    const origins = originsByLabel.get(label) ?? new Set<PreviewOrigin>();
    origins.add(origin);
    originsByLabel.set(label, origins);
  }

  return resolved.map(({ column, field, origin, label }) => {
    const shared = origin && (originsByLabel.get(label)?.size ?? 0) > 1;
    const sideName = origin === "base" ? leftSourceName : joinTableName;
    return {
      id: column.name,
      label: shared ? `${label} (${sideName})` : label,
      format: formatterFor(columnTypeOf(column.type, field)),
      ...(origin ? { highlight: origin } : {}),
    };
  });
}
