import { deployRows, type DeployRow } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { Plural, T, Var } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import {
  CARD_CLASS,
  SectionHeading,
  StaleNotice,
  useAutopilotNow,
  useTimeAgo,
} from "./autopilotShared";

function DeployStatus({ row }: { readonly row: DeployRow }) {
  switch (row.status) {
    case "deployed":
      return (
        <Badge variant="success">
          <T context="Fly app status">Deployed</T>
        </Badge>
      );
    case "suspended":
      // No machine running: Fly stopped the idle app and starts it on the next request.
      return (
        <Badge variant="outline">
          <T context="Fly app status: no machine is running; Fly starts one on the next request">
            Asleep
          </T>
        </Badge>
      );
    case "pending":
      return (
        <Badge variant="info">
          <T context="Fly app status">Pending</T>
        </Badge>
      );
    default:
      return (
        <Badge variant="outline">
          <span className="font-mono">{row.status}</span>
        </Badge>
      );
  }
}

function WebDeploy({ web }: { readonly web: NonNullable<DeployRow["web"]> }) {
  const behind = web.behind;
  return (
    <div className="flex flex-col gap-1 ps-0.5 text-muted-foreground">
      {web.sha.length === 0 ? null : (
        <span>
          <span className="font-mono">{web.sha.slice(0, 10)}</span>
          {behind === null ? null : behind === 0 ? (
            <>
              {" · "}
              <T>up to date with main</T>
            </>
          ) : (
            <>
              {" · "}
              <T>
                main is <Var>{behind}</Var>{" "}
                <Plural n={behind} one="commit">
                  commits
                </Plural>{" "}
                ahead
              </T>
            </>
          )}
        </span>
      )}
      {web.heldBack === null ? null : (
        <span className="inline-flex min-w-0 items-start gap-1.5 text-warning-foreground">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            <T>
              Held back: <Var>{web.heldBack}</Var>
            </T>
          </span>
        </span>
      )}
    </div>
  );
}

/** The Fly apps, newest deploy first, with the Merrimo web deploy's commit and any hold. */
export function DeploysCard({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const now = useAutopilotNow();
  const timeAgo = useTimeAgo();
  const rows = deployRows(snapshot);
  return (
    <section aria-labelledby="autopilot-deploys" className="flex flex-col gap-2.5">
      <SectionHeading id="autopilot-deploys">
        <T>Deploys</T>
      </SectionHeading>
      <StaleNotice section={snapshot.sections.deploys} />
      {rows.length === 0 ? (
        <p className={cn(CARD_CLASS, "px-3.5 py-3 text-muted-foreground text-xs")}>
          <T>No Fly apps to show.</T>
        </p>
      ) : (
        <ul className={cn(CARD_CLASS, "divide-y divide-border/50")}>
          {rows.map((row) => {
            const ago = timeAgo(row.deployedAt, now);
            return (
              <li key={row.name} className="flex flex-col gap-1 px-3.5 py-2 text-xs">
                <div className="flex items-center gap-3">
                  <span className="min-w-0 flex-1 truncate font-mono">{row.name}</span>
                  <DeployStatus row={row} />
                  <span className="w-20 shrink-0 text-end text-muted-foreground tabular-nums">
                    {ago}
                  </span>
                </div>
                {row.web === null ? null : <WebDeploy web={row.web} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
