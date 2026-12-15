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
  /** The daily release's last run, and the Merrimo web deploy it made. */
  readonly dailyLastRun: string;
  readonly dailyWebDeploy: string;
  readonly dailyStdoutLog: string;
  readonly dailyStderrLog: string;
  /** One `<YYYY-MM-DD>/report.json` per nightly full-suite run. */
  readonly nightlyDir: string;
  /** The Trippy checkout whose `origin/main` the web deploy is compared with (read only). */
  readonly trippyCheckout: string;
  readonly reviewerLog: string;
  readonly memSamplerLog: string;
  readonly doctorLast: string;
  readonly doctorHandoff: string;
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
    dailyLastRun: `${root}/.storyforge-daily/last-run.json`,
    dailyWebDeploy: `${root}/.storyforge-daily/web-deploy.json`,
    dailyStdoutLog: `${root}/Library/Logs/storyforge-daily.stdout.log`,
    dailyStderrLog: `${root}/Library/Logs/storyforge-daily.stderr.log`,
    nightlyDir: `${root}/.storyforge-autopilot/nightly`,
    trippyCheckout: `${root}/code/Trippy`,
    reviewerLog: `${root}/Library/Logs/pr-reviewer.stdout.log`,
    memSamplerLog: `${root}/Library/Logs/mem-sampler.log`,
    doctorLast: `${root}/.local/share/autopilot-doctor/watchdog-last.json`,
    doctorHandoff: `${root}/.local/share/autopilot-doctor/HANDOFF.md`,
  };
}
