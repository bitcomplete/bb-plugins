# What it uses

Self improve records every agent session it starts: which stage started it (finding problems, research, proposing fixes, ranking, testing a fix), which run and solution it belongs to, and the tokens and cost BB reports for it. Editing chats are recorded too. Nothing is stopped to save money; the point is that you can always see what each action used.

## Where to look

- **Tokens used** at the top of the dashboard totals all agent work and chats.
- **Recent agent work** lists each run, newest first, with its sessions, tokens and any reported cost.
- **What it used** on a solution totals the work done for it, including work recorded under IDs it was merged from.
- `bb self-improve costs` prints the totals and every run; `usage.json` in the plugin's data folder has the same totals.

BB reports usage per session after the work, usually within a minute or two. A session with no report yet is counted as not reported, never as zero.

## How the numbers are counted

Each provider session is counted once, with its latest report, even when several tasks shared it. Tokens are what BB reported. A cost appears only when the provider reports one; on a subscription it usually doesn't, and Self improve doesn't invent a price. Different currencies are never added together.

## The one limit

`concurrency` (default 3) caps how many agent sessions run at once. Work waiting for a slot starts when one frees up. There are no spending limits.

## Research requests

arXiv and DAIR requests are recorded separately in `access-costs.jsonl`, with no price attached.
