# How it works

![Problems are found in your threads, fixes are proposed and tested, and the ones that pass are applied.](images/learning-loop.svg)

## The stages

| Stage | When it runs with scheduling on | What it does |
| --- | --- | --- |
| Miner (Find problems) | Every 15 minutes, plus a daily catch-up at 01:00 | A search agent reads recent threads and records failures worth learning from. |
| Problem ranker | 02:00 | Orders problems by how often and how recently they happen, plus your focus. |
| Scout | 02:15 | Looks for relevant research (DAIR, then arXiv) and proposes fixes from it. |
| Inventor | 02:15 | Proposes fixes from the problem alone. |
| Solution ranker | 03:00 | Orders candidate fixes by expected benefit, effort and risk. |
| Builder | 03:15 | Tests the top candidate on your development cases and applies it if it passes. |

Times use the BB server's local timezone. Each stage can also be run by hand with `bb self-improve run --stage <stage>`. Self improve's own threads are never treated as problems.

## Finding problems

The search agent gets each recent conversation as an index of its events (your messages, assistant replies, tool calls and their status, errors) and reads whatever it needs with a read-only tool: full text, surrounding turns, earlier history, or other threads the conversation refers to. It records a failure only when it can point to a specific event, such as a correction you made, a tool error or a retry. Long conversations are analysed in parts across searches, so nothing is skipped.

Each problem keeps its symptoms, likely cause, where that cause seems to be, and the events it came from.

## Testing fixes

A fix is a short instruction for your agents. The builder runs each of your development test cases twice in fresh BB threads, once without the fix and once with it, and compares the answers with the expected ones. A fix passes when it gets more cases right and none wrong that were right without it.

Test threads run with your normal BB setup, so they can see ordinary BB and workspace context. Treat results as good evidence, not isolated proof.

## Applying improvements

A fix that passes is applied, unless you turned off **Apply tested improvements automatically**; then it waits under Improvements with an **Apply** button.

Applied fixes reach agents through BB's plugin hook: when a turn starts, BB asks Self improve for anything to add, and Self improve returns the text of its enabled improvements. Nothing is written to disk and no skill or plugin is installed. Turns in every project except the worker project receive them, or only the projects listed in `scopeProjectIds`. At most 10 improvements and about 2,000 characters are added per turn; any beyond that show as waiting.

The **Improvements** panel lists each applied fix, how many turns received it and what it adds, with **Disable** and **Enable**. A change takes effect from the next turn.

## Problems outside the agent

When a problem's cause seems to be in a plugin, a skill, BB itself or a setting, Self improve can work around it with an instruction but can't change that code. The problem view offers **Draft a report to send**: what happens, where, the likely cause, the evidence, any workaround in use and suggested fixes, ready to copy. For a plugin installed from GitHub it also links **Open an issue** in that plugin's repository. `bb self-improve problems --report <id>` prints the same report.

## Fork and fix a built-in plugin

Many plugins that ship with BB are forkable: a copy of the plugin's folder installs, typechecks, tests and builds outside BB's repository (see BB's [forkable plugins](https://github.com/get-bb/bb/blob/main/docs/forkable-plugins.md)). When the cause is one of these, the problem view also offers **Fork and fix**:

1. **Fork locally.** A coding thread in the worker environment fetches the plugin's source at your BB version and checks that it is forkable. If it isn't, the thread stops and says why. Otherwise it copies the plugin to `forks/<plugin>/` as its own git repository and confirms the untouched copy passes its checks.
2. **Test and iterate.** It makes the fix, adds a test that fails without it, and runs the fork's install, typecheck, tests and plugin build. It reports each round to Self improve. You can open the thread and work with it until the checks pass.
3. **Choose.** Once the checks pass, pick **Prepare a pull request upstream**: the thread puts the same change on a branch of BB's repository and writes the pull request text, and you push it. Or pick **Keep the fork**: the problem view and Improvements show the commands to use it in place of the built-in, and to switch back.

Self improve never pushes, installs, removes or enables a plugin itself. A kept fork shows a note when BB has updated since it was taken, so you can check whether the built-in still needs the fix.

## Where things are stored

Everything lives in the plugin's own database, with an audit history of every change. Reports in the plugin's data directory are read-only exports. Make changes through the dashboard, the editing chat or the CLI (`bb self-improve improvements --disable <id>` turns one off).
