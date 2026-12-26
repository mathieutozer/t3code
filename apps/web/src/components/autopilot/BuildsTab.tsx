import { buildsNewestFirst } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotBuild, AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, useGT } from "gt-react";
import { GlobeIcon, MonitorIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { CARD_CLASS, StaleNotice, ticketLabel, useAutopilotDateTime } from "./autopilotShared";

function BuildKind({ kind }: { readonly kind: AutopilotBuild["kind"] }) {
  return kind === "mac" ? <T context="build platform">Mac</T> : <T context="build platform">web</T>;
}

/** Builds newest first. Mac builds launch on the Studio; a web build shows its address. */
export function BuildsTab({
  snapshot,
  canAct,
  launchBuild,
  isLaunching,
}: {
  readonly snapshot: AutopilotSnapshot;
  readonly canAct: boolean;
  readonly launchBuild: (buildId: string) => void;
  readonly isLaunching: (buildId: string) => boolean;
}) {
  const gt = useGT();
  const formatTime = useAutopilotDateTime();
  const builds = buildsNewestFirst(snapshot.builds);
  return (
    <div className="flex flex-col gap-3">
      <StaleNotice section={snapshot.sections.builds} />
      {builds.length === 0 ? (
        <p className={cn(CARD_CLASS, "px-3.5 py-3 text-muted-foreground text-xs")}>
          <T>No builds yet.</T>
        </p>
      ) : (
        <ul aria-label={gt`Builds`} className={cn(CARD_CLASS, "divide-y divide-border/50")}>
          {builds.map((build) => {
            const Icon = build.kind === "mac" ? MonitorIcon : GlobeIcon;
            return (
              <li key={build.id} className="flex items-center gap-3 p-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-info/10 text-info">
                  <Icon aria-hidden className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-xs">{build.branch}</p>
                  <p className="truncate text-muted-foreground text-xs">
                    {build.app} · <BuildKind kind={build.kind} /> · {formatTime(build.createdAt)}
                    {build.fb === null ? null : <> · {ticketLabel(build.fb)}</>}
                  </p>
                </div>
                {build.kind === "mac" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canAct || isLaunching(build.id)}
                    onClick={() => launchBuild(build.id)}
                  >
                    <T>Launch on Mac Studio</T>
                  </Button>
                ) : build.webUrl === null ? null : (
                  <span className="shrink-0 select-all font-mono text-muted-foreground text-xs">
                    {build.webUrl}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
