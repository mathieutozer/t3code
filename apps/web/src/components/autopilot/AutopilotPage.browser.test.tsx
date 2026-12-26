import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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

/** Resizes the test page, and puts it back when the test ends. */
async function useViewport(width: number, height: number) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

/** Elements whose box reaches past the right edge of the viewport, or that scroll sideways. */
function overflowingElements(root: Element): ReadonlyArray<Element> {
  const width = document.documentElement.clientWidth;
  return [root, ...root.querySelectorAll("*")].filter(
    (element) =>
      element.getBoundingClientRect().right > width + 0.5 ||
      element.scrollWidth > element.clientWidth + 0.5,
  );
}

describe("AutopilotPage", () => {
  it("renders lanes table with 9 rows", async () => {
    await using _viewport = await useViewport(1280, 800);
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    await using screen = await renderPage();
    const table = screen.getByRole("table", { name: "Lanes" });
    await expect.element(table).toBeVisible();
    expect(table.element().querySelectorAll("tbody tr")).toHaveLength(9);
    expect(screen.getByRole("columnheader", { name: "PR · build" }).element()).toBeTruthy();
  });

  it("Release lane shows on the held lane only and asks first", async () => {
    await using _viewport = await useViewport(1280, 800);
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
    await using _viewport = await useViewport(1280, 800);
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
    await using _viewport = await useViewport(1280, 800);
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
    await using _viewport = await useViewport(1280, 800);
    state.snapshot = makeAutopilotFixture({ autopilotStale: true });
    state.canAct = true;
    await using screen = await renderPage();
    const notice = screen.getByRole("alert");
    await expect.element(notice).toBeVisible();
    expect(notice.element().textContent).toContain("status --json timed out");
    expect(notice.element().textContent).toMatch(/Last updated .*\d{1,2}:\d{2}/);
  });
});

describe("AutopilotPage on a phone", () => {
  it("stacks lanes so the Work tab fits without a sideways scroll", async () => {
    await using _viewport = await useViewport(390, 844);
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    await using screen = await renderPage();
    const lanes = screen.getByRole("list", { name: "Lanes" });
    await expect.element(lanes).toBeVisible();
    expect(screen.getByRole("table", { name: "Lanes" }).query()).toBeNull();

    const root = document.documentElement;
    expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
    const panel = screen.getByRole("tabpanel").element();
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
    expect(overflowingElements(panel)).toEqual([]);

    const items = lanes.element().querySelectorAll(":scope > li");
    expect(items).toHaveLength(9);
    for (const item of items) {
      const session = item.querySelector("[data-slot='lane-session']");
      expect(session, item.getAttribute("aria-label") ?? "").not.toBeNull();
      await expect.element(session as HTMLElement).toBeVisible();
      expect(session!.getBoundingClientRect().right).toBeLessThanOrEqual(root.clientWidth);
    }
  });

  it("keeps Release lane on the held lane", async () => {
    await using _viewport = await useViewport(390, 844);
    state.snapshot = makeAutopilotFixture();
    state.canAct = true;
    mocks.releaseLane.mockClear();
    confirm.request.mockClear();
    confirm.request.mockResolvedValueOnce(true);
    await using screen = await renderPage();
    const held = screen.getByRole("listitem", { name: "w1" });
    const button = screen.getByRole("button", { name: "Release lane w1" });
    await expect.element(button).toBeVisible();
    expect(held.element().contains(button.element())).toBe(true);
    expect(screen.getByRole("button", { name: /^Release lane / }).all()).toHaveLength(1);
    await userEvent.click(button);
    await vi.waitFor(() =>
      expect(mocks.releaseLane).toHaveBeenCalledWith({
        environmentId: "studio",
        input: { worker: "w1" },
      }),
    );
    pending.settle.splice(0).forEach((settle) => settle());
  });
});
