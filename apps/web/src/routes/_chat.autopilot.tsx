import { createFileRoute } from "@tanstack/react-router";

import { AutopilotPage, type AutopilotTab } from "../components/autopilot/AutopilotPage";

export interface AutopilotSearch {
  readonly tab: AutopilotTab;
}

function AutopilotRouteView() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AutopilotPage
      tab={tab}
      onTabChange={(next) => void navigate({ search: { tab: next }, replace: true })}
    />
  );
}

export const Route = createFileRoute("/_chat/autopilot")({
  validateSearch: (raw: Record<string, unknown>): AutopilotSearch => ({
    tab: raw.tab === "builds" || raw.tab === "checks" ? raw.tab : "work",
  }),
  component: AutopilotRouteView,
});
