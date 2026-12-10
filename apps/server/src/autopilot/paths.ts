export interface AutopilotPaths {
  /** The autopilot's state files; a change here is what makes `status --json` worth running. */
  readonly stateDir: string;
  /** Present while the autopilot is paused (`storyforge-autopilot pause` writes it, `resume` removes it). */
  readonly pauseFile: string;
  /** The last tick's time and decision; rewritten every tick even when nothing changed. */
  readonly lastTickFile: string;
  /** One folder per build holding `manifest.json`, plus `.flow-results/*.json`. */
  readonly buildsDir: string;
  readonly flowResultsDir: string;
  readonly diskWatchLog: string;
  readonly diskWatchState: string;
}

// The autopilot only runs on macOS hosts, so these are POSIX paths.
export function autopilotPaths(
  home: string,
  env: Record<string, string | undefined>,
): AutopilotPaths {
  const root = home.replace(/\/+$/, "");
  const buildsDir =
    env.STORYFORGE_BUILDS_DIR?.trim() || `${root}/Library/Application Support/StoryForgeBuilds`;
  return {
    stateDir: `${root}/.storyforge-autopilot`,
    pauseFile: `${root}/.storyforge-autopilot/PAUSE`,
    lastTickFile: `${root}/.storyforge-autopilot/last-tick.json`,
    buildsDir,
    flowResultsDir: `${buildsDir.replace(/\/+$/, "")}/.flow-results`,
    diskWatchLog: `${root}/Library/Logs/autopilot-doctor-disk-watch.log`,
    diskWatchState: `${root}/.local/share/autopilot-doctor/disk-watch-state.json`,
  };
}
