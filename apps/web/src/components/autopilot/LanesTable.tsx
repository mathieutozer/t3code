import { laneRows, type LaneRow } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";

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
  const formatTime = useAutopilotTime();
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
            {rows.map((row) => {
              const url = prUrl(row.fb);
              const buildTime = formatTime(row.buildAt);
              return (
                <TableRow key={row.worker}>
                  <TableHead scope="row">
                    <span className="font-mono font-normal">{row.worker}</span>
                  </TableHead>
                  <TableCell>
                    <LaneStatus status={row.status} />
                  </TableCell>
                  <TableCell>
                    <span className="block truncate">
                      {row.fb === null ? (
                        <Empty />
                      ) : (
                        <>
                          <span className="font-mono text-muted-foreground">
                            {ticketLabel(row.fb)}
                          </span>{" "}
                          {row.title}
                        </>
                      )}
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
                      {row.fb === null ? (
                        <Empty />
                      ) : (
                        <>
                          {row.prNumber === null ? (
                            <span className="text-muted-foreground">
                              <T>No PR yet</T>
                            </span>
                          ) : url === null ? (
                            <span>#{row.prNumber}</span>
                          ) : (
                            <a
                              href={url}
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
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    {row.status === "held" ? (
                      <Button
                        size="xs"
                        variant="outline"
                        aria-label={gt`Release lane ${{ worker: row.worker }}`}
                        disabled={!actions.canAct || actions.isReleasing(row.worker)}
                        onClick={() => actions.releaseLane(row.worker)}
                      >
                        <T context="verb, frees an autopilot lane">Release</T>
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
