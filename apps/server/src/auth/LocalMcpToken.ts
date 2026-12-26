/**
 * A long-lived MCP token for a program on this machine, accepted on `/mcp` only from loopback.
 * Only HTTP proxies are caught, by their forwarding headers: TCP-level forwards (`ssh -L`,
 * `tailscale serve --tcp`) arrive from loopback without such headers and are accepted.
 */
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import type * as EnvironmentAuth from "./EnvironmentAuth.ts";

/** How long an MCP client session lasts, and how far a renewal moves it back out. */
export const MCP_CLIENT_SESSION_TTL = Duration.days(30);
// A renewable session moves back out to its full lifetime when a call finds it this far short,
// so a used one never expires and a busy one writes at most once per step.
export const MCP_SESSION_RENEWAL_STEP = Duration.days(1);

/** The new expiry for a renewable session (a peer link's, a local token's) when one is due. */
export const renewIfDue = (
  session: { readonly expiresAt: DateTime.DateTime },
  now: DateTime.DateTime,
): Option.Option<DateTime.Utc> => {
  const renewed = DateTime.add(DateTime.toUtc(now), {
    milliseconds: Duration.toMillis(MCP_CLIENT_SESSION_TTL),
  });
  return renewed.epochMilliseconds - session.expiresAt.epochMilliseconds >=
    Duration.toMillis(MCP_SESSION_RENEWAL_STEP)
    ? Option.some(renewed)
    : Option.none();
};

// Deliberately stricter than auth/utils.ts `readRemoteAddressFromSource`/`isLoopbackIpAddress`:
// the socket's address only (no `remoteAddress` fallback) and this exact set, not 127.0.0.0/8.
const LOOPBACK_PEERS: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export const isLoopbackPeer = (address: string | undefined): boolean =>
  address !== undefined && LOOPBACK_PEERS.has(address);

/** The connecting socket's address. Never a header: those are the client's to write. */
const socketPeerAddress = (request: HttpServerRequest.HttpServerRequest): string | undefined => {
  const socket: unknown = (request.source as { readonly socket?: unknown } | undefined)?.socket;
  if (typeof socket !== "object" || socket === null) return undefined;
  const address: unknown = (socket as { readonly remoteAddress?: unknown }).remoteAddress;
  return typeof address === "string" ? address : undefined;
};

// A local reverse proxy (Tailscale Serve) connects from loopback on a remote client's behalf
// and says so in these.
const PROXY_HEADERS = ["x-forwarded-for", "forwarded"] as const;

/** Whether a local-only token may be used on this request: from loopback, not via a proxy. */
export const isLocalRequest = (request: HttpServerRequest.HttpServerRequest): boolean =>
  PROXY_HEADERS.every((header) => request.headers[header] === undefined) &&
  isLoopbackPeer(socketPeerAddress(request));

export type LocalMcpTokenCeiling = Exclude<AuthMcpClientAccess, "read-only">;

/** Issues a local-only MCP client session. The token is the caller's to print once. */
export const issueLocalMcpToken = (
  environmentAuth: EnvironmentAuth.EnvironmentAuth["Service"],
  input: { readonly name: string; readonly runtimeModeCeiling?: LocalMcpTokenCeiling },
): Effect.Effect<
  {
    readonly sessionId: AuthSessionId;
    readonly token: string;
    readonly expiresAt: DateTime.DateTime;
  },
  EnvironmentAuth.ServerAuthInvalidCredentialError | EnvironmentAuth.ServerAuthInternalError
> =>
  environmentAuth.issueMcpClientSession({
    label: input.name,
    access: input.runtimeModeCeiling ?? "approval-required",
    peerLink: false,
    localOnly: true,
    client: { deviceType: "bot" },
  });
