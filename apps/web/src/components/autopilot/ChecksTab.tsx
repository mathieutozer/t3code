import { latestChecks } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, Var } from "gt-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { CARD_CLASS, StaleNotice, ticketLabel, useAutopilotDateTime } from "./autopilotShared";

/** The newest check result per ticket, with the step that failed. */
export function ChecksTab({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const formatTime = useAutopilotDateTime();
  const checks = latestChecks(snapshot.checks);
  return (
    <div className="flex flex-col gap-3">
      <StaleNotice section={snapshot.sections.checks} />
      {checks.length === 0 ? (
        <p className={cn(CARD_CLASS, "px-3.5 py-3 text-muted-foreground text-xs")}>
          <T>No checks yet.</T>
        </p>
      ) : (
        <ul className={cn(CARD_CLASS, "divide-y divide-border/50")}>
          {checks.map((check) => {
            const time = formatTime(check.finishedAt);
            return (
              <li key={check.id} className="flex items-center gap-3 px-3.5 py-2.5 text-xs">
                <span className="w-16 shrink-0 font-mono text-muted-foreground">
                  {check.fb === null ? check.id : ticketLabel(check.fb)}
                </span>
                {check.ok ? (
                  <Badge variant="success">
                    <T context="check result">Passed</T>
                  </Badge>
                ) : (
                  <Badge variant="error">
                    <T context="check result">Failed</T>
                  </Badge>
                )}
                <span className="min-w-0 flex-1 truncate">
                  {check.ok || check.failedStep === null ? null : (
                    <T>
                      Failed at <Var>{check.failedStep}</Var>
                    </T>
                  )}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {check.platform}
                  {time === null ? null : <> · {time}</>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
