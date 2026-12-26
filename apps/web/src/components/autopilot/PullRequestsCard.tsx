import {
  pullRequestRows,
  reviewerHealth,
  type PullRequestRow,
} from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, useGT, Var } from "gt-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { CARD_CLASS, SectionHeading, StaleNotice, useAutopilotNow } from "./autopilotShared";

const VERDICT_EMOJI: Record<NonNullable<PullRequestRow["verdict"]>, string> = {
  green: "🟢",
  yellow: "🟡",
  red: "🔴",
};

function PullRequestState({ row }: { readonly row: PullRequestRow }) {
  switch (row.state) {
    case "ready":
      return (
        <Badge variant="success">
          <T context="pull request review state">Ready</T>
        </Badge>
      );
    case "needs-fixes":
      return (
        <Badge variant="error">
          <T context="pull request review state">Needs fixes</T>
        </Badge>
      );
    case "waiting":
      return (
        <Badge variant="outline">
          <T context="pull request review state">Waiting for review</T>
        </Badge>
      );
  }
}

function ReviewerStatus({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const now = useAutopilotNow();
  const health = reviewerHealth(snapshot, now);
  const tone =
    health.level === "alert"
      ? { dot: "bg-destructive", text: "text-destructive-foreground" }
      : health.level === "warning"
        ? { dot: "bg-warning", text: "text-warning-foreground" }
        : { dot: "bg-success", text: "text-muted-foreground" };
  const minutes = health.quietMinutes;
  const exitCode = health.lastExitCode;
  return (
    <span className={cn("ms-auto inline-flex items-center gap-1.5 font-normal text-xs", tone.text)}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
      {health.state === null ? (
        <T>Reviewer is not loaded in launchd</T>
      ) : exitCode !== null && exitCode !== 0 ? (
        <T>
          Reviewer last exited with <Var>{exitCode}</Var>
        </T>
      ) : minutes === null ? (
        <T>Reviewer has no log yet</T>
      ) : (
        <T>
          Reviewer log written <Var>{minutes}</Var> min ago
        </T>
      )}
    </span>
  );
}

/** Open Trippy PRs and where each stands with the AI reviewer, and the reviewer's health. */
export function PullRequestsCard({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const gt = useGT();
  const rows = pullRequestRows(snapshot);
  const ready = rows.filter((row) => row.state === "ready").length;
  return (
    <section aria-labelledby="autopilot-prs" className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <SectionHeading
          id="autopilot-prs"
          aside={gt`${{ open: rows.length }} open · ${{ ready }} ready`}
        >
          <T>Pull requests</T>
        </SectionHeading>
        <ReviewerStatus snapshot={snapshot} />
      </div>
      <StaleNotice section={snapshot.sections.prs} />
      {rows.length === 0 ? (
        <p className={cn(CARD_CLASS, "px-3.5 py-3 text-muted-foreground text-xs")}>
          <T>No open pull requests.</T>
        </p>
      ) : (
        <ul className={cn(CARD_CLASS, "divide-y divide-border/50")}>
          {rows.map((row) => (
            <li key={row.number} className="flex items-center gap-3 px-3.5 py-2 text-xs">
              <a
                href={row.url}
                target="_blank"
                rel="noreferrer"
                className="w-14 shrink-0 font-mono text-muted-foreground hover:text-foreground hover:underline"
              >
                #{row.number}
              </a>
              <a
                href={row.url}
                target="_blank"
                rel="noreferrer"
                className="min-w-0 flex-1 truncate hover:underline"
              >
                {row.title}
              </a>
              {row.draft ? (
                <Badge variant="outline">
                  <T context="pull request state">Draft</T>
                </Badge>
              ) : null}
              {row.verdict === null ? null : (
                <span
                  role="img"
                  aria-label={
                    row.verdict === "green"
                      ? gt`Approved`
                      : row.verdict === "yellow"
                        ? gt`Approved with comments`
                        : gt`Changes requested`
                  }
                  className="shrink-0"
                >
                  {VERDICT_EMOJI[row.verdict]}
                </span>
              )}
              <span className="shrink-0">
                <PullRequestState row={row} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
