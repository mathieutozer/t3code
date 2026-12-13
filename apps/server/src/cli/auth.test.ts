import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { cli } from "../binCli.ts";

const runCli = (args: ReadonlyArray<string>) => Command.runWith(cli, { version: "0.0.0" })(args);

const provideCliTestLayers = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provide(
    effect,
    Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      NetService.layer,
      FetchHttpClient.layer,
      TestConsole.layer,
    ),
  );

const makeBaseDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "t3-auth-mcp-token-cli-test-" });
});

describe("t3 auth mcp-token", () => {
  it.effect("refuses an empty or blank --name", () =>
    provideCliTestLayers(
      Effect.scoped(
        Effect.gen(function* () {
          const baseDir = yield* makeBaseDir;
          for (const name of ["", "   "]) {
            const error = yield* runCli([
              "auth",
              "mcp-token",
              "issue",
              "--base-dir",
              baseDir,
              "--name",
              name,
            ]).pipe(Effect.flip);
            // The parser reports the rejected flag value with the command's help.
            const errors = "errors" in error ? error.errors : [error];
            assert.include(
              errors.map((each) => each.message).join("\n"),
              "non-blank",
              `--name ${JSON.stringify(name)}`,
            );
          }
          // No token was issued.
          yield* runCli(["auth", "mcp-token", "list", "--base-dir", baseDir, "--json"]);
          expect(JSON.parse(String((yield* TestConsole.logLines).at(-1)))).toEqual([]);
        }),
      ),
    ),
  );

  it.effect("prints only the token on stdout, under a trimmed name", () =>
    provideCliTestLayers(
      Effect.scoped(
        Effect.gen(function* () {
          const baseDir = yield* makeBaseDir;
          yield* runCli([
            "auth",
            "mcp-token",
            "issue",
            "--base-dir",
            baseDir,
            "--name",
            "  autopilot ",
            "--runtime-mode-ceiling",
            "full-access",
          ]);
          const stdout = yield* TestConsole.logLines;
          expect(stdout).toHaveLength(1);
          expect(String(stdout[0])).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
          expect(JSON.stringify(yield* TestConsole.errorLines)).not.toContain(String(stdout[0]));

          yield* runCli(["auth", "mcp-token", "list", "--base-dir", baseDir, "--json"]);
          const listed = JSON.parse(String((yield* TestConsole.logLines).at(-1))) as ReadonlyArray<{
            readonly subject: string;
            readonly client: { readonly label?: string };
          }>;
          expect(listed.map((session) => [session.subject, session.client.label])).toEqual([
            ["mcp-client", "autopilot"],
          ]);
        }),
      ),
    ),
  );
});
