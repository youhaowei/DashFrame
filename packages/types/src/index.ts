// =============================================================================
// Core Types
// =============================================================================

export type { UUID } from "./uuid";

export type {
  ColumnType,
  DataFrameColumn,
  ForeignKey,
  TableColumn,
} from "./column";

export type {
  Field,
  FieldSensitivity,
  FieldSensitivitySource,
  FieldSensitivityUpdate,
  SourceSchema,
} from "./field";

export {
  buildSensitivityUpdate,
  getFieldSensitivity,
  isFieldRestricted,
} from "./field";

export type {
  AggregationType,
  GrainScope,
  InsightMetric,
  Metric,
  MeasureContract,
  MeasureExpression,
  MeasureFormat,
} from "./metric";

export { AGGREGATIONS, GRAIN_SCOPES, measureCombinesOver } from "./metric";

export {
  mergeReplacementFields,
  reconcileReplacementSensitivity,
  retainReplacementMetrics,
} from "./table-replacement";

export type {
  DataFrameData,
  DataFrameJSON,
  DataFrameRow,
  DataFrameStorageLocation,
} from "./dataframe";

export type { DataTableField, DataTableInfo } from "./data-table-info";

// =============================================================================
// Repository Types
// =============================================================================

export type { UseQueryResult } from "./repository-base";

export type {
  AccessCapabilities,
  AccessConnectionInfo,
  AccessCredential,
  AccessCredentialMutations,
  IssuedAccessCredential,
  UseAccessCapabilitiesResult,
  UseAccessConnectionInfoResult,
  UseAccessCredentialsResult,
} from "./access-credentials";

export type {
  ConnectorAuthKind,
  ConnectorCatalogEntry,
  ConnectorFormField,
  ConnectorFormFieldType,
  UseConnectorCatalogResult,
} from "./connectors";
export {
  CONNECTOR_SIGN_IN_EXPIRED,
  REFETCHABLE_SOURCE_KINDS,
} from "./connectors";

export type {
  ConnectorConfig,
  CreateDataSourceInput,
  DataSource,
} from "./data-sources";
export { deterministicDataSourceId } from "./data-source-id";

export type { DataTable, TableDefinition, TableOrigin } from "./data-tables";
export { tableOrigin } from "./data-tables";

export type {
  CompiledInsight,
  Insight,
  InsightDraftShape,
  InsightFetchDefinition,
  InsightFetchFailed,
  InsightFetchReady,
  InsightFetchResult,
  InsightFetchStale,
  InsightSourceGeneration,
  InsightFilter,
  InsightFilterBetweenValue,
  InsightJoinConfig,
  InsightRuntimeDeclaration,
  InsightRuntimeInput,
  InsightPivotValue,
  InsightPresentation,
  InsightSort,
  InsightSource,
} from "./insights";

export {
  fixedRuntimeIds,
  isUnmodifiedDraft,
  literalOperand,
  runtimeFilterValueProblem,
} from "./insights";
export type { RuntimeFilterValueProblem } from "./insights";

export type {
  AxisType,
  VegaLiteSpec,
  Visualization,
  VisualizationEncoding,
  SeriesColor,
  VisualizationType,
} from "./visualizations";

export {
  CHART_MARK_LIMITS,
  CHART_TYPE_METADATA,
  chartTypeDraws,
} from "./visualizations";

// =============================================================================
// Encoding Helpers
// =============================================================================

export type {
  CategoricalDateGroup,
  ChannelTransform,
  ChartEncoding,
  DateTransform,
  EncodingType,
  EncodingValue,
  EncodingValueChannel,
  FieldEncodingValue,
  MetricEncodingValue,
  ParsedEncoding,
  TemporalAggregation,
} from "./encoding-helpers";

export {
  ENCODING_VALUE_CHANNELS,
  ENCODING_VALUE_FORMAT,
  fieldEncoding,
  isEncodingValue,
  isSeriesCategory,
  isSeriesHex,
  orderSeries,
  normalizeVisualizationEncoding,
  CHART_APPEARANCE,
  CHART_APPEARANCE_KEYS,
  type ChartAppearance,
  metricEncoding,
  parseEncoding,
  validateVisualizationEncoding,
} from "./encoding-helpers";

export type {
  CreateItemInput,
  Dashboard,
  DashboardControl,
  OutdatedNoteChart,
  DashboardItem,
  DashboardEmbedMessage,
  DashboardItemOverridePatch,
  DashboardItemOverrides,
  DashboardItemPatch,
  DashboardItemType,
  InsightFilterOverride,
} from "./dashboards";

// =============================================================================
// Column Analysis Types
// =============================================================================

export type {
  ArrayAnalysis,
  ArraySemantic,
  BooleanAnalysis,
  BooleanSemantic,
  ColumnAnalysis,
  ColumnAnalysisBase,
  ColumnDataType,
  ColumnSemantic,
  DataFrameAnalysis,
  DateAnalysis,
  DateSemantic,
  NumberAnalysis,
  NumberSemantic,
  StringAnalysis,
  StringSemantic,
  UnknownAnalysis,
  UnknownSemantic,
} from "./column-analysis";

export {
  HOSTED_ARROW_LIMIT_MB,
  HOSTED_FILE_HELPER_TEXT,
  HOSTED_FILE_SOURCE_LIMIT_MB,
  LOCAL_ARROW_LIMIT_MB,
  LOCAL_FILE_ACCEPT,
  LOCAL_FILE_HELPER_TEXT,
  LOCAL_FILE_SOURCE_LIMIT_MB,
  MAX_HOSTED_ARROW_BYTES,
  MAX_LOCAL_ARROW_BYTES,
  localArrowSizeIsAllowed,
} from "./local-file-limits";

export { CARDINALITY_THRESHOLDS, looksLikeIdentifier } from "./column-analysis";

export {
  suggestSensitivityFromAnalysis,
  suggestSensitivityFromName,
  suggestSensitivityFromValues,
  suggestSensitivityReasons,
} from "./sensitivity";

// =============================================================================
// Preview-diff Types
// =============================================================================

export type {
  ArtifactKind,
  DownstreamEdge,
  DownstreamFlag,
  PreviewDiff,
  PreviewDirectNode,
  PreviewDownstreamNode,
  PreviewOutdatedNote,
  PreviewError,
  PreviewIntent,
  RenamedTarget,
} from "./preview-diff";

// =============================================================================
// Command vocabulary (client-safe builders for commitBatch)
// =============================================================================

export type {
  ArtifactProvenance,
  Command,
  CommandName,
  CommandPayloads,
  CommandRegistryPath,
  CommandResult,
  DashboardItemFilterOverride,
  DashboardItemInput,
  DashboardItemOverridesInput,
  FilterOperandValue,
  InsightSourceInput,
  LateBoundRef,
  TypedInsightFilter,
} from "./commands";

export {
  COMMAND_PATHS,
  buildInsightUpdateCommands,
  buildMetricDiffCommands,
  buildVisualizationUpdateCommands,
  cmd,
  restoreDashboardItemCommand,
  resultValueByCommandPath,
} from "./commands";

export {
  isMeasureContract,
  isMeasureExpression,
  measureContractProblem,
} from "./metric";

export type {
  InsightReporting,
  DateGrain,
  RelativeDateRange,
} from "./insights";

export type { MeasureFilter } from "./metric";
