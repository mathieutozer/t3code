import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { makeAutopilotFixture } from "@t3tools/client-runtime/autopilot/testing";
import { render } from "../../../test/render";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { AutopilotSidebarIcons } from "./AutopilotSidebarIcons";

const state = vi.hoisted(() => ({ snapshot: null as AutopilotSnapshot | null }));
vi.mock("../../state/autopilot", () => ({
  useAutopilotEnvironment: () => ({
    environmentId: state.snapshot === null ? null : "studio",
    snapshot: state.snapshot,
    canAct: true,
  }),
}));

function renderIcons() {
  return render(
    <SharedTooltipProvider>
      <SidebarProvider>
        <SidebarMenu className="flex-row items-center">
          <AutopilotSidebarIcons />
        </SidebarMenu>
      </SidebarProvider>
    </SharedTooltipProvider>,
  );
}

describe("AutopilotSidebarIcons", () => {
  it("hidden when unavailable", async () => {
    state.snapshot = null;
    await using screen = await renderIcons();
    expect(screen.container.querySelector("button")).toBeNull();
  });

  it("shows count 2 and dot", async () => {
    state.snapshot = makeAutopilotFixture();
    await using screen = await renderIcons();
    expect(screen.getByRole("button", { name: "Autopilot" }).element().textContent).toBe("2");
    expect(screen.container.querySelector("[data-resources-alert='dot']")).not.toBeNull();
  });

  it("renders the count as a legible pill inside the button", async () => {
    state.snapshot = makeAutopilotFixture();
    await using screen = await renderIcons();
    const pill = screen.container.querySelector("[data-autopilot-count]")!.getBoundingClientRect();
    const button = screen
      .getByRole("button", { name: "Autopilot" })
      .element()
      .getBoundingClientRect();
    expect(pill.height).toBeGreaterThanOrEqual(14);
    expect(pill.width).toBeGreaterThanOrEqual(14);
    expect(pill.top).toBeGreaterThanOrEqual(button.top);
    expect(pill.right).toBeLessThanOrEqual(button.right);
    const icon = screen.getByRole("button", { name: "Autopilot" }).element().querySelector("svg")!;
    const glyph = icon.getBoundingClientRect();
    const cx = glyph.left + glyph.width / 2;
    const cy = glyph.top + glyph.height / 2;
    // The pill may touch the glyph's corner but never its middle.
    const coversCenter = cx > pill.left && cx < pill.right && cy > pill.top && cy < pill.bottom;
    expect(coversCenter).toBe(false);
    expect(Math.max(0, glyph.right - pill.left)).toBeLessThanOrEqual(6);
  });

  it("marks stale resources with an exclamation mark", async () => {
    state.snapshot = makeAutopilotFixture({ poolStale: true });
    await using screen = await renderIcons();
    expect(screen.getByRole("button", { name: "Build resources" }).element().textContent).toBe("!");
  });

  it("navigates to /autopilot", async () => {
    state.snapshot = makeAutopilotFixture();
    await using screen = await renderIcons();
    await userEvent.click(screen.getByRole("button", { name: "Autopilot" }));
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/autopilot"));
  });
});
