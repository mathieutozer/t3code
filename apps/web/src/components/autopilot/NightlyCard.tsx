import { nightlyCard } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T, Var } from "gt-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import {
  CARD_CLASS,
  ExpandableText,
  SectionHeading,
  StaleNotice,
  useAutopilotDateTime,
  useAutopilotNow,
} from "./autopilotShared";

/** The newest nightly full-suite run on main: green or red, what failed, and the PR that broke it. */
export function NightlyCard({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const now = useAutopilotNow();
  const formatDateTime = useAutopilotDateTime();
  const card = nightlyCard(snapshot, now);
  const finished = formatDateTime(card?.finishedAt ?? null);
  return (
    <section aria-labelledby="autopilot-nightly" className="flex flex-col gap-2.5">
      <SectionHeading
        id="autopilot-nightly"
        aside={
          finished === null ? undefined : (
            <T>
              finished <Var>{finished}</Var>
            </T>
          )
        }
      >
        <T>Nightly tests</T>
      </SectionHeading>
      <StaleNotice section={snapshot.sections.nightly} />
      {card === null ? (
        <p className={cn(CARD_CLASS, "px-3.5 py-3 text-muted-foreground text-xs")}>
          <T>No nightly run has reported yet.</T>
        </p>
      ) : (
        <div className={cn(CARD_CLASS, "flex flex-col")}>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3.5 py-2.5 text-xs">
            {card.green ? (
              <Badge variant="success">
                <T context="nightly test run result">Green</T>
              </Badge>
            ) : (
              <Badge variant="error">
                <T context="nightly test run result">Red</T>
              </Badge>
            )}
            {card.stale ? (
              <Badge variant="warning">
                <T context="nightly test run is old">Stale</T>
              </Badge>
            ) : null}
            <span className="font-medium">{card.date}</span>
            {card.sha.length === 0 ? null : (
              <span className="font-mono text-muted-foreground">{card.sha.slice(0, 10)}</span>
            )}
          </div>
          {card.failures.length === 0 ? null : (
            <ul className="divide-y divide-border/50 border-border/50 border-t">
              {card.failures.map((failure) => (
                <li
                  key={failure.id}
                  className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-start gap-3 px-3.5 py-2 text-xs"
                >
                  <span className="truncate pt-px font-medium">{failure.module}</span>
                  <ExpandableText summary={failure.summary} full={failure.message} />
                </li>
              ))}
            </ul>
          )}
          {card.breaks.length === 0 ? null : (
            <ul className="flex flex-col gap-1.5 border-border/50 border-t px-3.5 py-2.5 text-xs">
              {card.breaks.map((item) => (
                <li key={`${item.culprit}:${item.subject}`} className="min-w-0 truncate">
                  <span className="text-muted-foreground">
                    <T>Broken by</T>
                  </span>{" "}
                  {item.prUrl === null ? (
                    <span className="font-mono">{item.culprit.slice(0, 10)}</span>
                  ) : (
                    <a
                      href={item.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono hover:underline"
                    >
                      #{item.pr}
                    </a>
                  )}{" "}
                  <span>{item.subject}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
