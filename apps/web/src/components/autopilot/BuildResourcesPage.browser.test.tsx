import { AutopilotActionError, type AutopilotSnapshot } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { makeAutopilotFixture } from "@t3tools/client-runtime/autopilot/testing";
import { render } from "../../../test/render";
import { BuildResourcesPage } from "./BuildResourcesPage";

type CommandResult =
  | { _tag: "Success"; value: unknown }
  | { _tag: "Failure"; cause: Cause.Cause<unknown> };

const state = vi.hoisted(() => ({
  snapshot: null as AutopilotSnapshot | null,
  canAct: true,
}));
const pending = vi.hoisted(() => ({ settle: [] as Array<() => void> }));
const { toastAdd } = vi.hoisted(() => ({ toastAdd: vi.fn() }));
vi.mock("../ui/toast", () => ({ toastManager: { add: toastAdd } }));
const mocks = vi.hoisted(() => ({
  // Stays pending until the test settles it, as a round trip to the server would.
  releaseLease: vi.fn<(input: unknown) => Promise<CommandResult>>(
    () =>
      new Promise((resolve) => {
        pending.settle.push(() => resolve({ _tag: "Success", value: undefined }));
      }),
  ),
}));

vi.mock("../../state/autopilot", () => ({
  useAutopilotEnvironment: () => ({
    environmentId: state.snapshot === null ? null : "studio",
    snapshot: state.snapshot,
    canAct: state.canAct,
  }),
  autopilotEnvironment: { releaseLease: { label: "releaseLease" } },
}));
vi.mock(
  import("~/state/use-atom-command"),
  () =>
    ({
      useAtomCommand: (command: { label: keyof typeof mocks }) => mocks[command.label],
    }) as never,
);

const text = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim();

describe("BuildResourcesPage", () => {
  it("tiles show 9 of 12", async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    await using screen = await render(<BuildResourcesPage />);
    const available = screen.getByRole("group", { name: "Available" });
    await expect.element(available).toBeVisible();
    expect(text(available.element())).toContain("9 of 12");
    expect(text(screen.getByRole("group", { name: "In use" }).element())).toContain(
      "2 leases · 1 queued",
    );
    expect(text(screen.getByRole("group", { name: "Studio disk free" }).element())).toContain(
      "105 GiB",
    );
    const swap = screen.getByRole("group", { name: "Studio swap used" });
    expect(text(swap.element())).toContain("12.2 of 13 GiB");
    expect(swap.element().getAttribute("data-level")).toBe("warning");
  });

  it("chart marks the 05:36 alert", async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    await using screen = await render(<BuildResourcesPage />);
    const chart = screen.getByRole("figure", { name: /Studio free disk/ });
    await expect.element(chart).toBeVisible();
    // The newest alert carries an icon and a label, not colour alone.
    const label = screen.getByText(/Alert 0?5:36/);
    await expect.element(label).toBeVisible();
    expect(text(label.element())).toMatch(/Alert 0?5:36.* · 17 GiB free/);
    expect(chart.element().querySelectorAll("[data-newest-alert] svg")).toHaveLength(1);
    expect(chart.element().querySelectorAll("[data-level='alert']")).toHaveLength(2);
    expect(text(chart.element())).toContain("Buck floor 40 GiB");

    // Focus shows the tooltip; arrow keys move it between readings.
    const plot = screen.getByRole("group", { name: "Free disk readings" });
    (plot.element() as HTMLElement).focus();
    const tooltip = screen.getByRole("tooltip");
    await expect.element(tooltip).toBeVisible();
    expect(text(tooltip.element())).toMatch(/(2|14):38.* · 105 GiB free/);
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    await expect.poll(() => text(tooltip.element())).toMatch(/0?5:36.* · 17 GiB free/);
  });

  it("empty log shows placeholder", async () => {
    const base = makeAutopilotFixture();
    state.snapshot = { ...base, host: { ...base.host, diskHistory: [] } };
    state.canAct = true;
    await using screen = await render(<BuildResourcesPage />);
    await expect.element(screen.getByText("No readings yet")).toBeVisible();
    expect(screen.getByRole("group", { name: "Free disk readings" }).query()).toBeNull();
  });

  it("Release shown only for studio-client leases", async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    mocks.releaseLease.mockClear();
    await using screen = await render(<BuildResourcesPage />);
    const table = screen.getByRole("table", { name: "Resources" });
    await expect.element(table).toBeVisible();
    expect(table.element().querySelectorAll("tbody tr")).toHaveLength(12);

    const release = screen.getByRole("button", { name: "Release" });
    await expect.element(release).toBeVisible();
    expect(screen.getByRole("button", { name: "Release" }).elements()).toHaveLength(1);
    const studioRow = screen.getByRole("row", { name: /studio-macos/ });
    expect(studioRow.element().contains(release.element())).toBe(true);
    const otherRow = screen.getByRole("row", { name: /studio-buck-linux-2/ });
    expect(text(otherRow.element())).toContain("air-client");
    expect(otherRow.element().querySelector("button")).toBeNull();

    await userEvent.dblClick(release);
    await expect.element(release).toBeDisabled();
    pending.settle.splice(0).forEach((settle) => settle());
    await expect.element(release).toBeEnabled();
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
    expect(mocks.releaseLease).toHaveBeenCalledWith({
      environmentId: "studio",
      input: { leaseId: "4f5d675e449045e595067ba4c34e59d9" },
    });
  });

  it("failed release toasts the server's detail", async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    toastAdd.mockClear();
    mocks.releaseLease.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new AutopilotActionError({ detail: "lease is owned by air-client" })),
    });
    await using screen = await render(<BuildResourcesPage />);
    const release = screen.getByRole("button", { name: "Release" });
    await userEvent.click(release);
    await expect.poll(() => toastAdd.mock.calls.length).toBe(1);
    await expect.element(release).toBeEnabled();
    expect(toastAdd).toHaveBeenCalledWith({
      type: "error",
      title: "Autopilot action failed",
      description: "lease is owned by air-client",
    });
  });

  it("Release disabled without full access", async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = false;
    await using screen = await render(<BuildResourcesPage />);
    await expect.element(screen.getByRole("button", { name: "Release" })).toBeDisabled();
  });

  it("stale pool shows notice", async () => {
    state.snapshot = makeAutopilotFixture({ poolStale: true });
    state.canAct = true;
    await using screen = await render(<BuildResourcesPage />);
    const notice = screen.getByRole("alert");
    await expect.element(notice).toBeVisible();
    expect(text(notice.element())).toContain("status --json timed out");
  });
});
