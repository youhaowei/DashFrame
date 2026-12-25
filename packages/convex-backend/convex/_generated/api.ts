import {
  anyApi,
  type ApiFromModules,
  type FilterApi,
  type FunctionReference,
} from "convex/server";
import type * as charts from "../charts";
import type * as notes from "../notes";
import type * as app from "../app";
import type * as publications from "../publications";
import type * as columnReviews from "../columnReviews";
import type * as host from "../host";
import type * as connectorSetup from "../connectorSetup";
import type * as admission from "../admission";
import type * as hostedMetadata from "../hostedMetadata";
import type * as hostedLifecycle from "../hostedLifecycle";
import type * as hostedSourceOperations from "../hostedSourceOperations";
import type * as hostedCredentials from "../hostedCredentials";
import type * as agentGrants from "../agentGrants";
const fullApi = anyApi as unknown as ApiFromModules<{
  app: typeof app;
  charts: typeof charts;
  publications: typeof publications;
  notes: typeof notes;
  columnReviews: typeof columnReviews;
  host: typeof host;
  connectorSetup: typeof connectorSetup;
  admission: typeof admission;
  hostedMetadata: typeof hostedMetadata;
  hostedLifecycle: typeof hostedLifecycle;
  hostedSourceOperations: typeof hostedSourceOperations;
  hostedCredentials: typeof hostedCredentials;
  agentGrants: typeof agentGrants;
}>;
export const api = fullApi as FilterApi<
  typeof fullApi,
  FunctionReference<"query" | "mutation", "public">
>;
export const internal = fullApi as FilterApi<
  typeof fullApi,
  FunctionReference<"query" | "mutation", "internal">
>;
