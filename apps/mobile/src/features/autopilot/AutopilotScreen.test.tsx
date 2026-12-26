import { makeAutopilotFixture } from "@t3tools/client-runtime/autopilot/testing";
import type { AutopilotSnapshot } from "@t3tools/contracts/autopilot";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type PressableProps = {
  readonly children?: ReactNode;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
};

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children ?? null,
  mocks: {
    environment: {
      environmentId: null as string | null,
      snapshot: null as AutopilotSnapshot | null,
      canAct: true,
    },
    posted: [] as unknown[],
    released: [] as unknown[],
    alerts: [] as unknown[][],
    confirms: [] as Array<{ title: string; onConfirm: () => void }>,
    settle: [] as Array<() => void>,
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios", select: (choices: { ios?: unknown }) => choices.ios },
  View: Children,
  Pressable: (props: PressableProps) => (
    <button disabled={props.disabled} onClick={props.onPress} aria-label={props.accessibilityLabel}>
      {props.children}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ dispatch: () => {}, canGoBack: () => true, goBack: () => {} }),
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => AsyncResult.success({}),
}));
vi.mock("../../state/preferences", () => ({ mobilePreferencesAtom: {} }));
vi.mock("../pull-requests/pullRequestGlyphs", () => ({
  PullRequestGlyph: { pullRequest: "pull-request-glyph" },
}));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabsSelector: () => "threads",
}));
vi.mock("../../state/autopilot", () => ({
  autopilotEnvironment: {
    setPaused: {},
    postComment: { label: "postComment" },
    launchBuild: {},
    releaseLease: {},
    releaseLane: { label: "releaseLane" },
  },
  useAutopilotEnvironment: () => mocks.environment,
  useAutopilotEnvironmentId: () => mocks.environment.environmentId,
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand:
    (command: { label?: string }) =>
    (value: unknown): Promise<{ _tag: "Success"; value: null }> => {
      if (command.label === "postComment") mocks.posted.push(value);
      if (command.label === "releaseLane") mocks.released.push(value);
      return new Promise((resolve) => {
        mocks.settle.push(() => resolve({ _tag: "Success", value: null }));
      });
    },
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (...args: unknown[]) => mocks.alerts.push(args),
  confirm: (request: { title: string; onConfirm: () => void }) => mocks.confirms.push(request),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: async () => true }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    value: string;
    onChangeText: (text: string) => void;
    accessibilityLabel?: string;
  }) => (
    <textarea
      aria-label={props.accessibilityLabel}
      value={props.value}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: { title: string; children: ReactNode }) => (
    <section aria-label={props.title}>{props.children}</section>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: (props: {
    options: ReadonlyArray<{ value: string; label: string }>;
    onSelect: (value: string) => void;
  }) => (
    <div role="tablist">
      {props.options.map((option) => (
        <button key={option.value} role="tab" onClick={() => props.onSelect(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: (props: { title?: string; children: ReactNode }) => (
    <section aria-label={props.title}>{props.children}</section>
  ),
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: (props: { title: string }) => <p>{props.title}</p>,
}));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: Children }));

import { useEnabledNavigationTabs } from "../layout/workspace/navigation-tabs";
import { AutopilotScreen } from "./AutopilotScreen";
import { AutopilotTicketScreen } from "./AutopilotTicketScreen";

const STUDIO = EnvironmentId.make("studio");
let root: Root | null = null;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.environment = { environmentId: STUDIO, snapshot: makeAutopilotFixture(), canAct: true };
  mocks.posted = [];
  mocks.released = [];
  mocks.alerts = [];
  mocks.confirms = [];
  mocks.settle = [];
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

function render(node: ReactNode) {
  root = createRoot(container);
  act(() => root!.render(node));
}

function button(name: string) {
  const match = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === name,
  );
  if (match === undefined) throw new Error(`No button "${name}"`);
  return match;
}

