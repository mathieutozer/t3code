import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

/**
 * The path Git registered for `worktreePath` among the project's worktrees, or null when it is
 * none of them. Paths compare resolved, so a symlink to a worktree finds the worktree.
 */
export const findProjectWorktree = Effect.fn("findProjectWorktree")(function* (
  workspaceRoot: string,
  worktreePath: string,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const real = (path: string) => fileSystem.realPath(path).pipe(Effect.orElseSucceed(() => null));
  const requested = yield* real(worktreePath);
  if (requested === null) return null;
  const registered = yield* git
    .listWorktreePaths(workspaceRoot)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const candidate of registered) {
    if ((yield* real(candidate)) === requested) return candidate;
  }
  return null;
});
