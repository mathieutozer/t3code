import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  isReleasableLease,
  leasesForThread,
  type ThreadLease,
} from "@t3tools/client-runtime/autopilot/viewModel";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link, useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { T, useGT, Var } from "gt-react";
import { ChevronDownIcon, ServerIcon } from "lucide-react";
import { useRef } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { autopilotEnvironment, useAutopilotEnvironment } from "../../state/autopilot";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuerySelector } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { Badge } from "../ui/badge";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useAutopilotCommand, useLeaseHeldTime, useLeaseTimeLeft } from "./autopilotShared";
import { autopilotRunsOn, selectDefaultBranch } from "./ThreadLease.logic";

/**
 * The pool leases a thread holds, matched by its branch and worktree (see `leasesForThread`).
 * Empty unless the thread is on the environment that runs the autopilot.
 */
function useThreadLeases(threadRef: ScopedThreadRef): {
  readonly leases: ReadonlyArray<ThreadLease>;
  readonly environmentId: EnvironmentId | null;
  readonly canAct: boolean;
  readonly now: DateTime.Utc;
} {
  const { environmentId, snapshot, canAct } = useAutopilotEnvironment();
  const applies = autopilotRunsOn({ environmentId, snapshot }, threadRef.environmentId);
  const shell = useQuietThreadShell(applies ? threadRef : null);
  const project = useProject(
    shell === null ? null : scopeProjectRef(shell.environmentId, shell.projectId),
  );
  const projectRoot = project?.workspaceRoot ?? null;
  const branch = shell?.branch ?? null;
  const cwd = shell?.worktreePath ?? projectRoot;
  // The chat view holds this checkout's status already, so this adds no read. It tells whether the
  // thread's branch is the repository's default, which every thread on it would share. Only that is
  // selected, so edits that change file counts do not re-render the row or the chip.
  const defaultBranch = useEnvironmentQuerySelector(
    branch !== null && cwd !== null
      ? vcsEnvironment.status({ environmentId: threadRef.environmentId, input: { cwd } })
      : null,
    selectDefaultBranch,
  );
  const nowMinute = useNowMinute();
  const now = DateTime.makeUnsafe(Date.parse(`${nowMinute}Z`));
  const leases =
    applies && snapshot !== null && shell !== null
      ? leasesForThread(snapshot, {
          branch,
          defaultBranch,
          worktreePath: shell.worktreePath,
          projectRoot,
        })
      : [];
  return { leases, environmentId, canAct, now };
}

const BUILD_RESOURCES = "/build-resources";

