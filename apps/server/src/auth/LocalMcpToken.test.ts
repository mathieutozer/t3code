import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as LocalMcpToken from "./LocalMcpToken.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const DAY = 24 * 60 * 60 * 1000;

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-local-mcp-token-test-" })),
);

/** A `/mcp` request as the Node server sees it: the peer is the socket's, not a header's. */
const mcpRequest = (
  token: string,
  options?: { readonly peer?: string; readonly headers?: Record<string, string> },
): HttpServerRequest.HttpServerRequest =>
  ({
    cookies: {},
    headers: { authorization: `Bearer ${token}`, ...options?.headers },
    source: { socket: { remoteAddress: options?.peer ?? "127.0.0.1" } },
  }) as unknown as HttpServerRequest.HttpServerRequest;

const refusedOrAccess = (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
) =>
  auth.authenticateMcpClient(request).pipe(
    Effect.map((client) => client.access),
    Effect.catchTags({
      ServerAuthInvalidCredentialError: () => Effect.succeed("refused" as const),
    }),
  );

const listedExpiry = (auth: EnvironmentAuth.EnvironmentAuth["Service"], sessionId: string) =>
  auth
    .listSessions()
    .pipe(
      Effect.map(
        (sessions) =>
          sessions.find((listed) => listed.sessionId === sessionId)?.expiresAt.epochMilliseconds,
      ),
    );

it("isLoopbackPeer accepts only loopback socket addresses", () => {
  expect(LocalMcpToken.isLoopbackPeer("127.0.0.1")).toBe(true);
  expect(LocalMcpToken.isLoopbackPeer("::1")).toBe(true);
  expect(LocalMcpToken.isLoopbackPeer("::ffff:127.0.0.1")).toBe(true);
  expect(LocalMcpToken.isLoopbackPeer("100.78.49.12")).toBe(false);
  expect(LocalMcpToken.isLoopbackPeer("192.168.1.50")).toBe(false);
  expect(LocalMcpToken.isLoopbackPeer("::ffff:100.78.49.12")).toBe(false);
  expect(LocalMcpToken.isLoopbackPeer("")).toBe(false);
  expect(LocalMcpToken.isLoopbackPeer(undefined)).toBe(false);
});

