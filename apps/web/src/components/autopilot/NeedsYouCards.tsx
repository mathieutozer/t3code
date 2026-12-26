import { needsYou, type NeedsYouItem } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot, AutopilotTicket } from "@t3tools/contracts/autopilot";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon, MonitorPlayIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { CARD_CLASS, SectionHeading, ticketLabel } from "./autopilotShared";

interface NeedsYouActions {
  readonly canAct: boolean;
  readonly launchBuild: (buildId: string) => void;
  readonly isLaunching: (buildId: string) => boolean;
  readonly markWorks: (fb: number) => void;
  readonly isMarkingWorks: (fb: number) => boolean;
}

const KIND_TONE: Record<NeedsYouItem["kind"], { border: string; text: string }> = {
  held: { border: "border-warning/40", text: "text-warning-foreground" },
  blocked: { border: "border-info/40", text: "text-info-foreground" },
  "needs-input": { border: "border-info/40", text: "text-info-foreground" },
};

function KindLabel({ kind }: { readonly kind: NeedsYouItem["kind"] }) {
  switch (kind) {
    case "held":
      return <T>Held · waiting for your test</T>;
    case "blocked":
      return <T>Session blocked on a prompt</T>;
    case "needs-input":
      return <T>Waiting for your input</T>;
  }
}

function KindDetail({ kind }: { readonly kind: NeedsYouItem["kind"] }) {
  switch (kind) {
    case "held":
      return <T>Lands after you mark it works.</T>;
    case "blocked":
      return <T>The agent asked a question and is waiting for an answer.</T>;
    case "needs-input":
      return <T>The autopilot needs a decision from you.</T>;
  }
}

function OpenTicketButton({ ticket }: { readonly ticket: AutopilotTicket | undefined }) {
  const url = ticket?.notionUrl ?? null;
  if (url === null) {
    return (
      <Button size="sm" variant="outline" disabled>
        <T context="verb, opens the ticket in Notion">Open ticket</T>
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      render={<a href={url} target="_blank" rel="noreferrer noopener" />}
    >
      <T context="verb, opens the ticket in Notion">Open ticket</T>
      <ExternalLinkIcon aria-hidden />
    </Button>
  );
}

function NeedsYouCard({
  item,
  ticket,
  actions,
}: {
  readonly item: NeedsYouItem;
  readonly ticket: AutopilotTicket | undefined;
  readonly actions: NeedsYouActions;
}) {
  const gt = useGT();
  const tone = KIND_TONE[item.kind];
  const prUrl = ticket?.prUrl ?? null;
  return (
    <article
      aria-label={ticketLabel(item.fb)}
      className={cn(CARD_CLASS, tone.border, "flex flex-col gap-2.5 p-3.5")}
    >
      <div className="flex items-baseline gap-2 text-xs">
        <span className={cn("font-mono", tone.text)}>{ticketLabel(item.fb)}</span>
        <span className={tone.text}>
          <KindLabel kind={item.kind} />
        </span>
        {item.worker === null ? null : (
          <span className="ml-auto text-muted-foreground">
            <T>
              lane <Var>{item.worker}</Var>
            </T>
          </span>
        )}
      </div>
      <p className="font-medium text-sm leading-snug">{item.title}</p>
      <p className="text-muted-foreground text-xs leading-relaxed">
        {item.prNumber === null ? null : (
          <>
            {prUrl === null ? (
              <span>#{item.prNumber}</span>
            ) : (
              <a
                href={prUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="text-foreground underline-offset-2 hover:underline"
                aria-label={gt`Pull request ${{ number: item.prNumber }}`}
              >
                #{item.prNumber}
              </a>
            )}
            {" · "}
          </>
        )}
        <KindDetail kind={item.kind} />
      </p>
      <div className="flex flex-wrap gap-2">
        {item.kind === "held" ? (
          <>
            <Button
              size="sm"
              disabled={
                !actions.canAct || item.buildId === null || actions.isLaunching(item.buildId)
              }
              onClick={() => {
                if (item.buildId !== null) actions.launchBuild(item.buildId);
              }}
            >
              <MonitorPlayIcon aria-hidden />
              <T>Launch build on Studio</T>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!actions.canAct || actions.isMarkingWorks(item.fb)}
              onClick={() => actions.markWorks(item.fb)}
            >
              <T>Mark works</T>
            </Button>
          </>
        ) : null}
        <OpenTicketButton ticket={ticket} />
      </div>
    </article>
  );
}

/** Tickets waiting on the user: held for a test, or a session blocked on a prompt. */
export function NeedsYouCards({
  snapshot,
  actions,
}: {
  readonly snapshot: AutopilotSnapshot;
  readonly actions: NeedsYouActions;
}) {
  const items = needsYou(snapshot);
  return (
    <section aria-labelledby="autopilot-needs-you" className="flex flex-col gap-2.5">
      <SectionHeading id="autopilot-needs-you" aside={items.length}>
        <T>Needs you</T>
      </SectionHeading>
      {items.length === 0 ? (
        <p className={cn(CARD_CLASS, "px-3.5 py-3 text-muted-foreground text-xs")}>
          <T>Nothing needs you right now.</T>
        </p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] gap-3">
          {items.map((item) => (
            <NeedsYouCard
              key={item.fb}
              item={item}
              ticket={snapshot.tickets.find((ticket) => ticket.fb === item.fb)}
              actions={actions}
            />
          ))}
        </div>
      )}
    </section>
  );
}
