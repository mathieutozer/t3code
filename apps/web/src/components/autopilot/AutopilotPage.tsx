import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, useGT, Var } from "gt-react";
import { PauseIcon, PlayIcon } from "lucide-react";
import type { KeyboardEvent } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { autopilotEnvironment, useAutopilotEnvironment } from "../../state/autopilot";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { StaleNotice, useAutopilotCommand, useAutopilotTime } from "./autopilotShared";
import { BuildsTab } from "./BuildsTab";
import { ChecksTab } from "./ChecksTab";
import { DailyBuildCard } from "./DailyBuildCard";
import { DoctorCard } from "./DoctorCard";
import { LanesTable } from "./LanesTable";
import { NeedsYouCards } from "./NeedsYouCards";
import { NightlyCard } from "./NightlyCard";
import { PullRequestsCard } from "./PullRequestsCard";
import { UpNextList } from "./UpNextList";

export type AutopilotTab = "work" | "builds" | "checks";

const TABS: ReadonlyArray<AutopilotTab> = ["work", "builds", "checks"];

function TabLabel({ tab }: { readonly tab: AutopilotTab }) {
  switch (tab) {
    case "work":
      return <T context="autopilot tab">Work</T>;
    case "builds":
      return <T context="autopilot tab">Builds</T>;
    case "checks":
      return <T context="autopilot tab">Checks</T>;
  }
}

function AutopilotTabs({
  tab,
  onTabChange,
}: {
  readonly tab: AutopilotTab;
  readonly onTabChange: (tab: AutopilotTab) => void;
}) {
  const gt = useGT();
  // Arrow keys move between tabs, as in any tab list.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length]!;
    onTabChange(next);
    document.getElementById(`autopilot-tab-${next}`)?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={gt`Autopilot views`}
      onKeyDown={onKeyDown}
      className="flex shrink-0 gap-1 border-b px-(--workspace-gutter-start)"
    >
      {TABS.map((value) => (
        <button
          key={value}
          id={`autopilot-tab-${value}`}
          type="button"
          role="tab"
          aria-selected={value === tab}
          aria-controls="autopilot-tabpanel"
          tabIndex={value === tab ? 0 : -1}
          onClick={() => onTabChange(value)}
          className={cn(
            "-mb-px cursor-pointer border-b-2 px-3 py-2 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            value === tab
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          <TabLabel tab={value} />
        </button>
      ))}
    </div>
  );
}

function AutopilotSummary({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const formatTime = useAutopilotTime();
  const lastTick = formatTime(snapshot.lastTickAt);
  const today = snapshot.stepsToday.toLocaleString();
  const total = snapshot.stepsTotal.toLocaleString();
  return (
    <p className="hidden min-w-0 truncate text-muted-foreground text-xs sm:block">
      {lastTick === null ? null : (
        <>
          <T>
            last tick <Var>{lastTick}</Var>
          </T>
          {" · "}
        </>
      )}
      <T>
        <Var>{today}</Var> steps today · <Var>{total}</Var> total
      </T>
    </p>
  );
}

/** The autopilot's page: what needs the user, the lanes, the queue, builds and checks. */
export function AutopilotPage({
  tab,
  onTabChange,
}: {
  readonly tab: AutopilotTab;
  readonly onTabChange: (tab: AutopilotTab) => void;
}) {
  const gt = useGT();
  const { environmentId, snapshot, canAct } = useAutopilotEnvironment();
  const setPaused = useAutopilotCommand(autopilotEnvironment.setPaused, environmentId);
  const postComment = useAutopilotCommand(autopilotEnvironment.postComment, environmentId);
  const launchBuild = useAutopilotCommand(autopilotEnvironment.launchBuild, environmentId);
  const releaseLane = useAutopilotCommand(autopilotEnvironment.releaseLane, environmentId);
  const available = snapshot !== null && snapshot.availability === "available";

  const launch = (buildId: string) => void launchBuild.start(buildId, { buildId });
  const isLaunching = (buildId: string) => launchBuild.isPending(buildId);
  // Releasing ends the lane's agent sessions mid-run, so it asks first.
  const confirmReleaseLane = async (worker: string) => {
    const confirmed = await requestConfirmDialog(
      gt`Release lane ${{ worker }}?
This stops the lane's agent sessions and unassigns its ticket, so the autopilot can start new work there.`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    await releaseLane.start(worker, { worker });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("autopilot", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className={available ? undefined : "border-b"}>
          <WorkspaceBreadcrumb ariaLabel={gt`Autopilot breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Autopilot</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {available ? (
            <>
              {snapshot.paused ? (
                <Badge variant="warning">
                  <T context="autopilot state">Paused</T>
                </Badge>
              ) : (
                <Badge variant="success">
                  <T context="autopilot state">Running</T>
                </Badge>
              )}
              <AutopilotSummary snapshot={snapshot} />
              <div className="min-w-0 flex-1" />
              {canAct ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="[-webkit-app-region:no-drag]"
                  disabled={setPaused.isPending("paused")}
                  onClick={() => void setPaused.start("paused", { paused: !snapshot.paused })}
                >
                  {snapshot.paused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
                  {snapshot.paused ? (
                    <T context="verb, resumes the autopilot">Resume</T>
                  ) : (
                    <T context="verb, pauses the autopilot">Pause</T>
                  )}
                </Button>
              ) : null}
            </>
          ) : null}
        </WorkspacePageHeader>
        {available ? (
          <>
            <AutopilotTabs tab={tab} onTabChange={onTabChange} />
            <div
              id="autopilot-tabpanel"
              role="tabpanel"
              aria-labelledby={`autopilot-tab-${tab}`}
              className="topbar-scroll-fade flex-1 overflow-y-auto"
            >
              <WorkspacePageContainer width="expanded" className="gap-6 pt-5">
                {tab === "work" ? (
                  <>
                    <StaleNotice section={snapshot.sections.autopilot} />
                    <NeedsYouCards
                      snapshot={snapshot}
                      actions={{
                        canAct,
                        launchBuild: launch,
                        isLaunching,
                        markWorks: (fb) =>
                          void postComment.start(`works:${fb}`, { fb, body: "works" }),
                        isMarkingWorks: (fb) => postComment.isPending(`works:${fb}`),
                      }}
                    />
                    <div className="grid items-start gap-6 lg:grid-cols-2">
                      <DailyBuildCard snapshot={snapshot} environmentId={environmentId} />
                      <DoctorCard snapshot={snapshot} />
                    </div>
                    <PullRequestsCard snapshot={snapshot} />
                    <LanesTable
                      snapshot={snapshot}
                      actions={{
                        canAct,
                        releaseLane: (worker) => void confirmReleaseLane(worker),
                        isReleasing: releaseLane.isPending,
                      }}
                    />
                    <UpNextList snapshot={snapshot} />
                  </>
                ) : tab === "builds" ? (
                  <BuildsTab
                    snapshot={snapshot}
                    canAct={canAct}
                    launchBuild={launch}
                    isLaunching={isLaunching}
                  />
                ) : (
                  <>
                    <NightlyCard snapshot={snapshot} />
                    <ChecksTab snapshot={snapshot} />
                  </>
                )}
              </WorkspacePageContainer>
            </div>
          </>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                <T>The autopilot is not available</T>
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
