# Autopilot and build resources

The **Autopilot** and **Build resources** pages show the StoryForge autopilot and its build machine from any T3 Code client. They are read mostly as a dashboard, with a few buttons for the things you would otherwise do in a terminal.

- **Open the pages**: Click **Autopilot** or **Build resources** in the sidebar (web and desktop), or open the **Autopilot** tab on iPhone.
- **Where they appear**: On any connected device (web, desktop, iPhone), as long as one of its connected environments is a server where `storyforge-autopilot` is installed. The pages are not limited to that server's own screen. If you connect your laptop to the Mac Studio, the pages show up on the laptop.
- **When they are missing**: On a server without `storyforge-autopilot` on your login-shell `PATH`, the icons and pages stay hidden and nothing logs errors. If none of your connected environments has it, opening the page says so.

## What the pages show

**Autopilot** has three tabs:

- **Work**: Whether the autopilot is running or paused, when it last ran a step, how many steps it did today, the lanes (`w1`, triage, nightly and so on) with the ticket each one holds, the tickets that need you, and what is queued next.
- **Builds**: The builds the autopilot has made, with their ticket, branch and whether they are still building. Mac builds can be launched.
- **Checks**: The results of recent checks, with the step that failed.

**Build resources** shows the Studio's resource pool (what is available, in use, unhealthy or drained, and who holds each lease), free disk and swap, and a chart of free disk over the last 24 hours from the overnight disk watch.

T3 only reads the autopilot's files and runs its commands. It never writes the autopilot's state itself. If part of the data cannot be read, that section keeps its last good values and shows **This may be out of date** with the time it was last updated. The other sections keep updating.

## What the buttons do

The buttons need full access on that server, and are off without it. Each one runs a command on the server, then refreshes the page.

| Button                                                  | Command it runs                                                 |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| **Pause** / **Resume**                                  | `storyforge-autopilot pause` or `storyforge-autopilot resume`   |
| **Release** (on a held lane), **Release lane** (iPhone) | `storyforge-autopilot release <lane>`                           |
| **Release** (on a pool resource)                        | `resource-pool release <lease id>`                              |
| **Mark works**                                          | `storyforge-autopilot notion comment FB-<n> --as-user --body=…` |
| **Launch build on Studio**                              | `open -n <build folder>/<app>.app`                              |

Notes:

- **Mark works** posts the comment `works` on the ticket as you, so the autopilot lands it. It uses `--as-user`, which needs the matching Trippy change installed on that server. Without it, the command fails and the page shows the error. Pressing it twice within 10 seconds, even from two devices, posts one comment.
- **Reply** on the iPhone ticket screen posts your own text the same way.
- **Release** on a lane stops the lane's agent sessions and unassigns its ticket, so the lane takes new work. It is offered only for a lane whose ticket is held, and asks you to confirm first. On the web it is in the lanes table on the **Work** tab; on iPhone it is **Release lane** on the held ticket's screen.
- **Release** on a pool resource frees a lease the Studio holds. The pool refuses leases that belong to another machine, and its message is shown.
- **Launch build on Studio** (on iPhone, **Launch build on Mac Studio**) opens the ticket's newest Mac build; a ticket with only web builds has nothing to launch. It only works for builds inside the autopilot's builds folder.
- **Pause** and **Resume** show at once: T3 reads the autopilot's `PAUSE` file right after the command.
- Every command gets a 30 second limit. A failure shows as **Autopilot action failed** with the first part of the error.
- Buttons are disabled while an action is running.

## How often it refreshes

`storyforge-autopilot status --json` is slow and heavy, so T3 runs it only while a T3 client is connected to that server, at most once every 30 seconds: when the autopilot's state changed, or every 5 minutes otherwise. A routine tick that decides nothing new does not count as a change. The pause state and the last tick time are read straight from the autopilot's small files instead. With no client connected, T3 does not run it at all; the first client to connect gets a fresh run, and the `t3_autopilot_status` tool asks for one when its data is out of date.

Pool and disk data refresh every 15 seconds while a client is connected, every 5 minutes otherwise. Builds and checks update when their folders change. If T3 stops being able to watch one of those folders, the section shows **This may be out of date** until the watch is back; T3 retries it on its own.

## Agents and MCP

Agents running in T3 threads on a server with the autopilot get three tools:

- `t3_autopilot_status`: Reads the state. Pass `section` as `all` (default), `work`, `builds`, `checks` or `resources` to get only that part.
- `t3_autopilot_set_paused`: Pauses or resumes the autopilot.
- `t3_autopilot_release_lane`: Releases a lane such as `w1`, `triage` or `nightly`.

The tools are hidden on servers without `storyforge-autopilot`. There is no tool for **Mark works**. Only you can say a ticket works, from the UI. See [Outside agents](./outside-agents.md) for connecting other tools over MCP.
