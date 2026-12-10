import {
  isReleasableLease,
  leaseTimeLeft,
  resourceRows,
  type ResourceRow,
} from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot, PoolLease } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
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

interface LeaseActions {
  readonly canAct: boolean;
  readonly releaseLease: (leaseId: string) => void;
  readonly isReleasing: (leaseId: string) => boolean;
}

/** The lease holding a resource: its purpose and time left, and Release or the owner. */
function ResourceLease({
  row,
  canAct,
  releaseLease,
  isReleasing,
}: LeaseActions & { readonly row: ResourceRow }) {
  const timeLeft = useTimeLeft();
  if (row.lease === null) return <Empty />;
  const lease = row.lease;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 flex-1 whitespace-normal break-words text-muted-foreground">
        {lease.purpose} · {timeLeft(lease)}
      </span>
      {isReleasableLease(lease) ? (
        <Button
          size="xs"
          variant="outline"
          className="shrink-0"
          disabled={!canAct || isReleasing(lease.id)}
          onClick={() => releaseLease(lease.id)}
        >
          <T context="verb, ends a build resource lease">Release</T>
        </Button>
      ) : (
        <span className="shrink-0">{lease.owner}</span>
      )}
    </div>
  );
}

/**
 * The resources on a phone: one stacked row per resource, with its id and state first, then the
 * lease and the pool's detail, so nothing needs a sideways scroll.
 */
function ResourcesList({
  rows,
  ...actions
}: LeaseActions & { readonly rows: ReadonlyArray<ResourceRow> }) {
  const gt = useGT();
  return (
    <ul aria-label={gt`Resources`} className={cn(CARD_CLASS, "divide-y divide-border/50 text-xs")}>
      {rows.map((row) => (
        <li key={row.id} aria-label={row.id} className="flex flex-col gap-1 px-3.5 py-2.5">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 break-all font-mono">{row.id}</span>
            <span className="min-w-0 flex-1" />
            <span className="shrink-0">
              <ResourceStatus row={row} />
            </span>
          </div>
          {row.lease === null ? null : <ResourceLease row={row} {...actions} />}
          {row.detail === "" ? null : (
            <p className="break-words text-muted-foreground">{row.detail}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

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
  // Four columns do not fit a phone; there each resource stacks into a compact row instead.
  const stacked = useMediaQuery("max-sm");
  const rows = resourceRows(snapshot);
  return (
    <section aria-labelledby="build-resources-table" className="flex flex-col gap-2.5">
      <SectionHeading id="build-resources-table">
        <T>Resources</T>
      </SectionHeading>
      {stacked ? (
        <ResourcesList
          rows={rows}
          canAct={canAct}
          releaseLease={releaseLease}
          isReleasing={isReleasing}
        />
      ) : (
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
                    <ResourceLease
                      row={row}
                      canAct={canAct}
                      releaseLease={releaseLease}
                      isReleasing={isReleasing}
                    />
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
      )}
    </section>
  );
}
