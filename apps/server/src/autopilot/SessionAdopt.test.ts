import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as SessionAdopt from "./SessionAdopt.ts";

const projectId = ProjectId.make("adopt-project");
const instanceId = ProviderInstanceId.make("autopilot");
const sessionId = "8f14e45f-ceea-467a-9d2b-3c1a5f0e2b11";
const timestamp = "2026-12-12T10:00:00.000Z";

const stores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const persistence = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProviderSessionRuntime.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  ProjectionMaintenance.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  NodeServices.layer,
);

const foundSession = {
  _tag: "Found" as const,
  thread: {
    source: "claudeAgent" as const,
    providerInstanceId: instanceId,
    providerSessionId: sessionId,
    title: "Triage FB-12",
    model: "claude-opus-4-6",
    createdAt: timestamp,
    updatedAt: timestamp,
    omittedMessageCount: 0,
    messages: [
      { role: "user" as const, text: "Triage FB-12", createdAt: timestamp },
      { role: "assistant" as const, text: "It is a layout bug.", createdAt: timestamp },
    ],
  },
  source: {
    provider: "claudeAgent" as const,
    providerInstanceId: instanceId,
    providerSessionId: sessionId,
    filePath: `/home/.claude/projects/-triage/${sessionId}.jsonl`,
    size: 100,
    mtimeMs: 2,
    device: 3,
    inode: 4,
    birthtimeMs: 1,
  },
} satisfies AgentSessionScanner.AgentSessionClaudeSession;

const makeAdopt = Effect.fn(function* (options?: {
  readonly session?: AgentSessionScanner.AgentSessionClaudeSession;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "adopt-project-" });
  const lane = path.join(root, "lanes", "w1");
  const outside = path.join(root, "elsewhere");
  yield* fileSystem.makeDirectory(lane, { recursive: true });
  yield* fileSystem.makeDirectory(outside, { recursive: true });
  const sent: Array<ThreadManagement.ThreadManagementSendInput> = [];
  const dispatched: Array<OrchestrationV2ServerCommand> = [];
  const receipts = new Map<CommandId, ThreadManagement.ThreadManagementSendResult>();
  let reads = 0;
  const scanner = Layer.mock(AgentSessionScanner.AgentSessionScanner)({
    readClaudeSession: (input) =>
      Effect.sync(() => {
        reads += 1;
        const session = options?.session ?? foundSession;
        return input.providerInstanceId === instanceId && input.providerSessionId === sessionId
          ? session
          : ({ _tag: "NotFound" } as const);
      }),
  });
  const projects = Layer.mock(ProjectService.ProjectService)({
    getById: () =>
      Effect.succeedSome({
        id: projectId,
        title: "StoryForge",
        workspaceRoot: root,
        defaultModelSelection: null,
        scripts: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        deletedAt: null,
      }),
  });
  const orchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
    getThreadRecords: (threadId, fields) =>
      projections
        .getThreadRecords(threadId, fields)
        .pipe(
          Effect.mapError(
            (cause) => new Orchestrator.OrchestratorProjectionError({ threadId, cause }),
          ),
        ),
  });
  const importer = AgentSessionImporter.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        scanner,
        projects,
        orchestrator,
        ServerSettings.layerTest(),
        Layer.succeed(EventSink.EventSinkV2, yield* EventSink.EventSinkV2),
        Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2),
        Layer.succeed(
          ProjectionMaintenance.ProjectionMaintenanceV2,
          yield* ProjectionMaintenance.ProjectionMaintenanceV2,
        ),
        Layer.succeed(
          ProviderSessionRuntime.ProviderSessionRuntimeRepository,
          yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
        ),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
        Layer.succeed(
          ThreadCommandExecutor.ThreadCommandExecutor,
          yield* ThreadCommandExecutor.make,
        ),
      ),
    ),
  );
  const context = yield* Layer.build(
    SessionAdopt.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          importer,
          scanner,
          projects,
          ServerSettings.layerTest(),
          Layer.succeed(FileSystem.FileSystem, fileSystem),
          Layer.mock(GitVcsDriver.GitVcsDriver)({
            listWorktreePaths: () => Effect.succeed([root, lane]),
            readCurrentBranch: (cwd) => Effect.succeed(cwd === lane ? "lane/w1" : "main"),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (threadId) =>
              projections.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null)),
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command);
                return { sequence: dispatched.length } as Orchestrator.OrchestratorV2DispatchResult;
              }),
            // Like the real service, a command id it accepted replays its receipt.
            sendToThread: (input) =>
              Effect.sync(() => {
                const replayed = receipts.get(input.commandId);
                if (replayed !== undefined) return replayed;
                sent.push(input);
                const result = {
                  run: { id: RunId.make(`run:${sent.length}`), status: "running" },
                } as unknown as ThreadManagement.ThreadManagementSendResult;
                receipts.set(input.commandId, result);
                return result;
              }),
          }),
        ),
      ),
    ),
  );
  const service = Context.get(context, SessionAdopt.SessionAdopt);
  const adopt = (input?: {
    readonly worktreePath?: string;
    readonly providerSessionId?: string;
    readonly runtimeMode?: RuntimeMode;
    readonly ceiling?: RuntimeMode;
    readonly model?: string;
    readonly message?: string;
    /** The ids the MCP handler derives from a clientRequestId; fresh ones otherwise. */
    readonly requestKey?: string;
  }) =>
    service.adopt({
      projectId,
      instanceId,
      providerSessionId: input?.providerSessionId ?? sessionId,
      worktreePath: input?.worktreePath ?? lane,
      title: "FB-12: Fix the layout",
      ...(input?.runtimeMode === undefined ? {} : { runtimeMode: input.runtimeMode }),
      ceiling: input?.ceiling ?? "full-access",
      ...(input?.model === undefined
        ? {}
        : {
            model: {
              model: input.model,
              commandId: CommandId.make(`adopt-model:${input.requestKey ?? dispatched.length}`),
            },
          }),
      ...(input?.message === undefined
        ? {}
        : {
            message: {
              commandId: CommandId.make(`adopt:${input.requestKey ?? sent.length}`),
              messageId: MessageId.make(`adopt:${input.requestKey ?? sent.length}`),
              text: input.message,
            },
          }),
    });
  return {
    adopt,
    lane,
    outside,
    sent,
    dispatched,
    reads: () => reads,
  };
});

