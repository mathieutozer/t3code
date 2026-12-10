import { badgeCounts } from "@t3tools/client-runtime/autopilot/viewModel";
import { useNavigate } from "@tanstack/react-router";
import { BotIcon, ServerIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { useAutopilotEnvironment } from "../../state/autopilot";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";

function AutopilotSidebarItem({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
            {icon}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

/** Autopilot and Build resources entries; hidden unless a connected environment runs the autopilot. */
export function AutopilotSidebarIcons() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { snapshot } = useAutopilotEnvironment();
  if (snapshot === null || snapshot.availability !== "available") return null;
  const { needsYou, resourcesAlert } = badgeCounts(snapshot);

  const open = (to: "/autopilot" | "/build-resources") => {
    if (isMobile) setOpenMobile(false);
    void navigate(to === "/autopilot" ? { to, search: { tab: "work" } } : { to });
  };

  return (
    <>
      <AutopilotSidebarItem
        icon={
          // Fills the button so the pill sits inside its overflow-hidden bounds. The glyph shifts
          // down-left a little to leave the top-right corner to the pill.
          <span className="relative grid size-8 place-items-center">
            <BotIcon className={cn("size-4", needsYou > 0 && "-translate-x-0.5 translate-y-0.5")} />
            {needsYou > 0 ? (
              // The warning surface is translucent, so an opaque backing keeps the count readable.
              <span
                data-autopilot-count
                className="pointer-events-none absolute top-0 right-0 rounded-full bg-sidebar-control-surface"
              >
                <span className="grid h-3.5 min-w-3.5 place-items-center rounded-full bg-warning-surface px-1 font-medium text-3xs text-warning-foreground tabular-nums leading-none">
                  {needsYou}
                </span>
              </span>
            ) : null}
          </span>
        }
        label={gt`Autopilot`}
        onClick={() => open("/autopilot")}
      />
      <AutopilotSidebarItem
        icon={
          <span className="relative grid size-4 place-items-center">
            <ServerIcon className="size-4" />
            {resourcesAlert === "dot" ? (
              <span
                aria-hidden="true"
                data-resources-alert="dot"
                className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning ring-2 ring-sidebar-control-surface"
              />
            ) : null}
            {resourcesAlert === "stale" ? (
              <span
                aria-hidden="true"
                data-resources-alert="stale"
                className="absolute -top-1 -right-1.5 font-semibold text-3xs text-warning leading-none"
              >
                !
              </span>
            ) : null}
          </span>
        }
        label={gt`Build resources`}
        onClick={() => open("/build-resources")}
      />
    </>
  );
}