function ThreadLeaseRow({
  match,
  now,
  canAct,
  releasing,
  onRelease,
}: {
  readonly match: ThreadLease;
  readonly now: DateTime.Utc;
  readonly canAct: boolean;
  readonly releasing: boolean;
  readonly onRelease: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const heldTime = useLeaseHeldTime();
  const timeLeft = useLeaseTimeLeft();
  const { lease, resourceId } = match;
  const openLabel = gt`Open Build resources`;
  return (
    <div
      role="group"
      aria-label={gt`Build resource ${{ resource: resourceId }}`}
      className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}
      ref={anchorRef}
    >
      <SharedTooltipTrigger
        // Resource ids are long and the card is narrow, so the tooltip names it in full.
        label={
          <span className="flex flex-col gap-0.5">
            <span>{resourceId}</span>
            <span className="text-muted-foreground">{openLabel}</span>
          </span>
        }
        render={
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="primary"
            panel
            render={<Link to={BUILD_RESOURCES} />}
          >
            <ServerIcon aria-hidden className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-info")} />
            <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
              <T>
                Using <Var>{resourceId}</Var>
              </T>
            </span>
            <span className="shrink-0 font-normal text-muted-foreground text-xs tabular-nums">
              {heldTime(lease, now)}
            </span>
          </ThreadDetailsControl>
        }
      />
      <span aria-hidden="true" className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
      <Menu>
        <SharedTooltipTrigger
          label={gt`Lease details`}
          render={
            <MenuTrigger
              render={
                <ThreadDetailsControl
                  aria-label={gt`Lease details`}
                  size="sm"
                  variant="ghost"
                  part="secondary"
                  panel
                />
              }
            />
          }
        >
          <ChevronDownIcon aria-hidden="true" className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
        </SharedTooltipTrigger>
        <MenuPopup align="end" anchor={anchorRef} className="w-(--anchor-width)">
          <MenuItem onClick={() => void navigate({ to: BUILD_RESOURCES })}>
            <span className="min-w-0 flex-1 whitespace-normal break-words">{lease.purpose}</span>
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
              {timeLeft(lease)}
            </span>
          </MenuItem>
          <MenuSeparator />
          {isReleasableLease(lease) && canAct ? (
            <MenuItem disabled={releasing} onClick={onRelease}>
              <T context="verb phrase, ends the build resource lease this thread holds">
                Release lease
              </T>
            </MenuItem>
          ) : (
            // Only the Studio's own leases can be released, and only with full access; otherwise
            // the item shows who holds the lease.
            <MenuItem disabled>
              <T>
                Held by <Var>{lease.owner}</Var>
              </T>
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
    </div>
  );
}

/** What the lease rows show and do; `ThreadLeaseRows` fills it in from the thread. */
export interface ThreadLeaseRowsViewProps {
  readonly leases: ReadonlyArray<ThreadLease>;
  readonly now: DateTime.Utc;
  /** Whether this session may run autopilot actions (full access). */
  readonly canAct: boolean;
  readonly isReleasing: (leaseId: string) => boolean;
  readonly onRelease: (leaseId: string) => void;
}

/** One split row per build resource lease, for the thread's Workspace card. */
export function ThreadLeaseRowsView({
  leases,
  now,
  canAct,
  isReleasing,
  onRelease,
}: ThreadLeaseRowsViewProps) {
  if (leases.length === 0) return null;
  return (
    <>
      {leases.map((match) => (
        <ThreadLeaseRow
          key={match.lease.id}
          match={match}
          now={now}
          canAct={canAct}
          releasing={isReleasing(match.lease.id)}
          onRelease={() => onRelease(match.lease.id)}
        />
      ))}
    </>
  );
}

/** One split row per build resource lease the thread holds, for the thread's Workspace card. */
export function ThreadLeaseRows({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { leases, environmentId, canAct, now } = useThreadLeases(threadRef);
  const releaseLease = useAutopilotCommand(autopilotEnvironment.releaseLease, environmentId);
  return (
    <ThreadLeaseRowsView
      leases={leases}
      now={now}
      canAct={canAct}
      isReleasing={releaseLease.isPending}
      onRelease={(leaseId) => void releaseLease.start(leaseId, { leaseId })}
    />
  );
}

/** A small pill naming the first build resource lease and how long it has been held. */
export function ThreadLeaseChipView({
  leases,
  now,
}: {
  readonly leases: ReadonlyArray<ThreadLease>;
  readonly now: DateTime.Utc;
}) {
  const gt = useGT();
  const heldTime = useLeaseHeldTime();
  const timeLeft = useLeaseTimeLeft();
  const first = leases[0];
  if (first === undefined) return null;
  const more = leases.length - 1;
  return (
    <SharedTooltipTrigger
      label={
        <span className="flex flex-col gap-0.5">
          {leases.map((match) => (
            <span key={match.lease.id}>
              {match.resourceId}: {match.lease.purpose} · {timeLeft(match.lease)}
            </span>
          ))}
        </span>
      }
      render={
        <Badge
          variant="info"
          data-thread-lease-chip=""
          className="shrink-0 gap-1.5 rounded-full px-2 tabular-nums max-sm:hidden"
          render={<Link to={BUILD_RESOURCES} />}
        />
      }
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-info" />
      <span className="sr-only">
        <T>Build resource in use:</T>{" "}
      </span>
      {first.resourceId} · {heldTime(first.lease, now)}
      {more > 0 ? (
        <span className="text-info-foreground/70">
          {gt({ context: "more build resources this thread holds" })`+${{ count: more }}`}
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}

/** A small pill in the thread header naming the build resource the thread holds. */
export function ThreadLeaseChip({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { leases, now } = useThreadLeases(threadRef);
  return <ThreadLeaseChipView leases={leases} now={now} />;
}
