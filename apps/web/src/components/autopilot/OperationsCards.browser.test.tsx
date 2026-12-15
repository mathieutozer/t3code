import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { makeAutopilotFixture } from "@t3tools/client-runtime/autopilot/testing";
import { render } from "../../../test/render";
import { DailyBuildCard } from "./DailyBuildCard";
import { DeploysCard } from "./DeploysCard";
import { DoctorCard } from "./DoctorCard";
import { MemoryCard } from "./MemoryCard";
import { NightlyCard } from "./NightlyCard";
import { PullRequestsCard } from "./PullRequestsCard";

const text = (element: Element) => (element.textContent ?? "").replace(/\s+/g, " ").trim();

// The fixture's times are in the past, so these assert only what does not depend on today.
describe("operations cards", () => {
  it("daily build shows each step and expands a failure", async () => {
    await using screen = await render(
      <DailyBuildCard snapshot={makeAutopilotFixture()} environmentId={null} />,
    );
    const card = screen.getByRole("region", { name: /Daily build/ });
    await expect.element(card).toBeVisible();
    const body = text(card.element());
    expect(body).toContain("Version 0.2.0");
    expect(body).toContain("68f72f03d");
    expect(body).toContain("Mac release");
    expect(body).toContain("TestFlight");
    expect(body).toContain("browser smoke (exit 1); engine tests failed: native Medium choices");
    expect(body).not.toContain("second line");
    await screen.getByRole("button", { name: "More" }).click();
    await expect.element(screen.getByText(/second line/)).toBeVisible();
    // Without an environment there is nothing to read the logs from.
    expect(screen.getByRole("button", { name: "Show logs" }).query()).toBeNull();
  });

  it("pull requests list ready first, then needing fixes, then waiting", async () => {
    await using screen = await render(<PullRequestsCard snapshot={makeAutopilotFixture()} />);
    const list = screen.getByRole("list");
    await expect.element(list).toBeVisible();
    const rows = [...list.element().querySelectorAll("li")].map(text);
    expect(rows.map((row) => row.slice(0, 5))).toEqual(["#2513", "#2573", "#2578", "#2510"]);
    expect(rows[0]).toContain("Ready");
    expect(rows[1]).toContain("Needs fixes");
    // The last row was pushed after its 🟡 review, so it waits again.
    expect(rows[3]).toContain("Waiting for review");
    expect(screen.getByRole("link", { name: "#2513" }).element().getAttribute("href")).toMatch(
      /\/pull\/2513$/,
    );
  });

  it("deploys list the newest first, call an idle app asleep and say why the web deploy is held back", async () => {
    await using screen = await render(<DeploysCard snapshot={makeAutopilotFixture()} />);
    const list = screen.getByRole("list");
    await expect.element(list).toBeVisible();
    const items = [...list.element().querySelectorAll(":scope > li")];
    const rows = items.map(text);
    expect(items.map((item) => text(item.querySelector(".font-mono")!))).toEqual([
      "merrimo-web",
      "merrimo-app-preview",
      "tozer-trips-web",
    ]);
    expect(rows[1]).toContain("dafd3ea06c");
    expect(rows[1]).toContain("main is 12 commits ahead");
    expect(rows[1]).toContain(
      "Held back: browser smoke (exit 1); engine tests failed: native Medium choices",
    );
    expect(rows[2]).toContain("Asleep");
  });

  it("nightly shows the failure's module and links the breaking PR", async () => {
    await using screen = await render(<NightlyCard snapshot={makeAutopilotFixture()} />);
    const card = screen.getByRole("region", { name: /Nightly tests/ });
    await expect.element(card).toBeVisible();
    const body = text(card.element());
    expect(body).toContain("Red");
    expect(body).toContain("App/StoryForgeWasm");
    expect(body).toContain("`storyforge-autopilot build web-test --full` failed (exit 1)");
    expect(screen.getByRole("link", { name: "#2573" }).element().getAttribute("href")).toBe(
      "https://github.com/mathieutozer/Trippy/pull/2573",
    );
  });

  it("memory shows the totals and names the VMs", async () => {
    await using screen = await render(<MemoryCard snapshot={makeAutopilotFixture()} />);
    const table = screen.getByRole("table", { name: "Processes using the most memory" });
    await expect.element(table).toBeInTheDocument();
    const rows = [...table.element().querySelectorAll("tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].map(text),
    );
    expect(rows).toEqual([
      ["Docker VM", "123 GiB"],
      ["Tart VM ci-macos27-b", "48 GiB"],
    ]);
    const card = text(screen.getByRole("region", { name: /Studio memory/ }).element());
    expect(card).toContain("512 GiB");
    expect(card).toContain("74%");
    expect(card).toContain("110 GiB");
  });

  it("doctor renders what waits on the user as markdown", async () => {
    await using screen = await render(<DoctorCard snapshot={makeAutopilotFixture()} />);
    const card = screen.getByRole("region", { name: /Doctor/ });
    await expect.element(card).toBeVisible();
    expect(text(card.element())).toContain("Waiting on you");
    await expect.element(card.getByText("FB-1192")).toBeVisible();
    expect(card.getByText("FB-1192").element().tagName).toBe("STRONG");
    expect(text(card.element())).toContain("pr-reviewer: log quiet for 24 min");
  });
});
