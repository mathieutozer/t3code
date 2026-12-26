/**
 * Moves a Claude session that already runs for a ticket, such as one the StoryForge autopilot
 * started with `claude --bg` in a triage checkout, into a thread whose workspace is the
 * ticket's lane worktree. The thread resumes that same session, never a fork of it: the caller
 * stops the old process first, and one session only ever maps to one thread.
 */
import { SessionAdoptFailure } from "@t3tools/contracts/autopilot";
import {
  type CommandId,
  type MessageId,
  type ProjectId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ThreadShell,
  OrchestrationV2RunStatus,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { findProjectWorktree } from "../project/projectWorktree.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

export interface SessionAdoptRequest {
  readonly projectId: ProjectId;
  readonly instanceId: ProviderInstanceId;
  readonly providerSessionId: string;
  readonly worktreePath: string;
  readonly title: string;
  /** Full access when omitted. */
  readonly runtimeMode?: RuntimeMode;
  /** The caller's ceiling: the thread never runs above it, and a thread above it takes no message. */
  readonly ceiling: RuntimeMode;
  /**
   * The model the thread runs on, in place of the one the transcript last ran on (the autopilot's
   * triage model, say). A thread already on another model is switched with `commandId`.
   */
  readonly model?: { readonly model: string; readonly commandId: CommandId };
  readonly message?: {
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly text: string;
  };
}

export interface SessionAdoptOutcome {
  readonly threadId: ThreadId;
  readonly title: string;
  /** False when an earlier adopt, or an import, already made the thread. */
  readonly created: boolean;
  readonly run: { readonly id: RunId; readonly status: OrchestrationV2RunStatus } | null;
}

/** A failure that is not about the request: a read or write the server could not make. */
export class SessionAdoptUnavailableError extends Schema.TaggedError<SessionAdoptUnavailableError>()(
  "SessionAdoptUnavailableError",
  {
    operation: Schema.Literals([
      "read-project",
      "read-session",
      "import",
      "read-thread",
      "set-model",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not adopt the session: the ${this.operation} step failed.`;
  }
}

/** The thread holds the session, but the message did not go out. */
export class SessionAdoptSendError extends Schema.TaggedError<SessionAdoptSendError>()(
  "SessionAdoptSendError",
  { threadId: ThreadId, cause: Schema.Defect() },
) {
  override get message(): string {
    const reason =
      this.cause instanceof Error && this.cause.message.length > 0 ? ` ${this.cause.message}` : "";
    return `Thread ${this.threadId} holds the session, but the message was not sent.${reason}`;
  }
}

export type SessionAdoptError =
  | SessionAdoptFailure
  | SessionAdoptUnavailableError
  | SessionAdoptSendError;

export class SessionAdopt extends Context.Service<
  SessionAdopt,
  {
    readonly adopt: (
      request: SessionAdoptRequest,
    ) => Effect.Effect<SessionAdoptOutcome, SessionAdoptError>;
  }
>()("t3/autopilot/SessionAdopt") {}

const failure = (code: SessionAdoptFailure["code"], detail: string) =>
  new SessionAdoptFailure({ code, detail });

const lowerMode = (mode: RuntimeMode, ceiling: RuntimeMode | undefined) =>
  isRuntimeModeAbove(mode, ceiling) && ceiling !== undefined ? ceiling : mode;

const make = Effect.gen(function* () {
  const importer = yield* AgentSessionImporter.AgentSessionImporter;
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const policyCeiling = settings.managedPolicy?.limits?.maxRuntimeMode;
  // One adopt at a time, so two calls for one session cannot both make its thread.
  const adopting = yield* Semaphore.make(1);
  const services = Context.make(GitVcsDriver.GitVcsDriver, git).pipe(
    Context.add(FileSystem.FileSystem, fileSystem),
  );

  const readThread = (threadId: ThreadId) =>
    threads
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError(
          (cause) => new SessionAdoptUnavailableError({ operation: "read-thread", cause }),
        ),
      );

  const holdSession = Effect.fn("SessionAdopt.holdSession")(function* (
    request: SessionAdoptRequest,
    threadId: ThreadId,
  ) {
    const project = yield* projects.getById(request.projectId).pipe(
      Effect.mapError(
        (cause) => new SessionAdoptUnavailableError({ operation: "read-project", cause }),
      ),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(failure("session_conflict", "The project was not found.")),
          onSome: Effect.succeed,
        }),
      ),
    );
    const worktreePath = yield* findProjectWorktree(project.workspaceRoot, request.worktreePath);
    if (worktreePath === null) {
      return yield* failure(
        "worktree_not_in_project",
        "worktreePath must be one of the project's git worktrees. t3_worktree_list shows them.",
      );
    }
    // Idempotent per session: a session that already has its thread keeps it.
    const existing = yield* readThread(threadId);
    if (existing !== null && existing.deletedAt === null) {
      if (existing.projectId !== request.projectId) {
        return yield* failure(
          "session_conflict",
          `The session already belongs to thread ${threadId} in another project.`,
        );
      }
      return { thread: existing, created: false };
    }
    const session = yield* scanner
      .readClaudeSession({
        providerInstanceId: request.instanceId,
        providerSessionId: request.providerSessionId,
      })
      .pipe(
        Effect.mapError(
          (cause) => new SessionAdoptUnavailableError({ operation: "read-session", cause }),
        ),
      );
    if (session._tag === "NotFound") {
      return yield* failure(
        "session_not_found",
        `No session ${request.providerSessionId} was found for the Claude instance ${request.instanceId}.`,
      );
    }
    if (session._tag === "Unreadable") {
      return yield* failure(
        "session_unreadable",
        `The transcript of session ${request.providerSessionId} could not be read.`,
      );
    }
    const branch = yield* git
      .readCurrentBranch(worktreePath)
      .pipe(Effect.orElseSucceed(() => null));
    yield* importer
      .importSession({
        projectId: request.projectId,
        workspaceRoot: project.workspaceRoot,
        runtimeMode: lowerMode(
          lowerMode(request.runtimeMode ?? "full-access", request.ceiling),
          policyCeiling,
        ),
        session: {
          _tag: "Importable",
          thread: {
            ...session.thread,
            title: request.title,
            ...(request.model === undefined ? {} : { model: request.model.model }),
          },
          source: session.source,
          worktree: { path: worktreePath, branch },
        },
      })
      .pipe(
        Effect.mapError(
          (cause) => new SessionAdoptUnavailableError({ operation: "import", cause }),
        ),
      );
    // Another thread may own the session natively; then no thread holds it under this id.
    const adopted = yield* readThread(threadId);
    if (adopted === null || adopted.deletedAt !== null || adopted.projectId !== request.projectId) {
      return yield* failure(
        "session_conflict",
        `Session ${request.providerSessionId} already runs in another thread, so it was not adopted.`,
      );
    }
    return { thread: adopted, created: true };
  });

  // A thread made earlier keeps its model unless the caller names another: then it is switched
  // in place, so the session still has one thread, and before any message runs on the old model.
  const applyModel = Effect.fn("SessionAdopt.applyModel")(function* (
    thread: OrchestrationV2ThreadShell,
    model: NonNullable<SessionAdoptRequest["model"]>,
  ) {
    if (thread.modelSelection.model === model.model) return;
    yield* threads
      .dispatch({
        type: "thread.model-selection.set",
        commandId: model.commandId,
        threadId: thread.id,
        modelSelection: { instanceId: thread.modelSelection.instanceId, model: model.model },
      })
      .pipe(
        Effect.mapError(
          (cause) => new SessionAdoptUnavailableError({ operation: "set-model", cause }),
        ),
      );
  });

  const send = Effect.fn("SessionAdopt.send")(function* (
    request: SessionAdoptRequest,
    thread: OrchestrationV2ThreadShell,
    message: NonNullable<SessionAdoptRequest["message"]>,
  ) {
    if (isRuntimeModeAbove(thread.runtimeMode, request.ceiling)) {
      return yield* failure(
        "runtime_mode_escalation_denied",
        `Thread ${thread.id} runs in ${thread.runtimeMode}, above this caller's ${request.ceiling}.`,
      );
    }
    // Queued, never steered: the message never joins a turn already running.
    const sent = yield* threads
      .sendToThread({
        projectId: thread.projectId,
        commandId: message.commandId,
        threadId: thread.id,
        messageId: message.messageId,
        text: message.text,
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(Effect.mapError((cause) => new SessionAdoptSendError({ threadId: thread.id, cause })));
    return { id: sent.run.id, status: sent.run.status };
  });

  const adopt = Effect.fn("SessionAdopt.adopt")(function* (request: SessionAdoptRequest) {
    // The id names the thread and the transcript file, so nothing else may reach either.
    if (!AgentSessionScanner.CLAUDE_SESSION_ID_PATTERN.test(request.providerSessionId)) {
      return yield* failure(
        "session_not_found",
        `${request.providerSessionId} is not a Claude session id.`,
      );
    }
    const threadId = ThreadId.make(`import:${request.instanceId}:${request.providerSessionId}`);
    const { thread, created } = yield* holdSession(request, threadId).pipe(
      adopting.withPermits(1),
      Effect.provide(services),
    );
    if (request.model !== undefined) yield* applyModel(thread, request.model);
    const run = request.message?.text.trim() ? yield* send(request, thread, request.message) : null;
    return { threadId: thread.id, title: thread.title, created, run } satisfies SessionAdoptOutcome;
  });

  return SessionAdopt.of({ adopt });
});

export const layer = Layer.effect(SessionAdopt, make);
