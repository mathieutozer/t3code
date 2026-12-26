import { laneRows, type LaneRow } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, useGT, Var } from "gt-react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { CARD_CLASS, SectionHeading, ticketLabel, useAutopilotTime } from "./autopilotShared";

const STATUS_TONE: Record<LaneRow["status"], { dot: string; text: string }> = {
  held: { dot: "bg-warning", text: "text-warning-foreground" },
  working: { dot: "bg-info", text: "text-info-foreground" },
  free: { dot: "bg-muted-foreground/50", text: "text-muted-foreground" },
  unknown: { dot: "bg-muted-foreground/30", text: "text-muted-foreground" },
};

function LaneStatus({ status }: { readonly status: LaneRow["status"] }) {
  const tone = STATUS_TONE[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5", tone.text)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", tone.dot)} />
      {status === "held" ? (
        <T context="lane status">Held</T>
      ) : status === "working" ? (
        <T context="lane status">Working</T>
      ) : status === "free" ? (
        <T context="lane status">Free</T>
      ) : (
        <T context="lane status">Unknown</T>
      )}
    </span>
  );
}

/** A session state the autopilot reports; one it does not know shows as it is. */
function SessionState({ state }: { readonly state: string }) {
  switch (state) {
    case "blocked":
      return (
        <span className="text-info-foreground">
          <T>Blocked on a prompt</T>
        </span>
      );
    case "working":
      return <T context="agent session state">Working</T>;
    case "idle":
      return <T context="agent session state">Idle</T>;
    default:
      return <span className="font-mono">{state}</span>;
  }
}

const Empty = () => <span className="text-muted-foreground/60">–</span>;

/** The lane's ticket id and title, or a dash when it has none. */
function LaneTicket({ row }: { readonly row: LaneRow }) {
  if (row.fb === null) return <Empty />;
  return (
    <>
      <span className="font-mono text-muted-foreground">{ticketLabel(row.fb)}</span> {row.title}
    </>
  );
}

/** The ticket's pull request and when its latest build was made. */
function LanePrBuild({ row, prUrl }: { readonly row: LaneRow; readonly prUrl: string | null }) {
  const formatTime = useAutopilotTime();
  if (row.fb === null) return <Empty />;
  const buildTime = formatTime(row.buildAt);
  return (
    <>
      {row.prNumber === null ? (
        <span className="text-muted-foreground">
          <T>No PR yet</T>
        </span>
      ) : prUrl === null ? (
        <span>#{row.prNumber}</span>
      ) : (
        <a
          href={prUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="underline-offset-2 hover:underline"
        >
          #{row.prNumber}
        </a>
      )}
      {buildTime === null ? null : (
        <span className="text-muted-foreground">
          {" · "}
          <T>
            built <Var>{buildTime}</Var>
          </T>
        </span>
      )}
    </>
  );
}

function ReleaseLaneButton({
  row,
  actions,
}: {
  readonly row: LaneRow;
  readonly actions: LaneActions;
}) {
  const gt = useGT();
  if (row.status !== "held") return null;
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={gt`Release lane ${{ worker: row.worker }}`}
      disabled={!actions.canAct || actions.isReleasing(row.worker)}
      onClick={() => actions.releaseLane(row.worker)}
    >
      <T context="verb, frees an autopilot lane">Release</T>
    </Button>
  );
}

/**
 * The lanes on a phone: one stacked row per lane, with the worker and its status first, then the
 * ticket, the session and the PR, so nothing needs a sideways scroll.
 */