it("renewIfDue moves an expiry a day or more short back out to the full window", () => {
  const now = DateTime.makeUnsafe(1_000 * DAY);
  const full = now.epochMilliseconds + 30 * DAY;
  const renewed = LocalMcpToken.renewIfDue({ expiresAt: DateTime.makeUnsafe(full - DAY - 1) }, now);
  expect(Option.map(renewed, (expiry) => expiry.epochMilliseconds)).toEqual(Option.some(full));
  expect(LocalMcpToken.renewIfDue({ expiresAt: DateTime.makeUnsafe(full - DAY + 1) }, now)).toEqual(
    Option.none(),
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))("LocalMcpToken", (it) => {
  it.effect("issues a token that authenticates /mcp from loopback with full-access ceiling", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issued = yield* LocalMcpToken.issueLocalMcpToken(auth, {
        name: "autopilot",
        runtimeModeCeiling: "full-access",
      });

      const client = yield* auth.authenticateMcpClient(mcpRequest(issued.token));
      expect(client.label).toBe("autopilot");
      expect(client.access).toBe("full-access");
      expect(client.peerLink).toBe(false);
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token, { peer: "::1" }))).toBe(
        "full-access",
      );
      expect(
        yield* refusedOrAccess(auth, mcpRequest(issued.token, { peer: "::ffff:127.0.0.1" })),
      ).toBe("full-access");

      // An ordinary, Authorized clients session.
      const listed = (yield* auth.listSessions()).find(
        (session) => session.sessionId === issued.sessionId,
      );
      expect(listed?.subject).toBe("mcp-client");
      expect(listed?.method).toBe("bearer-access-token");
      expect(listed?.client.label).toBe("autopilot");
      expect(listed?.scopes).toContain("orchestration:operate");
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );

  it.effect("defaults the ceiling to approval-required", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issued = yield* LocalMcpToken.issueLocalMcpToken(auth, { name: "autopilot" });
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token))).toBe("approval-required");
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );

  it.effect("rejects a local token from a non-loopback peer", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issued = yield* LocalMcpToken.issueLocalMcpToken(auth, {
        name: "autopilot",
        runtimeModeCeiling: "full-access",
      });
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token, { peer: "100.78.49.12" }))).toBe(
        "refused",
      );
      expect(
        yield* refusedOrAccess(auth, mcpRequest(issued.token, { peer: "::ffff:100.78.49.12" })),
      ).toBe("refused");
      // No socket to judge by is not loopback either.
      expect(
        yield* refusedOrAccess(auth, {
          cookies: {},
          headers: { authorization: `Bearer ${issued.token}` },
        } as unknown as HttpServerRequest.HttpServerRequest),
      ).toBe("refused");
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );

  it.effect("rejects a local token when X-Forwarded-For is present", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issued = yield* LocalMcpToken.issueLocalMcpToken(auth, {
        name: "autopilot",
        runtimeModeCeiling: "full-access",
      });
      // A local reverse proxy (Tailscale Serve) connects from loopback and says who it serves.
      expect(
        yield* refusedOrAccess(
          auth,
          mcpRequest(issued.token, { headers: { "x-forwarded-for": "100.78.49.12" } }),
        ),
      ).toBe("refused");
      expect(
        yield* refusedOrAccess(
          auth,
          mcpRequest(issued.token, { headers: { "x-forwarded-for": "127.0.0.1" } }),
        ),
      ).toBe("refused");
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );

  it.effect("renews a local session that is more than a day short", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issuedAt = (yield* DateTime.now).epochMilliseconds;
      const issued = yield* LocalMcpToken.issueLocalMcpToken(auth, {
        name: "autopilot",
        runtimeModeCeiling: "full-access",
      });
      expect(yield* listedExpiry(auth, issued.sessionId)).toBe(issuedAt + 30 * DAY);

      yield* TestClock.adjust("20 days");
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token))).toBe("full-access");
      expect(yield* listedExpiry(auth, issued.sessionId)).toBe(issuedAt + 50 * DAY);

      // Day 45: past the token's own 30 days, so only the renewal keeps it working.
      yield* TestClock.adjust("25 days");
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token))).toBe("full-access");
      expect(yield* listedExpiry(auth, issued.sessionId)).toBe(issuedAt + 75 * DAY);

      // Unused for the whole window, it ends: Settings shows it until then.
      yield* TestClock.adjust("31 days");
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token))).toBe("refused");
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );

  it.effect("does not renew on a refused non-loopback attempt", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issuedAt = (yield* DateTime.now).epochMilliseconds;
      const issued = yield* LocalMcpToken.issueLocalMcpToken(auth, {
        name: "autopilot",
        runtimeModeCeiling: "full-access",
      });

      // Due for renewal, but the loopback check comes first.
      yield* TestClock.adjust("20 days");
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token, { peer: "100.78.49.12" }))).toBe(
        "refused",
      );
      expect(yield* listedExpiry(auth, issued.sessionId)).toBe(issuedAt + 30 * DAY);
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );

  it.effect("does not write on every call", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issuedAt = (yield* DateTime.now).epochMilliseconds;
      const issued = yield* LocalMcpToken.issueLocalMcpToken(auth, {
        name: "autopilot",
        runtimeModeCeiling: "full-access",
      });

      yield* TestClock.adjust("12 hours");
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token))).toBe("full-access");
      expect(yield* listedExpiry(auth, issued.sessionId)).toBe(issuedAt + 30 * DAY);
      yield* TestClock.adjust("11 hours");
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token))).toBe("full-access");
      expect(yield* listedExpiry(auth, issued.sessionId)).toBe(issuedAt + 30 * DAY);
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );

  it.effect("revoked token is rejected", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issued = yield* LocalMcpToken.issueLocalMcpToken(auth, {
        name: "autopilot",
        runtimeModeCeiling: "full-access",
      });
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token))).toBe("full-access");
      expect(yield* auth.revokeSession(issued.sessionId)).toBe(true);
      expect(yield* refusedOrAccess(auth, mcpRequest(issued.token))).toBe("refused");
      expect(yield* listedExpiry(auth, issued.sessionId)).toBeUndefined();
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );

  it.effect("leaves other MCP clients' tokens to their own rules", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const issuedAt = (yield* DateTime.now).epochMilliseconds;
      const outside = yield* auth.issueMcpClientSession({
        label: "ChatGPT",
        access: "auto",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      // Not loopback-bound: a signed-in agent may reach /mcp from anywhere.
      expect(
        yield* refusedOrAccess(auth, mcpRequest(outside.token, { peer: "100.78.49.12" })),
      ).toBe("auto");
      // Nor renewed: it still ends 30 days after sign-in.
      yield* TestClock.adjust("20 days");
      expect(yield* refusedOrAccess(auth, mcpRequest(outside.token))).toBe("auto");
      expect(yield* listedExpiry(auth, outside.sessionId)).toBe(issuedAt + 30 * DAY);
    }).pipe(Effect.provide(layerEnvironmentAuth)),
  );
});