const threadId = ThreadId.make(`import:${instanceId}:${sessionId}`);

const adoptFailure = (
  effect: Effect.Effect<SessionAdopt.SessionAdoptOutcome, SessionAdopt.SessionAdoptError>,
) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => (error._tag === "SessionAdoptFailure" ? error.code : error._tag)),
  );

it.effect("adopts a session into the given worktree with a resume cursor", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const harness = yield* makeAdopt();
    // The thread keeps the path Git registered for the worktree.
    const lane = harness.lane;

    const adopted = yield* harness.adopt();

    expect(adopted).toMatchObject({ threadId, created: true, run: null });
    expect(harness.sent).toEqual([]);
    const records = yield* projections.getThreadRecords(threadId, ["messages", "providerThreads"]);
    expect(records.thread).toMatchObject({
      projectId,
      title: "FB-12: Fix the layout",
      worktreePath: lane,
      branch: "lane/w1",
      runtimeMode: "full-access",
      providerInstanceId: instanceId,
    });
    expect(records.messages.map((message) => message.text)).toEqual([
      "Triage FB-12",
      "It is a layout bug.",
    ]);
    expect(records.providerThreads[0]?.nativeThreadRef?.nativeId).toBe(sessionId);
    expect((yield* runtimes.list()).find((runtime) => runtime.threadId === threadId)).toMatchObject(
      {
        providerInstanceId: instanceId,
        resumeCursor: { threadId, resume: sessionId },
        runtimePayload: { cwd: lane },
      },
    );
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("second adopt of the same session returns the same thread and sends the message", () =>
  Effect.gen(function* () {
    const harness = yield* makeAdopt();
    const first = yield* harness.adopt();
    const second = yield* harness.adopt({ message: "Implement the fix." });

    expect(second).toMatchObject({
      threadId: first.threadId,
      created: false,
      run: { id: "run:1", status: "running" },
    });
    // The thread already holds the session, so the transcript is not read again.
    expect(harness.reads()).toBe(1);
    expect(harness.sent).toMatchObject([
      { projectId, threadId, text: "Implement the fix.", mode: "queue", attachments: [] },
    ]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("a first adopt with a message sends it to the new thread", () =>
  Effect.gen(function* () {
    const harness = yield* makeAdopt();
    const adopted = yield* harness.adopt({ message: "Start on the lane." });

    expect(adopted).toMatchObject({ threadId, created: true, run: { id: "run:1" } });
    expect(harness.sent).toMatchObject([{ threadId, text: "Start on the lane." }]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("rejects a worktree outside the project", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const harness = yield* makeAdopt();

    expect(yield* adoptFailure(harness.adopt({ worktreePath: harness.outside }))).toBe(
      "worktree_not_in_project",
    );
    expect(yield* adoptFailure(harness.adopt({ worktreePath: "/does/not/exist" }))).toBe(
      "worktree_not_in_project",
    );
    expect(yield* Effect.option(projections.getThread(threadId))).toEqual(Option.none());
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("rejects an unknown session id", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const harness = yield* makeAdopt();

    expect(
      yield* adoptFailure(
        harness.adopt({ providerSessionId: "0b7c1a52-3f0e-4c4d-8a8e-1f2d3c4b5a69" }),
      ),
    ).toBe("session_not_found");
    expect(yield* adoptFailure(harness.adopt({ providerSessionId: "../../etc/passwd" }))).toBe(
      "session_not_found",
    );
    expect(yield* Effect.option(projections.getThread(threadId))).toEqual(Option.none());
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("rejects a session whose transcript cannot be read", () =>
  Effect.gen(function* () {
    const harness = yield* makeAdopt({ session: { _tag: "Unreadable" } });

    expect(yield* adoptFailure(harness.adopt())).toBe("session_unreadable");
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("runtime mode is capped by the caller's ceiling", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const harness = yield* makeAdopt();

    yield* harness.adopt({ runtimeMode: "full-access", ceiling: "auto-accept-edits" });

    expect((yield* projections.getThread(threadId)).runtimeMode).toBe("auto-accept-edits");
    // A thread above the caller's ceiling takes no message from it.
    expect(
      yield* adoptFailure(harness.adopt({ ceiling: "approval-required", message: "Go." })),
    ).toBe("runtime_mode_escalation_denied");
    expect(harness.sent).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("an omitted runtime mode asks for full access, so it takes the caller's ceiling", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const harness = yield* makeAdopt();

    yield* harness.adopt({ ceiling: "approval-required" });

    expect((yield* projections.getThread(threadId)).runtimeMode).toBe("approval-required");
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("a replayed adopt with the same message ids sends nothing new", () =>
  Effect.gen(function* () {
    const harness = yield* makeAdopt();
    const first = yield* harness.adopt({ message: "Implement the fix.", requestKey: "fb-12" });
    const replayed = yield* harness.adopt({ message: "Implement the fix.", requestKey: "fb-12" });

    expect(harness.sent).toHaveLength(1);
    expect(replayed).toEqual({ ...first, created: false });
    expect(harness.sent[0]).toMatchObject({ commandId: "adopt:fb-12", messageId: "adopt:fb-12" });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("adopts on the requested model, not the one the transcript ran on", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const harness = yield* makeAdopt();

    // The transcript ran on the triage model; the lane runs the ticket's.
    yield* harness.adopt({ model: "claude-opus-4-8" });

    expect((yield* projections.getThread(threadId)).modelSelection).toEqual({
      instanceId,
      model: "claude-opus-4-8",
    });
    expect(harness.dispatched).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("an omitted model keeps the transcript's", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const harness = yield* makeAdopt();

    yield* harness.adopt();

    expect((yield* projections.getThread(threadId)).modelSelection.model).toBe("claude-opus-4-6");
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("a later adopt with another model sets it on the same thread before the message", () =>
  Effect.gen(function* () {
    const harness = yield* makeAdopt();
    yield* harness.adopt();

    const again = yield* harness.adopt({
      model: "claude-opus-4-8",
      message: "Implement the fix.",
      requestKey: "fb-12",
    });

    expect(again).toMatchObject({ threadId, created: false });
    expect(harness.reads()).toBe(1);
    expect(harness.dispatched).toEqual([
      {
        type: "thread.model-selection.set",
        commandId: "adopt-model:fb-12",
        threadId,
        modelSelection: { instanceId, model: "claude-opus-4-8" },
      },
    ]);
    expect(harness.sent).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("a later adopt on the model the thread already runs sets nothing", () =>
  Effect.gen(function* () {
    const harness = yield* makeAdopt();
    yield* harness.adopt({ model: "claude-opus-4-8" });
    yield* harness.adopt({ model: "claude-opus-4-8", message: "Go." });

    expect(harness.dispatched).toEqual([]);
    expect(harness.sent).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);