function TabProbe() {
  const tabs = useEnabledNavigationTabs();
  return <p data-testid="tabs">{tabs.join(",")}</p>;
}

it("hidden tab when unavailable", () => {
  mocks.environment = { environmentId: null, snapshot: null, canAct: false };
  render(<TabProbe />);
  expect(container.textContent).not.toContain("autopilot");
  act(() => root!.unmount());

  mocks.environment = { environmentId: STUDIO, snapshot: makeAutopilotFixture(), canAct: true };
  root = createRoot(container);
  act(() => root!.render(<TabProbe />));
  expect(container.textContent).toContain("autopilot");
});

it("Work segment lists FB-1529 first", () => {
  render(<AutopilotScreen />);
  const tickets: ReadonlyArray<string> = container.textContent?.match(/FB-\d+/g) ?? [];
  expect(tickets[0]).toBe("FB-1529");
  // Held for a test, so it comes before the ticket whose session is blocked.
  expect(tickets.indexOf("FB-1529")).toBeLessThan(tickets.indexOf("FB-1531"));
});

it("Works asks for confirmation then posts once", async () => {
  render(<AutopilotTicketScreen route={{ params: { fb: 1529 } } as never} />);
  act(() => button("Works, land it").click());
  expect(mocks.posted).toEqual([]);
  expect(container.querySelector('section[aria-label="Land FB-1529?"]')).not.toBeNull();

  const confirm = button("Land it");
  act(() => {
    confirm.click();
    confirm.click();
  });
  expect(mocks.posted).toEqual([{ environmentId: STUDIO, input: { fb: 1529, body: "works" } }]);

  await act(async () => mocks.settle.forEach((settle) => settle()));
  expect(mocks.posted).toHaveLength(1);
  expect(mocks.alerts).toEqual([]);
});

it("Reply on ticket posts the typed text and blocks an empty reply", async () => {
  render(<AutopilotTicketScreen route={{ params: { fb: 1529 } } as never} />);
  act(() => button("Reply on ticket").click());
  expect(button("Send").disabled).toBe(true);

  const field = container.querySelector("textarea")!;
  act(() => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setValue.call(field, "  clip it to the stroke ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => button("Send").click());
  expect(mocks.posted).toEqual([
    { environmentId: STUDIO, input: { fb: 1529, body: "clip it to the stroke" } },
  ]);
  await act(async () => mocks.settle.forEach((settle) => settle()));
});

it("renders ticket actions disabled when the session may not act", () => {
  mocks.environment = { ...mocks.environment, canAct: false };
  render(<AutopilotTicketScreen route={{ params: { fb: 1529 } } as never} />);
  expect(button("Launch build on Mac Studio").disabled).toBe(true);
  expect(button("Works, land it").disabled).toBe(true);
  expect(button("Reply on ticket").disabled).toBe(true);
  expect(button("Release lane w1").disabled).toBe(true);
});

it("Release lane asks first and releases the held ticket's lane", async () => {
  render(<AutopilotTicketScreen route={{ params: { fb: 1529 } } as never} />);
  act(() => button("Release lane w1").click());
  expect(mocks.released).toEqual([]);
  expect(mocks.confirms.map((request) => request.title)).toEqual(["Release lane w1?"]);
  act(() => mocks.confirms[0]!.onConfirm());
  expect(mocks.released).toEqual([{ environmentId: STUDIO, input: { worker: "w1" } }]);
  expect(button("Release lane w1").disabled).toBe(true);
  await act(async () => mocks.settle.forEach((settle) => settle()));
  expect(button("Release lane w1").disabled).toBe(false);
});

it("Release lane is not offered for a ticket that is not held", () => {
  render(<AutopilotTicketScreen route={{ params: { fb: 1531 } } as never} />);
  expect(
    [...container.querySelectorAll("button")].some((candidate) =>
      candidate.textContent?.startsWith("Release lane"),
    ),
  ).toBe(false);
});
