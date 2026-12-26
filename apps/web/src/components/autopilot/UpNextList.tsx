import { upNext } from "@t3tools/client-runtime/autopilot/viewModel";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { T } from "gt-react";

import { cn } from "../../lib/utils";
import { CARD_CLASS, SectionHeading, ticketLabel } from "./autopilotShared";

/** New tickets the autopilot picks up next, oldest first. */
export function UpNextList({ snapshot }: { readonly snapshot: AutopilotSnapshot }) {
  const tickets = upNext(snapshot);
  return (
    <section aria-labelledby="autopilot-up-next" className="flex flex-col gap-2.5">
      <SectionHeading id="autopilot-up-next" aside={tickets.length}>
        <T>Up next</T>
      </SectionHeading>
      {tickets.length === 0 ? (
        <p className={cn(CARD_CLASS, "px-3.5 py-3 text-muted-foreground text-xs")}>
          <T>Nothing queued.</T>
        </p>
      ) : (
        <ol className={cn(CARD_CLASS, "divide-y divide-border/50")}>
          {tickets.map((ticket) => (
            <li key={ticket.fb} className="flex flex-col gap-1 px-3.5 py-2.5">
              <div className="flex items-baseline gap-2 text-muted-foreground text-xs">
                <span className="font-mono">{ticketLabel(ticket.fb)}</span>
                <span>
                  <T context="ticket phase">New</T>
                </span>
              </div>
              <p className="text-xs leading-relaxed">{ticket.title}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
