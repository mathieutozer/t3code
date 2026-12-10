import type { AutopilotSnapshot } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { makeAutopilotFixture } from "@t3tools/client-runtime/autopilot/testing";
import { render } from "../../../test/render";
import { AutopilotPage } from "./AutopilotPage";

type CommandResult = { _tag: "Success"; value: unknown };

const state = vi.hoisted(() => ({
  snapshot: null as AutopilotSnapshot | null,
  canAct: true,
}));
const pending = vi.hoisted(() => ({ settle: [] as Array<() => void> }));
const mocks = vi.hoisted(() => {
  // A command stays pending until the test settles it, as a round trip to the server would.
  const command = () =>
    vi.fn<(input: unknown) => Promise<CommandResult>>(
      () =>
        new Promise((resolve) => {
          pending.settle.push(() => resolve({ _tag: "Success", value: undefined }));
        }),
    );
  return {
    setPaused: command(),
    postComment: command(),
    launchBuild: command(),
    releaseLease: command(),
    releaseLane: command(),
  };
});

vi.mock("../../state/autopilot", () => ({
  useAutopilotEnvironment: () => ({
    environmentId: state.snapshot === null ? null : "studio",
    snapshot: state.snapshot,
    canAct: state.canAct,
  }),
  autopilotEnvironment: {
    setPaused: { label: "setPaused" },
    postComment: { label: "postComment" },
    launchBuild: { label: "launchBuild" },
    releaseLease: { label: "releaseLease" },
    releaseLane: { label: "releaseLane" },
  },
}));
const confirm = vi.hoisted(() => ({
  request: vi.fn<(message: string) => Promise<boolean>>(() => Promise.resolve(true)),
}));
vi.mock("../../confirmDialog", () => ({
  requestConfirmDialog: (message: string) => confirm.request(message),
}));
vi.mock(
  import("~/state/use-atom-command"),
  () =>
    ({
      useAtomCommand: (command: { label: keyof typeof mocks }) => mocks[command.label],
    }) as never,
);

function renderPage(tab: "work" | "builds" | "checks" = "work") {
  return render(<AutopilotPage tab={tab} onTabChange={() => undefined} />);
}

describe("AutopilotPage", () => {
  it("renders lanes table with 9 rows", async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    await using screen = await renderPage();
    const table = screen.getByRole("table", { name: "Lanes" });
    await expect.element(table).toBeVisible();
    expect(table.element().querySelectorAll("tbody tr")).toHaveLength(9);
    expect(screen.getByRole("columnheader", { name: "PR · build" }).element()).toBeTruthy();
  });

  it("Release lane shows on the held lane only and asks first", async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    mocks.releaseLane.mockClear();
    confirm.request.mockClear();
    confirm.request.mockResolvedValueOnce(false);
    await using screen = await renderPage();
    const button = screen.getByRole("button", { name: "Release lane w1" });
    await expect.element(button).toBeVisible();
    expect(screen.getByRole("button", { name: /^Release lane / }).all()).toHaveLength(1);
    // Cancelled: nothing runs.
    await userEvent.click(button);
    await vi.waitFor(() => expect(confirm.request).toHaveBeenCalledTimes(1));
    expect(confirm.request.mock.calls[0]?.[0]).toContain("Release lane w1?");
    expect(mocks.releaseLane).not.toHaveBeenCalled();
    // Confirmed: releases once, and the button waits for the server.
    await userEvent.click(button);
    await expect.element(button).toBeDisabled();
    expect(mocks.releaseLane).toHaveBeenCalledTimes(1);
    expect(mocks.releaseLane).toHaveBeenCalledWith({
      environmentId: "studio",
      input: { worker: "w1" },
    });
    pending.settle.splice(0).forEach((settle) => settle());
    await expect.element(button).toBeEnabled();
  });

  it('Mark works calls postComment(1529, "works") once on double click', async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    mocks.postComment.mockClear();
    await using screen = await renderPage();
    const button = screen.getByRole("button", { name: "Mark works" });
    await userEvent.dblClick(button);
    await expect.element(button).toBeDisabled();
    expect(pending.settle).toHaveLength(1);
    pending.settle.splice(0).forEach((settle) => settle());
    await expect.element(button).toBeEnabled();
    expect(mocks.postComment).toHaveBeenCalledTimes(1);
    expect(mocks.postComment).toHaveBeenCalledWith({
      environmentId: "studio",
      input: { fb: 1529, body: "works" },
    });
  });

  it("Pause hidden without full access", async () => {
    state.snapshot = makeAutopilotFixture();
    state.canAct = false;
    await using screen = await renderPage();
    await expect.element(screen.getByRole("heading", { name: "Autopilot" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Pause" }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Resume" }).query()).toBeNull();
    await expect.element(screen.getByRole("button", { name: "Mark works" })).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Launch build on Studio" }))
      .toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Release lane w1" })).toBeDisabled();
  });

  it("stale autopilot shows notice with error", async () => {
    state.snapshot = makeAutopilotFixture({ autopilotStale: true });
    state.canAct = true;
    await using screen = await renderPage();
    const notice = screen.getByRole("alert");
    await expect.element(notice).toBeVisible();
    expect(notice.element().textContent).toContain("status --json timed out");
    expect(notice.element().textContent).toMatch(/Last updated .*\d{1,2}:\d{2}/);
  });
});
