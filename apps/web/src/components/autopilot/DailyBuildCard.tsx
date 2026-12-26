import { dailyCard, type DailyStepRow } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotDailyState, AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, Var } from "gt-react";
import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "../../lib/utils";
import { autopilotEnvironment } from "../../state/autopilot";
import { useEnvironmentQuery } from "../../state/query";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import {
  CARD_CLASS,
  ExpandableText,
  SectionHeading,
  StaleNotice,
  useAutopilotDateTime,
  useAutopilotNow,
} from "./autopilotShared";

function StepLabel({ step }: { readonly step: DailyStepRow }) {
  switch (step.kind) {
    case "mac":
      return <T context="daily build step">Mac release</T>;
    case "app-store":
      return <T context="daily build step">App Store</T>;
    case "testflight":
      return <T context="daily build step">TestFlight</T>;
    case "web":
      return <T context="daily build step">Web</T>;
    case "other":
      return <span className="font-mono">{step.id}</span>;
  }
}

/** The status word the daily wrote, in words when it is a known one. */
function DailyStepStatus({ step }: { readonly step: DailyStepRow }) {
  const variant = step.ok === true ? "success" : step.ok === false ? "error" : "outline";
  const label =
    step.status === "published" ? (
      <T context="daily build step status">Published</T>
    ) : step.status === "failed" ? (
      <T context="daily build step status">Failed</T>
    ) : step.status === "skipped" ? (
      <T context="daily build step status">Skipped</T>
    ) : step.status === "deployed" ? (
      <T context="daily build step status">Deployed</T>
    ) : (
      <span className="font-mono">{step.status}</span>
    );
  return <Badge variant={variant}>{label}</Badge>;
}

function DailyStateBadge({ state, failed }: { state: AutopilotDailyState; failed: boolean }) {
  switch (state) {
    case "ran":
      return failed ? (
        <Badge variant="warning">
          <T context="daily build result">Some steps failed</T>
        </Badge>
      ) : (
        <Badge variant="success">
          <T context="daily build result">All published</T>
        </Badge>
      );
    case "running":
      return (
        <Badge variant="info">
          <T context="daily build state">Running</T>
        </Badge>
      );
    case "due":
      return (
        <Badge variant="outline">
          <T context="daily build state">Not run yet today</T>
        </Badge>
      );
    case "missed":
      return (
        <Badge variant="error">
          <T context="daily build state">Did not run today</T>
        </Badge>
      );
    case "unknown":
      return null;
  }
}

/** The last 40 lines of the daily's two logs, read from the server when opened. */
function DailyLogs({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const query = useEnvironmentQuery(autopilotEnvironment.dailyLogs({ environmentId, input: {} }));
  const logs = query.data;
  if (logs === null) {
    return (
      <p className="text-muted-foreground text-xs">
        <T>Reading the logs…</T>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {(
        [
          ["stdout", logs.stdout],
          ["stderr", logs.stderr],
        ] as const
      ).map(([name, lines]) => (
        <div key={name} className="flex min-w-0 flex-col gap-1">
          <p className="font-mono text-muted-foreground text-xs">storyforge-daily.{name}.log</p>
          {lines.length === 0 ? (
            <p className="text-muted-foreground text-xs">
              <T>Empty or missing.</T>
            </p>
          ) : (
            <pre className="max-h-72 overflow-auto whitespace-pre rounded-md bg-muted/40 px-2.5 py-2 font-mono text-2xs leading-relaxed text-foreground/90">
              {lines.join("\n")}
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}

/** The daily release: when it ran, the version and commit, and each step's result. */
export function DailyBuildCard({
  snapshot,
  environmentId,
}: {
  readonly snapshot: AutopilotSnapshot;
  readonly environmentId: EnvironmentId | null;
}) {
  const now = useAutopilotNow();
  const formatDateTime = useAutopilotDateTime();
  const [logsOpen, setLogsOpen] = useState(false);
  const logsId = useId();
  const card = dailyCard(snapshot, now);
  const ranAt = formatDateTime(card?.at ?? null);
  return (
    <section aria-labelledby="autopilot-daily" className="flex flex-col gap-2.5">
      <SectionHeading
        id="autopilot-daily"
        aside={
          ranAt === null ? undefined : (
            <T>
              last run <Var>{ranAt}</Var>
            </T>
          )
        }
      >
        <T>Daily build</T>
      </SectionHeading>
      <StaleNotice section={snapshot.sections.daily} />
      {card === null ? (
        <p className={cn(CARD_CLASS, "px-3.5 py-3 text-muted-foreground text-xs")}>
          <T>No daily build has run yet.</T>
        </p>
      ) : (
        <div className={cn(CARD_CLASS, "flex flex-col")}>
          {card.state === "missed" ? (
            <Alert role="status" variant="error" size="compact" className="m-2.5 mb-0 w-auto">
              <TriangleAlertIcon />
              <AlertTitle>
                <T>The daily build did not run today</T>
              </AlertTitle>
              <AlertDescription>
                <T>It starts at 05:30 on the Studio. The last run below is from an earlier day.</T>
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3.5 pt-3 pb-2 text-xs">
            <DailyStateBadge state={card.state} failed={card.failed} />
            {card.version === null ? null : (
              <span className="font-medium">
                <T>
                  Version <Var>{card.version}</Var>
                </T>
              </span>
            )}
            {card.head === null ? null : (
              <span className="font-mono text-muted-foreground">{card.head}</span>
            )}
          </div>
          <ul className="divide-y divide-border/50 border-border/50 border-t">
            {card.steps.map((step) => (
              <li
                key={step.id}
                className="grid grid-cols-[8rem_auto_minmax(0,1fr)] items-start gap-3 px-3.5 py-2 text-xs"
              >
                <span className="pt-0.5">
                  <StepLabel step={step} />
                </span>
                <DailyStepStatus step={step} />
                {step.summary === null ? (
                  <span />
                ) : (
                  <ExpandableText summary={step.summary} full={step.message} />
                )}
              </li>
            ))}
          </ul>
          {environmentId === null ? null : (
            <div className="flex flex-col gap-2 border-border/50 border-t px-3.5 py-2">
              <button
                type="button"
                aria-expanded={logsOpen}
                aria-controls={logsId}
                onClick={() => setLogsOpen((open) => !open)}
                className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-sm text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <ChevronDownIcon
                  aria-hidden
                  className={cn("size-3.5 transition-transform", logsOpen && "rotate-180")}
                />
                {logsOpen ? <T>Hide logs</T> : <T>Show logs</T>}
              </button>
              {logsOpen ? (
                <div id={logsId}>
                  <DailyLogs environmentId={environmentId} />
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
