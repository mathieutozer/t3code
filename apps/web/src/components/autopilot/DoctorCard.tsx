import { doctorCard } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, Var } from "gt-react";
import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import {
  CARD_CLASS,
  SectionHeading,
  StaleNotice,
  useAutopilotDateTime,
  useAutopilotNow,
  useTimeAgo,
} from "./autopilotShared";

/** The autopilot doctor's watchdog: its last check and alerts, and what waits on the user. */
export function DoctorCard({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const now = useAutopilotNow();
  const timeAgo = useTimeAgo();
  const formatDateTime = useAutopilotDateTime();
  const card = doctorCard(snapshot, now);
  const checked = timeAgo(card.checkedAt, now);
  const checkedAt = formatDateTime(card.checkedAt);
  return (
    <section aria-labelledby="autopilot-doctor" className="flex flex-col gap-2.5">
      <SectionHeading
        id="autopilot-doctor"
        aside={
          checked === null ? undefined : (
            <T>
              checked <Var>{checked}</Var>
            </T>
          )
        }
      >
        <T>Doctor</T>
      </SectionHeading>
      <StaleNotice section={snapshot.sections.doctor} />
      <div className={cn(CARD_CLASS, "flex flex-col gap-3 px-3.5 py-3 text-xs")}>
        {card.state === "stopped" ? (
          <Alert role="status" variant="warning" size="compact">
            <TriangleAlertIcon />
            <AlertTitle>
              <T>The watchdog is not running</T>
            </AlertTitle>
            <AlertDescription>
              {checkedAt === null ? null : (
                <T>
                  Its last check was at <Var>{checkedAt}</Var>.
                </T>
              )}
            </AlertDescription>
          </Alert>
        ) : card.state === "missing" ? (
          <p className="text-muted-foreground">
            <T>The watchdog has not written a check yet.</T>
          </p>
        ) : card.state === "clear" ? (
          <p className="inline-flex items-center gap-1.5 text-success-foreground">
            <CircleCheckIcon aria-hidden className="size-3.5" />
            <T>All clear</T>
          </p>
        ) : null}
        {card.alerts.length > 0 && card.state !== "missing" ? (
          <ul className="flex flex-col gap-1.5">
            {card.alerts.map((alert) => (
              <li key={alert} className="flex items-start gap-1.5">
                <TriangleAlertIcon
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                />
                <span className="min-w-0 break-words font-mono">{alert}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {card.waitingOnYou === null ? null : (
          <div className="flex flex-col gap-1.5 border-border/50 border-t pt-2.5">
            <h3 className="font-medium text-foreground">
              <T>Waiting on you</T>
            </h3>
            <div className="text-xs [&_p]:text-xs [&_li]:text-xs">
              <ChatMarkdown cwd={undefined} text={card.waitingOnYou} />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
