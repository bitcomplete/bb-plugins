# Troubleshooting

Start with `bb self-improve doctor` and `bb self-improve status`. A failed or waiting run lists what to check next to its codes. An empty dashboard can mean nothing worth recording was found, a step that is waiting on another, or a failed run.

| What you see | What to do |
| --- | --- |
| **Scheduled runs off** | Nothing runs in the background. Turn on **Run scheduled improvements** under **Settings → Schedule**, or press **Find problems now**. |
| **Invalid configuration at …** | The saved `config` has a bad value at that field. Fix it under **Settings → Advanced → Edit as JSON**, or with `bb self-improve config --set field=value`. |
| **Set up the agent configuration first** | Pick a project, environment, provider and model under **Agent configuration**. |
| **The agent configuration changed somewhere else** or **Settings changed somewhere else** | The settings changed since you opened them. Reload and save again. |
| **Self improve couldn't check on its agent sessions** | BB didn't answer when Self improve checked its sessions. It retries every minute; if it stays, check that BB is running normally. |
| **Couldn't write the report files in the plugin's data folder** | The files in the data folder are copies; the dashboard is unaffected. Check the folder's disk space and permissions. |
| **This Self improve chat has ended** | The agent configuration or privacy settings changed. Open a new chat from the problem or solution; the old one's history is kept. |
| **Last search … found nothing new** | The search ran and found no failures worth recording. That can be the right answer. |
| **N long threads were only partly read** | The search reached its limit for those threads; the rest is read on the next search. |
| **No task-outcome source is connected** | Problems come from thread activity only. To include task history, connect a [task-outcome source](task-outcomes.md). |
| **This solution has no passing test result to apply** | The fix hasn't passed a test yet. Add development test cases (see [setup](setup.md#test-cases)) and let the builder run. |
| A fix passed but isn't applied | **Apply tested improvements automatically** is off (apply it under Improvements), you disabled it, or the per-turn limit is full (it shows as waiting). |
| **Only a built-in BB plugin can be forked** | The plugin was installed from Git or npm. Use the report and issue link instead. |
| A fork says **This plugin can't be forked** | It isn't on BB's forkable list or doesn't meet the criteria; the fork's thread says why. Use the report instead. |
| Solution marked **From an earlier version · not applied** | Its record comes from an earlier version of Self improve. It's kept for history and is not added to turns. |

## Retries

BB handles provider retries and account failover. If BB doesn't confirm that an agent session started, Self improve checks again before starting another, so the same work isn't run twice.

If the optional Laya detector fails, the 15-minute search still runs.

## Share a useful report

Include the revision, BB version, stage/job or solution ID, redacted diagnostic code, expected behavior and whether it reproduces. Keep credentials, private transcripts and sealed evaluation cases out. Generalized descriptions and evidence pointers are usually enough to start.