function LanesList({
  rows,
  prUrl,
  actions,
}: {
  readonly rows: ReadonlyArray<LaneRow>;
  readonly prUrl: (fb: number | null) => string | null;
  readonly actions: LaneActions;
}) {
  const gt = useGT();
  return (
    <ul aria-label={gt`Lanes`} className={cn(CARD_CLASS, "divide-y divide-border/50 text-xs")}>
      {rows.map((row) => (
        <li key={row.worker} aria-label={row.worker} className="flex flex-col gap-1 px-3.5 py-2.5">
          <div className="flex min-h-6 items-center gap-2">
            <span className="font-mono">{row.worker}</span>
            <LaneStatus status={row.status} />
            <span className="min-w-0 flex-1" />
            <ReleaseLaneButton row={row} actions={actions} />
          </div>
          {row.fb === null ? null : (
            <p className="break-words leading-relaxed">
              <LaneTicket row={row} />
            </p>
          )}
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span data-slot="lane-session" className="min-w-0">
              <span className="text-muted-foreground">
                <T context="agent session, table column">Session</T>
              </span>{" "}
              {row.sessionState === null ? <Empty /> : <SessionState state={row.sessionState} />}
            </span>
            {row.fb === null ? null : (
              <span className="min-w-0">
                <LanePrBuild row={row} prUrl={prUrl(row.fb)} />
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export interface LaneActions {
  readonly canAct: boolean;
  /** Asks to confirm, then runs `storyforge-autopilot release <worker>`. */
  readonly releaseLane: (worker: string) => void;
  readonly isReleasing: (worker: string) => boolean;
}

/**
 * One row per autopilot lane (w1–w7, triage, nightly). A held lane can be released: its sessions
 * stop and its ticket goes back to the queue.
 */
export function LanesTable({
  snapshot,
  actions,
}: {
  readonly snapshot: AutopilotSnapshot;
  readonly actions: LaneActions;
}) {
  const gt = useGT();
  // Six columns do not fit a phone; there each lane stacks into a compact row instead.
  const stacked = useMediaQuery("max-sm");
  const rows = laneRows(snapshot);
  const busy = rows.filter((row) => row.fb !== null).length;
  const free = rows.filter((row) => row.status === "free").length;
  const prUrl = (fb: number | null) =>
    fb === null ? null : (snapshot.tickets.find((ticket) => ticket.fb === fb)?.prUrl ?? null);
  return (
    <section aria-labelledby="autopilot-lanes" className="flex flex-col gap-2.5">
      <SectionHeading id="autopilot-lanes" aside={gt`${{ busy }} busy · ${{ free }} free`}>
        <T>Lanes</T>
      </SectionHeading>
      {stacked ? (
        <LanesList rows={rows} prUrl={prUrl} actions={actions} />
      ) : (
        <div className={cn(CARD_CLASS, "overflow-hidden")}>
          <Table aria-label={gt`Lanes`} className="min-w-[40rem] table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="w-[9%]">
                  <T context="autopilot lane, table column">Lane</T>
                </TableHead>
                <TableHead scope="col" className="w-[11%]">
                  <T context="table column">Status</T>
                </TableHead>
                <TableHead scope="col" className="w-[30%]">
                  <T context="table column">Ticket</T>
                </TableHead>
                <TableHead scope="col" className="w-[18%]">
                  <T context="agent session, table column">Session</T>
                </TableHead>
                <TableHead scope="col" className="w-[20%]">
                  <T context="table column, pull request and build">PR · build</T>
                </TableHead>
                <TableHead scope="col" className="w-[12%]">
                  <span className="sr-only">
                    <T context="table column">Actions</T>
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.worker}>
                  <TableHead scope="row">
                    <span className="font-mono font-normal">{row.worker}</span>
                  </TableHead>
                  <TableCell>
                    <LaneStatus status={row.status} />
                  </TableCell>
                  <TableCell>
                    <span className="block truncate">
                      <LaneTicket row={row} />
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="block truncate">
                      {row.sessionState === null ? (
                        <Empty />
                      ) : (
                        <SessionState state={row.sessionState} />
                      )}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="block truncate">
                      <LanePrBuild row={row} prUrl={prUrl(row.fb)} />
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <ReleaseLaneButton row={row} actions={actions} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
