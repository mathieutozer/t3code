import type { ThreadLease } from "@t3tools/client-runtime/autopilot/viewModel";
import { makeAutopilotFixture } from "@t3tools/client-runtime/autopilot/testing";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadLeaseChipView, ThreadLeaseRowsView } from "./ThreadLease";

/** Four minutes after both fixture leases were taken. */
const NOW = DateTime.makeUnsafe("2026-12-09T21:25:00.000Z");
const TAKEN = DateTime.makeUnsafe("2026-12-09T21:21:00.000Z");

/** The fixture's two leases: studio-macos (the Studio's own) and studio-buck-linux-2 (air-client). */
const fixtureLeases = (): Record<"studio" | "air", ThreadLease> => {
  const leases = makeAutopilotFixture().resources.flatMap((resource) =>
    resource.lease === null
      ? []
      : [{ resourceId: resource.id, lease: { ...resource.lease, createdAt: TAKEN } }],
  );
  return {
    studio: leases.find((match) => match.lease.owner === "studio-client")!,
    air: leases.find((match) => match.lease.owner === "air-client")!,
  };
};

const text = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim();

function rows(input: {
  leases: ReadonlyArray<ThreadLease>;
  canAct?: boolean;
  releasing?: ReadonlyArray<string>;
  onRelease?: (leaseId: string) => void;
}) {
  return (
    <ThreadLeaseRowsView
      leases={input.leases}
      now={NOW}
      canAct={input.canAct ?? true}
      isReleasing={(leaseId) => input.releasing?.includes(leaseId) ?? false}
      onRelease={input.onRelease ?? (() => {})}
    />
  );
}

/** Resizes the test page, and puts it back when the test ends. */
async function useViewport(width: number, height: number) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height) };
}

describe("ThreadLeaseRowsView", () => {
  it("shows the lease and how long it is held, linking to Build resources", async () => {
    const onRelease = vi.fn<(leaseId: string) => void>();
    await using screen = await render(rows({ leases: [fixtureLeases().studio], onRelease }));
    const row = screen.getByRole("group", { name: "Build resource studio-macos" });
    await expect.element(row).toBeVisible();
    const link = screen.getByRole("link", { name: /Using studio-macos/ });
    expect(text(link.element())).toBe("Using studio-macos4 min");
    expect(link.element().getAttribute("href")).toBe("/build-resources");

    await userEvent.click(screen.getByRole("button", { name: "Lease details" }));
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(page.getByRole("menuitem").elements().map(text)).toEqual([
      "autopilot test · sf-fb1529-border-corner-overshoot · test2 min left",
      "Release lease",
    ]);
    await userEvent.click(page.getByRole("menuitem", { name: "Release lease" }));
    expect(onRelease).toHaveBeenCalledExactlyOnceWith("4f5d675e449045e595067ba4c34e59d9");
  });

  it("names the owner instead of Release for a lease another client took", async () => {
    await using screen = await render(rows({ leases: [fixtureLeases().air] }));
    await userEvent.click(screen.getByRole("button", { name: "Lease details" }));
    const held = page.getByRole("menuitem", { name: "Held by air-client" });
    await expect.element(held).toBeVisible();
    expect(held.element().hasAttribute("data-disabled")).toBe(true);
    expect(page.getByRole("menuitem", { name: "Release lease" }).query()).toBeNull();
  });

  it("names the owner instead of Release without full access", async () => {
    await using screen = await render(rows({ leases: [fixtureLeases().studio], canAct: false }));
    await userEvent.click(screen.getByRole("button", { name: "Lease details" }));
    const held = page.getByRole("menuitem", { name: "Held by studio-client" });
    await expect.element(held).toBeVisible();
    expect(held.element().hasAttribute("data-disabled")).toBe(true);
    expect(page.getByRole("menuitem", { name: "Release lease" }).query()).toBeNull();
  });

  it("disables Release lease while the release is under way", async () => {
    const { studio } = fixtureLeases();
    await using screen = await render(rows({ leases: [studio], releasing: [studio.lease.id] }));
    await userEvent.click(screen.getByRole("button", { name: "Lease details" }));
    const release = page.getByRole("menuitem", { name: "Release lease" });
    await expect.element(release).toBeVisible();
    expect(release.element().hasAttribute("data-disabled")).toBe(true);
  });

  it("shows one row per lease, and nothing without one", async () => {
    const { studio, air } = fixtureLeases();
    await using screen = await render(rows({ leases: [air, studio] }));
    await expect.element(screen.getByRole("group").first()).toBeVisible();
    expect(screen.getByRole("group").elements()).toHaveLength(2);
    await screen.rerender(rows({ leases: [] }));
    expect(screen.container.textContent).toBe("");
  });
});

describe("ThreadLeaseChipView", () => {
  it("names the resource and how long the thread has held it", async () => {
    await using _viewport = await useViewport(1280, 800);
    await using screen = await render(
      <ThreadLeaseChipView leases={[fixtureLeases().studio]} now={NOW} />,
    );
    const chip = screen.getByRole("link", { name: /studio-macos · 4 min/ });
    await expect.element(chip).toBeVisible();
    expect(text(chip.element())).toBe("Build resource in use: studio-macos · 4 min");
    expect(chip.element().getAttribute("href")).toBe("/build-resources");
  });

  it("counts the other leases after the first", async () => {
    await using _viewport = await useViewport(1280, 800);
    const { studio, air } = fixtureLeases();
    await using screen = await render(<ThreadLeaseChipView leases={[air, studio]} now={NOW} />);
    const chip = screen.getByRole("link");
    await expect.element(chip).toBeVisible();
    expect(text(chip.element())).toBe("Build resource in use: studio-buck-linux-2 · 4 min+1");
  });

  it("hides on a phone, where the header has no room", async () => {
    await using _viewport = await useViewport(390, 844);
    await using screen = await render(
      <ThreadLeaseChipView leases={[fixtureLeases().studio]} now={NOW} />,
    );
    const chip = screen.getByRole("link", { includeHidden: true });
    await expect.element(chip).toBeInTheDocument();
    await expect.element(chip).not.toBeVisible();
  });

  it("is absent when the thread holds nothing", async () => {
    await using screen = await render(<ThreadLeaseChipView leases={[]} now={NOW} />);
    expect(screen.container.textContent).toBe("");
  });
});
