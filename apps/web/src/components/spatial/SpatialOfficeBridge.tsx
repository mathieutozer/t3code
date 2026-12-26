import { useRouter } from "@tanstack/react-router";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useState } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { newMessageId } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  readThreadShell,
  useDelegatedUnderParent,
  useThreadProjection,
  useThreadVisibleTurnItems,
  useVisibleThreadShells,
} from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { sortActiveThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import { useSnoozeWakeClock } from "../Sidebar.logic";

function laneActivity(thread: EnvironmentThreadShell) {
  if (thread.connectionPhase !== "connected") return "idle";
  if (thread.hasPendingApprovals || thread.hasPendingUserInput || thread.pendingSubagentRequest) {
    return "waiting";
  }
  const runtime = thread.runtime?.status;
  const status = runtime && runtime !== "idle" ? runtime : thread.latestRun?.status;
  if (thread.remoteWorking || status === "running") return "working";
  if (status === "waiting") return "waiting";
  if (
    threadRuntimeIsActive(thread.runtime) ||
    status === "queued" ||
    status === "preparing" ||
    status === "starting"
  ) {
    return "queued";
  }
  return "idle";
}

type NativePort = { postMessage: (payload: object) => void };

function nativePort(): NativePort | undefined {
  return (window as Window & { webkit?: { messageHandlers?: { spatialOffice?: NativePort } } })
    .webkit?.messageHandlers?.spatialOffice;
}

type PendingReply = {
  lane: string;
  ref: ScopedThreadRef;
  messageId: ReturnType<typeof newMessageId>;
};

export function SpatialOfficeBridge() {
  const [port] = useState(nativePort);
  return port ? <ConnectedSpatialOfficeBridge port={port} /> : null;
}

function ConnectedSpatialOfficeBridge({ port }: { port: NativePort }) {
  const router = useRouter();
  const threads = useVisibleThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const clock = useSnoozeWakeClock(threads);
  const [pending, setPending] = useState<readonly PendingReply[]>([]);
  const send = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const now = new Date(clock).toISOString();
  const lanes = sortActiveThreadsByOrderKey(
    filterVisibleThreadListThreads(threads, { delegatedUnderParent }).filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.settledOverride !== "settled" &&
        !effectiveSnoozed(thread, { now }),
    ),
  ).map((thread) => ({
    id: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    environmentId: thread.environmentId,
    threadId: thread.id,
    title: thread.title,
    connected: thread.connectionPhase === "connected",
    activity: laneActivity(thread),
  }));
  const lanesJSON = JSON.stringify(lanes);

  const receive = useStableCallback(async (event: Event) => {
    if (!(event instanceof CustomEvent) || !event.detail || typeof event.detail !== "object")
      return;
    event.preventDefault();
    const { action, lane, text } = event.detail;
    const target = lanes.find((candidate) => candidate.id === lane);
    if (!target) {
      port.postMessage({ type: "failure", lane, code: "laneUnavailable" });
      return;
    }
    const ref = scopeThreadRef(target.environmentId, target.threadId);
    if (action === "open" || action === "preview") {
      await router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
      });
      if (action === "preview") useRightPanelStore.getState().open(ref, "preview");
      return;
    }
    if (action !== "send" || typeof text !== "string" || !text.trim() || text.length > 20_000)
      return;
    const thread = readThreadShell(ref);
    if (!thread || thread.connectionPhase !== "connected") {
      port.postMessage({ type: "failure", lane, code: "laneUnavailable" });
      return;
    }
    const messageId = newMessageId();
    const result = await send({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        message: { messageId, role: "user", text: text.trim(), attachments: [] },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: "queue",
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag === "Failure") {
      port.postMessage({ type: "failure", lane, code: "sendUnconfirmed" });
      return;
    }
    setPending((current) => [...current, { lane: target.id, ref, messageId }]);
    port.postMessage({ type: "sent", lane });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes active lanes to the native window over WebKit IPC
  useEffect(() => {
    port.postMessage({ type: "lanes", lanesJSON });
  }, [port, lanesJSON]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native toolbar and voice commands arrive through WebKit
  useEffect(() => {
    window.addEventListener("spatial-office-command", receive);
    return () => window.removeEventListener("spatial-office-command", receive);
  }, [receive]);

  const remove = useStableCallback((messageId: PendingReply["messageId"]) => {
    setPending((current) => current.filter((reply) => reply.messageId !== messageId));
  });

  return pending.map((reply) => (
    <SpatialReply key={reply.messageId} reply={reply} port={port} remove={remove} />
  ));
}

function SpatialReply({
  reply,
  port,
  remove,
}: {
  reply: PendingReply;
  port: NativePort;
  remove: (messageId: PendingReply["messageId"]) => void;
}) {
  const items = useThreadVisibleTurnItems(reply.ref);
  const thread = useThreadProjection(reply.ref);
  const input = items.find(
    ({ item }) => item.type === "user_message" && item.messageId === reply.messageId,
  );
  const runId = input?.item.runId;
  const run = thread?.projection.runs.find((candidate) => candidate.id === runId);
  const ready = run?.status === "completed";
  const failed = run && ["failed", "cancelled", "interrupted", "rolled_back"].includes(run.status);
  const answer =
    ready && runId
      ? items.findLast(
          ({ item }) =>
            item.runId === runId &&
            item.type === "assistant_message" &&
            item.phase !== "commentary" &&
            item.phase !== "partial_answer" &&
            !item.streaming &&
            item.text.trim().length > 0,
        )?.item
      : undefined;
  const text = answer?.type === "assistant_message" ? answer.text : "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- delivers the answer for this voice turn to the native speaker
  useEffect(() => {
    if (!text && !failed) return;
    if (text) port.postMessage({ type: "reply", lane: reply.lane, text });
    else port.postMessage({ type: "failure", lane: reply.lane, code: "noReply" });
    remove(reply.messageId);
  }, [port, text, failed, reply, remove]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expires a native voice turn whose run produced no readable reply
  useEffect(() => {
    const timer = window.setTimeout(() => {
      port.postMessage({ type: "failure", lane: reply.lane, code: "noReply" });
      remove(reply.messageId);
    }, 15 * 60_000);
    return () => window.clearTimeout(timer);
  }, [port, reply, remove]);
  return null;
}
