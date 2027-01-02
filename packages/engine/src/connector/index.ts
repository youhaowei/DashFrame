// Connector types
export type {
  ConnectorQueryResult,
  ConnectorFieldMetadata,
  DefinitionCompatibility,
  DefinitionQueryOptions,
  FileParseResult,
  FileTable,
  FormField,
  FormFieldType,
  QueryOptions,
  RemoteDatabase,
  SourceType,
  ValidationResult,
  TableDefinition,
  TableOrigin,
  MetricRef,
  RatioExpression,
} from "./types";

// Connector base classes
export {
  BaseConnector,
  FileSourceConnector,
  RemoteApiConnector,
  isFileConnector,
  isRemoteApiConnector,
} from "./base";

export type { AnyConnector, DefinitionConnector, SecretResolver } from "./base";

export {
  createFieldsFromColumns,
  createSourceSchema,
  detectPrimaryKeyColumn,
  inferStringColumnType,
  isDateString,
  isIsoMonth,
  parsePrimitiveBoolean,
  parsePrimitiveValueByType,
  parseStringValueByType,
  widenPrimitiveType,
} from "./utils";

export type { ConnectorColumn, SystemFieldInput } from "./utils";
