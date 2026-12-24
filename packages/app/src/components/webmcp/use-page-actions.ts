import { useNavigate, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { toast } from "sonner";
import { useWebMCPHighlightController } from "./highlight";
import { pageBusy, visibleWidgetIds } from "./page-dom";
import type { PageToolDependencies } from "./page-tools";

const NOTICE_MS = 10_000;

export type PageActions = PageToolDependencies["ui"] & {
  /** Tell the person an agent staged something, with the way to review it. */
  announceDraft(draftId: string): void;
};

/** What in-page agents do to the window, and what the person is told of it. */
export function useWebMCPPageActions(): PageActions {
  const navigate = useNavigate();
  const router = useRouter();
  const { highlight } = useWebMCPHighlightController(document);
  return useMemo(
    () => ({
      open: async (target) => {
        if (target.kind === "draft")
          await navigate({
            to: "/drafts/$draftId",
            params: { draftId: target.draftId },
          });
        else if (target.kind === "table")
          await navigate({
            to: "/data-sources/$sourceId",
            params: { sourceId: target.dataSourceId },
            search: { table: target.tableId },
          });
        else
          await navigate({
            to: "/dashboards/$dashboardId",
            params: { dashboardId: target.dashboardId },
            search: { chart: target.chartId },
          });
        return { route: router.state.location.href };
      },
      busy: () => pageBusy(document),
      highlight,
      visibleWidgetIds: () => visibleWidgetIds(document),
      announceControls: (dashboardName, undo) => {
        toast(`An agent changed the controls on “${dashboardName}”`, {
          id: "agent-controls",
          description: "Only what you see now. The dashboard is not changed.",
          duration: NOTICE_MS,
          action: { label: "Undo", onClick: undo },
        });
      },
      announceDraft: (draftId) => {
        // The review page already shows each step as it lands.
        if (router.state.location.pathname === `/drafts/${draftId}`) return;
        // One notice per draft, however many steps the agent adds to it.
        toast("An agent prepared a draft for you", {
          id: `agent-draft-${draftId}`,
          description: "Nothing changes until you publish it.",
          duration: NOTICE_MS,
          action: {
            label: "Review",
            onClick: () => {
              void navigate({ to: "/drafts/$draftId", params: { draftId } });
            },
          },
        });
      },
    }),
    [highlight, navigate, router],
  );
}
