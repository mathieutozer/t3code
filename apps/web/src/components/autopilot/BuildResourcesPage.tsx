import { diskBars, memoryBars } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, useGT, Var } from "gt-react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { autopilotEnvironment, useAutopilotEnvironment } from "../../state/autopilot";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { StaleNotice, useAutopilotCommand, useAutopilotTime } from "./autopilotShared";
import { DeploysCard } from "./DeploysCard";
import { DiskHistoryChart } from "./DiskHistoryChart";
import { MemoryCard, MemoryHistoryChart } from "./MemoryCard";
import { ResourcesTable } from "./ResourcesTable";
import { ResourceTiles } from "./ResourceTiles";

function PoolSummary({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const formatTime = useAutopilotTime();
  const updated = formatTime(snapshot.sections.pool.updatedAt);
  return (
    <p className="hidden min-w-0 truncate text-muted-foreground text-xs sm:block">
      {updated === null ? (
        <T>Resource pool</T>
      ) : (
        <T>
          Resource pool · updated <Var>{updated}</Var>
        </T>
      )}
    </p>
  );
}

/** The resource pool (Buck builders and the like), the Studio's disk and swap, and its leases. */
export function BuildResourcesPage() {
  const gt = useGT();
  const { environmentId, snapshot, canAct } = useAutopilotEnvironment();
  const releaseLease = useAutopilotCommand(autopilotEnvironment.releaseLease, environmentId);
  const available = snapshot !== null && snapshot.availability === "available";

  return (
    <SidebarInset
      {...workspaceAreaProps("build-resources", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Build resources breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Build resources</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {available ? <PoolSummary snapshot={snapshot} /> : null}
        </WorkspacePageHeader>
        {available ? (
          <div className="topbar-scroll-fade flex-1 overflow-y-auto">
            <WorkspacePageContainer width="expanded" className="gap-5 pt-5">
              <StaleNotice section={snapshot.sections.pool} />
              <StaleNotice section={snapshot.sections.host} />
              <ResourceTiles snapshot={snapshot} />
              <div className="grid items-start gap-5 xl:grid-cols-2">
                <DiskHistoryChart bars={diskBars(snapshot)} />
                <MemoryHistoryChart bars={memoryBars(snapshot)} />
              </div>
              <div className="grid items-start gap-5 xl:grid-cols-2">
                <MemoryCard snapshot={snapshot} />
                <DeploysCard snapshot={snapshot} />
              </div>
              <ResourcesTable
                snapshot={snapshot}
                canAct={canAct}
                releaseLease={(leaseId) => void releaseLease.start(leaseId, { leaseId })}
                isReleasing={releaseLease.isPending}
              />
            </WorkspacePageContainer>
          </div>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>Build resources are not available</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  None of your connected environments runs <Var>storyforge-autopilot</Var>.
                </T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </SidebarInset>
  );
}
