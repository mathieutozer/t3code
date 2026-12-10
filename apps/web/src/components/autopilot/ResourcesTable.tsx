import {
  isReleasableLease,
  leaseTimeLeft,
  resourceRows,
  type ResourceRow,
} from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot, PoolLease } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { CARD_CLASS, SectionHeading } from "./autopilotShared";

const STATUS_TONE: Record<ResourceRow["status"], { dot: string; text: string }> = {
  "in-use": { dot: "bg-info", text: "text-info-foreground" },
  available: { dot: "bg-success", text: "text-success-foreground" },
  unhealthy: { dot: "bg-destructive", text: "text-destructive-foreground" },
  drained: { dot: "bg-muted-foreground/50", text: "text-muted-foreground" },
  offline: { dot: "bg-muted-foreground/30", text: "text-muted-foreground" },
  other: { dot: "bg-muted-foreground/30", text: "text-muted-foreground" },
};

function ResourceStatus({ row }: { readonly row: ResourceRow }) {
  const tone = STATUS_TONE[row.status];
  return (
    <span className={cn("inline-flex items-center gap-1.5", tone.text)}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
      {row.status === "in-use" ? (
        <T context="build resource state">In use</T>
      ) : row.status === "available" ? (
        <T context="build resource state">Available</T>
      ) : row.status === "unhealthy" ? (
        <T context="build resource state">Unhealthy</T>
      ) : row.status === "drained" ? (
        <T context="build resource state">Drained</T>
      ) : row.status === "offline" ? (
        <T context="build resource state">Offline</T>
      ) : (
        <span className="font-mono">{row.state}</span>
      )}
    </span>
  );
}

function useTimeLeft(): (lease: PoolLease) => string {
  const gt = useGT();
  return (lease) => {
    const { hours, minutes } = leaseTimeLeft(lease);
    return hours === 0 ? gt`${{ minutes }} min left` : gt`${{ hours }} h ${{ minutes }} min left`;
  };
}

const Empty = () => <span className="text-muted-foreground/60">–</span>;

/** Every pool resource: its state, the lease holding it, and the pool's detail. */
export function ResourcesTable({
  snapshot,
  canAct,
  releaseLease,
  isReleasing,
}: {
  readonly snapshot: AutopilotSnapshot;
  readonly canAct: boolean;
  readonly releaseLease: (leaseId: string) => void;
  readonly isReleasing: (leaseId: string) => boolean;
}) {
  const gt = useGT();
  const timeLeft = useTimeLeft();
  const rows = resourceRows(snapshot);
  return (
    <section aria-labelledby="build-resources-table" className="flex flex-col gap-2.5">
      <SectionHeading id="build-resources-table">
        <T>Resources</T>
      </SectionHeading>
      <div className={cn(CARD_CLASS, "overflow-hidden")}>
        <Table aria-label={gt`Resources`} className="min-w-[44rem] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-[24%]">
                <T context="build resource, table column">Resource</T>
              </TableHead>
              <TableHead scope="col" className="w-[13%]">
                <T context="table column">State</T>
              </TableHead>
              <TableHead scope="col" className="w-[38%]">
                <T context="build resource lease holder, table column">Used by</T>
              </TableHead>
              <TableHead scope="col" className="w-[25%]">
                <T context="table column">Detail</T>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableHead scope="row">
                  <span className="whitespace-normal break-all font-mono font-normal">
                    {row.id}
                  </span>
                </TableHead>
                <TableCell>
                  <ResourceStatus row={row} />
                </TableCell>
                <TableCell>
                  {row.lease === null ? (
                    <Empty />
                  ) : (
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1 whitespace-normal break-words text-muted-foreground">
                        {row.lease.purpose} · {timeLeft(row.lease)}
                      </span>
                      {isReleasableLease(row.lease) ? (
                        <Button
                          size="xs"
                          variant="outline"
                          className="shrink-0"
                          disabled={!canAct || isReleasing(row.lease.id)}
                          onClick={() => {
                            if (row.lease !== null) releaseLease(row.lease.id);
                          }}
                        >
                          <T context="verb, ends a build resource lease">Release</T>
                        </Button>
                      ) : (
                        <span className="shrink-0">{row.lease.owner}</span>
                      )}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  {row.detail === "" ? (
                    <Empty />
                  ) : (
                    <span className="whitespace-normal break-words text-muted-foreground">
                      {row.detail}
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
