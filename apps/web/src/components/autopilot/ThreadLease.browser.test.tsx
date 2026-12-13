import { makeAutopilotFixture } from "@t3tools/client-runtime/autopilot/testing";
import {
  EnvironmentId,
  ThreadId,
  type AutopilotSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadLeaseChip, ThreadLeaseRows } from "./ThreadLease";

type CommandResult =
  | { _tag: "Success"; value: unknown }
  | { _tag: "Failure"; cause: Cause.Cause<unknown> };

const state = vi.hoisted(() => ({
  snapshot: null as AutopilotSnapshot | null,
  canAct: true,
  shell: null as null | { branch: string | null; worktreePath: string | null },
  status: null as null | { isDefaultRef: boolean; refName: string | null },
}));
const mocks = vi.hoisted(() => ({
  releaseLease: vi.fn<(input: unknown) => Promise<CommandResult>>(async () => ({
    _tag: "Success",
    value: undefined,
  })),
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
vi.mock(import("~/state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadShell: ((ref: unknown) =>
    ref === null || state.shell === null
      ? null
      : {
          id: "thread",
          environmentId: "studio",
          projectId: "trippy",
          ...state.shell,
        }) as never,
  useProject: ((ref: unknown) =>
    ref === null
      ? null
      : { id: "trippy", environmentId: "studio", workspaceRoot: "/Users/me/code/Trippy" }) as never,
}));
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    vcsEnvironment: { ...actual.vcsEnvironment, status: (() => "status") as never },
  };
});
vi.mock(import("~/state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  // Git status as the server reports it; `null` stands for a read that has not loaded.
  useEnvironmentQuerySelector: ((
    atom: unknown,
    select: (result: AsyncResult.AsyncResult<unknown, unknown>) => unknown,
  ) =>
    select(
      atom === "status" && state.status !== null
        ? AsyncResult.success({ isRepo: true, hasWorkingTreeChanges: false, ...state.status })
        : AsyncResult.initial(),
    )) as never,
}));

const threadRef = (environment = "studio"): ScopedThreadRef => ({
  environmentId: EnvironmentId.make(environment),
  threadId: ThreadId.make("thread"),
});

const text = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim();

/** Four minutes after both leases were taken. */
const NOW = new Date("2026-12-09T21:25:00.000Z");

/** The fixture, with both leases taken at the same moment. */
function snapshotHeldFourMinutes(): AutopilotSnapshot {
  const base = makeAutopilotFixture();
  const createdAt = DateTime.makeUnsafe("2026-12-09T21:21:00.000Z");
  return {
    ...base,
    resources: base.resources.map((resource) =>
      resource.lease === null ? resource : { ...resource, lease: { ...resource.lease, createdAt } },
    ),
  };
}

function setup(input: {
  branch: string | null;
  worktreePath?: string | null;
  canAct?: boolean;
  status?: { isDefaultRef: boolean; refName: string | null } | null;
}) {
  state.snapshot = snapshotHeldFourMinutes();
  state.canAct = input.canAct ?? true;
  state.shell = { branch: input.branch, worktreePath: input.worktreePath ?? null };
  // The checkout is on the thread's branch, which is not the default, unless a test says otherwise.
  state.status =
    input.status === undefined ? { isDefaultRef: false, refName: input.branch } : input.status;
  mocks.releaseLease.mockClear();
  // Only `Date` is mocked: the held time reads the clock, while the menus still need real timers.
  vi.setSystemTime(NOW);
  return { [Symbol.dispose]: () => vi.useRealTimers() };
}

/** Resizes the test page, and puts it back when the test ends. */
async function useViewport(width: number, height: number) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

