import { createFileRoute } from "@tanstack/react-router";

import { BuildResourcesPage } from "../components/autopilot/BuildResourcesPage";

export const Route = createFileRoute("/_chat/build-resources")({
  component: BuildResourcesPage,
});
