import { embedPath } from "../../lib/embed-headers";
import { EmbeddedDashboard } from "@/components/dashboards/EmbeddedDashboard";
import {
  ChartEngineProvider,
  createAppRuntime,
  type AppRouterContext,
  type HostRuntimeConfig,
  type ProviderWrapper,
} from "@dashframe/app";
import { createServerFrameConnector } from "@dashframe/visualization";
import { createRouter, RouterProvider } from "@tanstack/react-router";

import { routeTree } from "../routeTree.gen";
import { WebProviders } from "../web-providers";

function createBrowserRouter() {
  return createRouter({ routeTree, context: {} as AppRouterContext });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createBrowserRouter>;
  }
}

/** Called only after the transport has resolved an explicitly ready state. */
export async function createBrowserApp(
  config: HostRuntimeConfig,
  onAccessInvalidated: (reason: "denied" | "unavailable") => void,
) {
  const id = embedPath.exec(location.pathname)?.[1];
  let closed = false;
  // A report can need two native transfers per tile. Queue in this document
  // instead of overflowing the shared host's bounded wait list.
  let tail: Promise<unknown> = Promise.resolve();
  function scheduleInsight<T>(run: () => Promise<T>) {
    const result = tail.then(() => {
      if (closed) throw new Error("Report closed");
      return run();
    });
    tail = result.catch(() => undefined);
    return result;
  }
  const runtime = createAppRuntime({
    ...config,
    scheduleInsight:
      id && config.mode === "local" ? scheduleInsight : undefined,
    onAccessInvalidated: (reason) => {
      if (!closed) onAccessInvalidated(reason);
    },
  });
  try {
    const router = createBrowserRouter();
    const connector = createServerFrameConnector({ serverUrl: config.url });
    const Provider = runtime.Provider;
    const providerWrapper: ProviderWrapper = ({ children }) => (
      <Provider>
        <ChartEngineProvider connector={connector}>
          <WebProviders>{children}</WebProviders>
        </ChartEngineProvider>
      </Provider>
    );
    router.update({ context: { providerWrapper } });
    // Pin a framed document to its initial report. Never mount the editor,
    // its client router or WebMCP inside a frameable page.
    let element = <RouterProvider router={router} />;
    if (id)
      element =
        config.mode === "local" ? (
          <Provider>
            <ChartEngineProvider connector={connector}>
              <EmbeddedDashboard id={id} host={config.url} />
            </ChartEngineProvider>
          </Provider>
        ) : (
          <p>Report unavailable.</p>
        );
    return {
      element,
      async close() {
        closed = true;
        await runtime.close();
      },
    };
  } catch (error) {
    closed = true;
    await runtime.close();
    throw error;
  }
}