describe("ThreadLeaseRows", () => {
  it("shows the lease the thread's branch holds, linking to Build resources", async () => {
    using _clock = setup({
      branch: "sf-fb1529-border-corner-overshoot",
      worktreePath: "/Users/me/code/trippy-worktrees/autopilot-w1",
    });
    await using screen = await render(<ThreadLeaseRows threadRef={threadRef()} />);
    const row = screen.getByRole("group", { name: "Build resource studio-macos" });
    await expect.element(row).toBeVisible();
    const link = screen.getByRole("link", { name: /Using studio-macos/ });
    expect(text(link.element())).toBe("Using studio-macos4 min");
    expect(link.element().getAttribute("href")).toBe("/build-resources");
    // Only the one lease this thread holds; the air-client lease is another thread's.
    expect(screen.getByRole("group").elements()).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Lease details" }));
    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    const items = page.getByRole("menuitem").elements();
    expect(items.map(text)).toEqual([
      "autopilot test · sf-fb1529-border-corner-overshoot · test2 min left",
      "Release lease",
    ]);
    await userEvent.click(page.getByRole("menuitem", { name: "Release lease" }));
    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
    expect(mocks.releaseLease).toHaveBeenCalledWith({
      environmentId: "studio",
      input: { leaseId: "4f5d675e449045e595067ba4c34e59d9" },
    });
  });

  it("names the owner instead of Release for a lease another client took", async () => {
    using _clock = setup({ branch: "sf-fb1531" });
    await using screen = await render(<ThreadLeaseRows threadRef={threadRef()} />);
    await expect
      .element(screen.getByRole("link", { name: /Using studio-buck-linux-2/ }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Lease details" }));
    const held = page.getByRole("menuitem", { name: "Held by air-client" });
    await expect.element(held).toBeVisible();
    expect(held.element().hasAttribute("data-disabled")).toBe(true);
    expect(page.getByRole("menuitem", { name: "Release lease" }).query()).toBeNull();
  });

  it("names the owner instead of Release without full access", async () => {
    using _clock = setup({ branch: "sf-fb1529-border-corner-overshoot", canAct: false });
    await using screen = await render(<ThreadLeaseRows threadRef={threadRef()} />);
    await userEvent.click(screen.getByRole("button", { name: "Lease details" }));
    const held = page.getByRole("menuitem", { name: "Held by studio-client" });
    await expect.element(held).toBeVisible();
    expect(held.element().hasAttribute("data-disabled")).toBe(true);
    expect(page.getByRole("menuitem", { name: "Release lease" }).query()).toBeNull();
  });

  it("matches no branch until the checkout's git status has loaded", async () => {
    using _clock = setup({ branch: "sf-fb1529-border-corner-overshoot", status: null });
    await using screen = await render(<ThreadLeaseRows threadRef={threadRef()} />);
    expect(screen.container.textContent).toBe("");
  });

  it("shows nothing for a thread on another environment, or on the default branch", async () => {
    using _clock = setup({ branch: "sf-fb1529-border-corner-overshoot" });
    await using screen = await render(<ThreadLeaseRows threadRef={threadRef("laptop")} />);
    expect(screen.container.textContent).toBe("");

    // A repository whose default branch the lease names: every thread on it would match.
    using _clockAgain = setup({
      branch: "sf-fb1531",
      status: { isDefaultRef: true, refName: "sf-fb1531" },
    });
    await screen.rerender(<ThreadLeaseRows threadRef={threadRef()} />);
    expect(screen.container.textContent).toBe("");
  });
});

describe("ThreadLeaseChip", () => {
  it("names the resource and how long the thread has held it", async () => {
    await using _viewport = await useViewport(1280, 800);
    using _clock = setup({ branch: "sf-fb1529-border-corner-overshoot" });
    await using screen = await render(<ThreadLeaseChip threadRef={threadRef()} />);
    const chip = screen.getByRole("link", { name: /studio-macos · 4 min/ });
    await expect.element(chip).toBeVisible();
    expect(text(chip.element())).toBe("Build resource in use: studio-macos · 4 min");
    expect(chip.element().getAttribute("href")).toBe("/build-resources");
  });

  it("hides on a phone, where the header has no room", async () => {
    await using _viewport = await useViewport(390, 844);
    using _clock = setup({ branch: "sf-fb1529-border-corner-overshoot" });
    await using screen = await render(<ThreadLeaseChip threadRef={threadRef()} />);
    const chip = screen.getByRole("link", { includeHidden: true });
    await expect.element(chip).toBeInTheDocument();
    await expect.element(chip).not.toBeVisible();
  });

  it("is absent when the thread holds nothing", async () => {
    using _clock = setup({ branch: "sf-fb9999" });
    await using screen = await render(<ThreadLeaseChip threadRef={threadRef()} />);
    expect(screen.container.textContent).toBe("");
  });
});
