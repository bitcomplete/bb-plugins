# Stewards

Give a Linear ticket or a GitHub pull request **a long-lived thread that
manages it until it is done**, and production a thread that watches it and
files what goes wrong. The thread, a **steward**, acts on the entity
as you, by a playbook the project keeps in `.bb`, and you steer it only from
bb. [DESIGN.md](DESIGN.md) is the design; this is how it is built and run.
[GETTING-STARTED.md](GETTING-STARTED.md) is the shortest route to a working
install on a stock bb: one repository, no Linear, no hooks service.

## What it does

- **Adoption.** A Linear issue in a listed team carrying the project's label
  (`bb-managed` by default) gets a `ticket` steward when this server's Linear
  login is an assignee. A labelled pull request in one of the project's repos
  gets a `pr` steward when this server's GitHub login is its author. A
  non-draft pull request a teammate opens gets a `review` steward only where
  this server's GitHub login is a requested reviewer, checked once at
  adoption; the binding lasts until the pull request is merged or closed. An
  unassigned labelled ticket is adopted nowhere, and the project steward's
  digest lists it read-only as "labelled, no assignee". Reassigning or
  unassigning an adopted ticket releases the old server with one stop turn and
  stops its workers; the new assignee's server adopts it on the doorbell or the
  next sweep. The rule is the same with or without a `roles.json` project
  steward, and a login that cannot be read adopts nothing and shows one problem
  line. Each
  steward reports to its nearest managed ancestor's steward, or to the
  project's **project steward**, through its binding, and is spawned as a
  child of the project steward with parent notifications off: the sidebar
  nests it under the project steward, and bb does not wake the parent on every
  child turn. (Before bb 0.47.0 parenting meant the project steward woke on 88
  of its first 96 turns on bithub, so stewards were top-level.) Grouping in
  the sidebar is bb's own: its project organization, or the stewards thread
  list; the plugin makes no sidebar sections (DESIGN.md §15).
- **Local tickets.** A third source, `local`, keeps a ticket in the stewards
  store rather than Linear or GitHub. `ticket_file { unit: "local" }` files
  one under the project's prefix (`LOCAL` by default, `localPrefix` to
  override); it is adopted by state, not by label: Backlog is parked, Ready or
  later non-terminal is adopted, and `bb stewards detach <key>` sets it back to
  Backlog. It has no labels or priority, its children are local tickets, and a
  pull request's body cites its key so the merge gate resolves the local spec's
  approval. The owner's page comments and description edits form the spec; the
  `bb stewards tickets list|show|file|comment|update|close|export` commands are
  the by-hand surface.
- **Ops stewards.** Each namespace and Sentry project in a login's
  `roles.json` `ops` entry gets an `ops` steward, reporting to the project
  steward, for as long as it is listed. The plugin looks at the target with
  `kubectl` on the project's machine, the developer's own, as them (through
  its host entry, [host.ts](host.ts), and [kubectl.ts](kubectl.ts)): pods,
  Warning events, Deployments, and a failing container's last log lines.
  It names each
  problem by a fingerprint (workload, container, error signature;
  [ops.ts](ops.ts)) and keeps a fingerprint → Linear ticket map. A new
  problem, or one back after its ticket was resolved, wakes the steward at
  once. Every requeue (`requeue-default`, 1h in the template) is a turn
  whatever the look found: a problem still failing under its open ticket is
  a comment there and nothing new filed, and a healthy look is a short
  "all healthy" report. The steward
  files one ticket per problem — assigned to this server's owner, never to
  anyone else — and escalates a `decision` to the project
  steward ("Filed BB-N (high), recommend adopting"); the project steward
  adopts with the label and Todo, the ordinary path. Every kubectl call the
  plugin makes passes one gate that allows only `get`, `describe`, `logs`
  and `auth can-i`, and the playbook's `may` list holds the steward to the
  same; the developer's own rights are broad, so that is a convention, not a
  wall. Until kubectl can read a target, its binding waits and `bb stewards
  check` says "cannot read the target". DESIGN.md §18.
- **Dependency stewards.** GitHub scans; the stewards turn Dependabot alerts
  into tickets, each assigned to this server's owner and no one else. A login
  whose role lists `dependabot` (or `dependabot: "all"`)
  gets an `ops` binding for each named repo, or every repo in `repos.json` not
  in `github.exclude` for `"all"`; each runs `deps-alerts` and is woken by the
  `dependabot_alert` doorbell; the github plugin reads the alerts with the
  developer's token and leases each repo as a `dependabot_repo` (a `repo`
  lease does not receive alert doorbells). Severity sets the Linear priority
  and a due date from `deps.sla`, clocked from the alert's own `created_at`.
  critical and high get their own ticket,
  medium and low coalesce into one open ticket per repo per ecosystem, and a
  new alert joins or tightens it. A ticket for a severity `deps.autoAdopt`
  does not name gets an adoption decision the plugin keeps by ticket (Adopt,
  Keep tracking, and — when the playbook's `may` allows `dismiss-alert` —
  Dismiss as not used) in `bb stewards needs` and the digest until the owner
  answers; Keep tracking snoozes it and the plugin re-files it on that date,
  and a missed deadline gets one overdue reminder. `bb stewards show` prints
  the filing thread per fingerprint and each decision. A fixed or dismissed
  alert trims or closes
  its ticket, and the nightly pass re-lists open alerts as the backstop. A
  `dependabot[bot]` version-update pull request is adopted under `deps-prs`,
  gets the reviewer round, and once its marker is approved on green checks
  the plugin files a Merge item for a person to press; the steward never
  merges. A bump redone as a replacement pull request is reported with
  `steward_report { replacedBy }`, which moves the binding, its gate and its
  Merge item to the replacement instead of ending it with the bot's. Reading
  alerts needs the token's alert access; a server whose login cannot read
  them skips the targets, and `bb stewards check` says which. DESIGN.md §19.
- **Backlog stewards.** A `backlog` role watches one Linear team's or one
  GitHub repository's whole open backlog (unlabelled and unassigned included)
  through the `sourceBacklog` read — served by both the linear and the github
  source — and contributes a **Backlog** section to the morning digest: size,
  age distribution, inflow and outflow, likely duplicates, stale tickets and
  the proposed next three. It is read-only until the project sets
  `backlog.triage: true`; then the steward is offered one gated tool,
  `backlog_triage { key, addLabels?, relations?, priority?, comment?,
  proposeCancel? }`, and nothing else. The plugin, not the playbook, enforces
  the hard limits: the fields are allowlisted (no description, state,
  assignee, cancel or close); only un-adopted tickets are touched (nothing
  bound, nothing in a started/completed/canceled state, and no `bb-managed`
  ticket with an assignee); labels come from the fixed vocabulary (kind
  `bug`/`feature`/`chore`, `repo:<name>` from `repos.json`, and
  `size:S|M|L`) and never an adoption label; relations are only `duplicate`,
  `blockedBy` and `related`, both ends in the team, add-only, and are refused
  on a GitHub backlog (GitHub issues have none); a priority is
  set only when it is unset or was last set by the steward, never a hand-set
  one, and is likewise refused on a GitHub backlog; and a comment is signed,
  within `backlog.commentsPerWeek` per ticket
  over a rolling seven days, with one open question per ticket and the
  stale-cancel proposal only after `backlog.staleDays`. Every accepted write
  and every refusal is appended to a stored ledger ([backlog-triage.ts](backlog-triage.ts),
  [store.ts](store.ts)); the digest lists each write and counts the refusals.
  The flag is re-read on every call, so turning it off refuses at once, and
  a ticket, ledger or configuration that cannot be read refuses and writes
  nothing. Stage 3 adds a second opt-in, `backlog.promote: true`, and with it
  the gated `backlog_promote { key }` tool ([backlog-promote.ts](backlog-promote.ts)):
  it moves one ticket to Todo (`status:todo` on GitHub), adds the adoption
  label and assigns it to this
  server, then the ordinary ticket steward adopts it. The plugin, not the
  model, picks the ticket — the top-ordered ready-looking un-adopted ticket,
  by the owner's priority and then oldest `createdAt` first, with the
  key as a final tiebreak (Linear returns newest first, so the tiebreak is
  explicit; GitHub has no priority, so a GitHub backlog is oldest first) — and
  ignores a `key` that is not that ticket. It refuses when the target's WIP is at
  or over `backlog.wipLimit` (Todo plus In Progress on Linear, `status:todo`
  plus `status:in-progress`, and any open issue already adopted, on GitHub),
  never edits a description, cancels, closes or
  changes a priority, and never promotes an adopted ticket, one in a
  non-Backlog state (on GitHub, one that is not an open issue with no status
  label), or one with an open `blockedBy` (the snapshot
  carries the open blocker keys). Each promotion is its own digest line; a
  WIP-full or no-candidate refusal repeated for an unchanged reason collapses
  to one. The `.bb` keys land in a later, owner-reviewed pull request.
- **The reconcile loop.** linear and github-watcher hold leases on the hooks
  service for the project's teams and repos and for every bound entity, and ring this plugin
  on a doorbell. A ring is debounced, the entity is snapshotted, compared with
  the last observation, and the steward is woken only for an actionable
  change: a phase change, a human comment, a review, checks finishing,
  someone else's push, a worker finishing, guidance, an approval, a spec
  change, or its requeue time. While any worker of the binding is in flight
  — from its spawn until it is stopped, failed or archived, across the idle
  between its turns — the worker's own work on a pull request (checks
  finishing, description edits, pushes and comments from your account, which
  every thread posts as, and the reviewer's `bb-review` markers) is not a
  reason to wake; a reviewer round that changes the lane is. BB-52 scopes
  that to the worker's own pull request — its head branch is one of the
  binding's worker threads' branches, or a worker named its URL — and quiets
  three more causes: a state move between the build and review stages, a
  worker turn ending parked with `worker_park` (only a question or a gone
  thread wakes; a parked finish is a quiet note even when the steward's own
  `waitingOn` named the worker, BB-389), and a terminal state the steward's
  own last report already named (the binding ends from the mechanical tier).
  A foreign pull request wakes on its link and keeps its activity actionable. Everything not
  actionable is kept as a quiet note and shown in "What changed" at the next
  turn something else makes due, and `bb stewards show` lists it as a pending
  note.
- **Doorbells and polling.** The mode is chosen from `BB_HOOKS_URL`, with
  `BB_HOOKS_TOKEN` beside it when the service is configured with a
  subscriber bearer token (every subscriber request then carries
  `Authorization: Bearer <token>`; unset sends none). The wire contract is
  [hooks-service/docs/hooks.md](https://github.com/bitcomplete/bb-plugins/blob/main/hooks-service/docs/hooks.md).
  Set, it is doorbells: linear and github-watcher hold leases on the hooks service
  and ring this plugin, and `bb stewards check` prints "doorbells: from the
  hooks service". Unset, it is polling: github-watcher re-checks every open
  watch and polls the stewarded repositories on its own timer (five minutes
  by default), the sweep interval defaults to five minutes instead of
  thirty, and `bb stewards check` prints "doorbells: polling every N minutes
  (no hooks service configured)" as information, not a problem. A starved
  (rate-limited) poller is reported there too. The sweep interval is
  **Sweep every N minutes** on Settings → Plugins → Stewards, and in `bb
  plugin config`. Three things stay hooks-only, because there is no polling
  fallback for them: Linear `@bb` sessions, Slack, and `workflow_run`
  failure doorbells. The `image-tag` strategy is unaffected: it reads a run
  through `sourceWorkflowRun` whether or not a doorbell fired.
- **Wakes are self-contained**: playbook instructions for the phase, the
  ready gate, guidance and holds, the snapshot, and what changed. Each
  woken turn ends with `steward_report`, the status record. A wake past
  30,000 characters gives up its snapshot first and then the head's playbook
  text, never its newest guidance, the deployment lines or what changed:
  older guidance is named by count with a `bb stewards show <key>` pointer.
  Because
  a wake carries what the steward needs, its transcript can go: after a
  steward's or the project steward's turn, the plugin compacts its context
  once it holds more than **Compact a steward above this many context
  tokens** (120,000 by default; 0 leaves it to the provider), and before a
  wake that would push it over.
- **The invariants reach turns that are not wakes too.** A plain message, a
  `bb thread tell`, a child notice and the first turn after compaction are
  not wakes the plugin composed. On every turn the SDK resolves a
  per-thread system context, and the plugin injects the brief there: thread
  id, the playbook's allowed actions, the ready gate, the exact worker
  spawn command, the standing rules and "end with `steward_report`". It is
  system context, not transcript, so compaction cannot lose it. Every wake
  also names the durable commands: `bb stewards brief [<binding>]` prints
  the whole brief, and `bb stewards spawn-flags [--role worker|reviewer]
  [<binding>]` prints the runnable `bb thread spawn …` command from the
  role's model and the project environment (`--role reviewer` is run from the
  worker thread that owns the pull request). A worker whose provider, model, reasoning level or
  environment provider differs from the playbook's is stopped in the
  `thread.created` handler, and the steward's next wake says why and gives
  the right command. DESIGN.md §6.
- **Two tools.** `steward_report` ends a turn with the status record and,
  when needed, an escalation; `steward_update` steers a binding (guidance,
  deciding or forwarding escalations, priority, holds, models, approving a
  spec). The report's `actor` names who acts next: `user` (the server's
  owner has to act), `steward` (the steward itself, including its own next
  step such as re-checking on the next deployment wake) or `other`
  (someone else).
- **Scheduling.** Two tickets changing the same files at once end in a
  rebase for whichever merges second, so the project steward sequences
  them. Each steward reports the repo-relative paths its work changes
  (`steward_report { touches }`); two bindings overlap when a touch of one
  is, or is inside, a touch of the other. When a ticket's ready gate passes
  while another binding is building or reviewing on the same paths, the
  plugin files a `schedule` escalation with the project steward, like the
  approval request, and the ticket steward is told to start no workers
  until it is decided. The project steward holds the ticket behind that
  work (`steward_update { hold, behind: [keys] }`, which closes the request)
  or lets it start (guidance + resolve, not asked again until a new overlap
  appears). A hold placed `behind` lifts itself once every binding named
  has merged its pull requests or ended: the held steward is woken with a
  note to rebase. The project steward is told only when the work waited on
  is not finished — its ticket not terminal and its steward not reporting
  `steward_report { noMorePulls: true }` after every linked pull request
  merged; a finished-work lift is a note on the held binding and the
  project steward's next digest, and starts no turn. When one lift frees
  two waiters that overlap each other, the first by priority then age is
  released and the rest are held behind it. A binding reaching a terminal
  state, or detached, releases what waits behind it as its ending begins,
  so a steward that follows through for hours holds nobody up. A hold that
  would form a cycle is refused. Work whose pull requests have all merged
  and whose steward reported no more are coming no longer counts as in
  flight; merged with no such report is still at work, because the next
  pull request would conflict. Before filing a request the plugin re-reads
  the conflicting bindings' pull requests from GitHub, and a ticket past
  its ready gate that links a new pull request re-runs the check. A ticket
  whose gate has passed with nothing holding or scheduling it counts as in
  flight already, so two tickets going ready in the same minute schedule
  against each other rather than racing to In Progress. `bb stewards show` prints
  what a binding touches and overlaps; the project steward's wake lists
  both for every binding. Everything else is the tools every thread has: the
  source-neutral `ticket_*` tools, `linear_*` for Linear-specific features,
  `gh` for pull requests, and `bb thread spawn` / `tell` for workers, which
  stewards recognizes as workers by their lifecycle owner.
- **Lifecycle.** A terminal state gets a wrap-up turn with its workers
  still running. The steward either ends the binding there, or keeps it open
  to follow through (`steward_report { followThrough }`) on what the state
  does not cover, such as a deploy to watch or production to verify. It is
  then woken as usual until it reports without `followThrough`, or until the
  playbook's `follow-through` cap (6h by default) runs out and the project
  steward is told. Removing the label stops the workers at once and gets one
  stop turn. When the binding ends, its workers are stopped, the steward's
  thread is archived, and the workers go with their lifecycle owner.
  Reopening, or re-adding the label, wakes the same thread, bringing it back
  from the archive; an entity that leaves its terminal state before the
  binding has ended takes the ending back. A steward whose wake turn reports
  `actor: other` (waiting on a reviewer or the author) stays in the sidebar
  rather than being hidden or archived: it stays addressable, so a later wake
  reaches it, and its finished workers and their reviewers stay visible with
  it. Binding end still archives.
- **A steward whose environment is gone.** If a wake cannot be delivered —
  the thread's environment is `destroyed` at wake time, or bb refuses the
  send with `thread_environment_unavailable` — the plugin spawns a fresh
  steward on the project steward's environment, re-points the binding,
  archives the old thread (never deletes, so the binding is not marked
  manually detached), and delivers the wake as the new thread's first
  prompt. The respawn is logged and noted on the binding. An operator can
  re-point a binding by hand with `bb stewards rebind <key> <thread>
  [--project <id>]`, for example at a fork of the dead thread kept with
  `bb thread fork <old> --environment <env>`: it refuses a thread in
  another project, a deleted thread, a live binding's steward or a worker,
  sends the wake at once, and archives the previous thread.
- **Finished workers and reviewers.** A worker whose turn ends is marked
  `finished`; once the reconcile that consumed its report has woken the
  steward, its thread is archived, so the sidebar keeps only work in flight.
  A worker that ended with a question for the steward stays visible until it
  is answered. A reviewer is archived once its round is consumed — the
  worker's next turn ends, or a newer round reviewer is spawned for the same
  worker — and the newest reviewer for a worker is never archived while that
  worker is in flight. A later message to an archived worker unarchives it,
  and it shows under its effort again; the steward's own `bb thread tell`
  refuses an archived thread, so it runs `bb thread unarchive <id>` first, or
  starts a fresh worker.
- **thread-briefs.** Every steward, the project steward included, is
  spawned with `threadBriefs: false` in this plugin's metadata namespace (see
  thread-briefs' "Threads a plugin runs"). That turns thread-briefs off for
  the thread entirely: no summary, no stored brief, no rename, no status
  section, no ring and no auto-archive. A steward's title carries its entity
  key, and between wakes it reads done while its entity is still open, so a
  brief would be wrong on every count — and one is a model call per idle.
  Workers and reviewers a steward spawns are tagged the same way, so
  thread-briefs leaves them alone too. The project steward
  is titled "<project name> project steward". The sweep tags threads spawned
  before this, sets parent notifications off on a steward an earlier version
  parented to the project steward (keeping the parent), and renames an older
  project steward once. After that, a project steward renamed by hand keeps
  its name.
- **The sidebar and the unread dot.** The plugin makes no sidebar sections
  and never moves a thread; stewards nest under the project steward and
  workers under their steward by parent. A finished worker
  leaves the sidebar once its report is consumed, and a consumed reviewer
  once its round is. The unread dot
  means "needs you": a report that waits on someone else, with no
  escalation, question or needs item, is marked read. A report that needs
  you is left unread.
- **Workers** are children of their steward with their own checkout, one per
  bounded task, spawned with `--parent-self --parent-notifications off
  --lifecycle-owner-thread`. A reviewer is started from the worker that
  started it with that worker as its lifecycle owner and no parent (BB-323),
  one per review round. A worker nests under its steward's row and a reviewer
  under its worker's, because the sidebar trees a thread under its parent, or
  under its lifecycle owner when it has none; the parent is not woken on a
  child's turn. The plugin only ever archives a
  steward, worker or reviewer, never deletes one: deleting a parent thread
  deletes every descendant, archived ones included (get-bb/bb#6129), so
  deleting the project steward row by hand takes every steward, worker and
  reviewer under it. A runaway guard stops a steward's workers past a per-hour
  limit.
- **Deleting a project** (`bb project delete`) deletes its threads, which
  ends every binding that had a steward. The next sweep ends the rest,
  purges the project's bindings and records from the store, forgets its
  configuration so its Linear, GitHub and Sentry leases lapse, and the
  project is gone from the Stewards page. Binding lookup is global, one
  steward per entity on a server, so the purge is what lets a new project
  watching the same teams and repos adopt those tickets and pull requests
  again.
- **Decisions stay with the agents.** Escalations are conditions on the
  status record, routed to the parent steward, then the project steward,
  which decides from the project's guidance (AGENTS.md, design docs). Only
  what the project file lists under `bigDecisions` is forwarded to you, by
  the project steward asking in its own thread, where thread-briefs shows it
  as waiting on you. Substantial specs are approved by the project steward
  unless a playbook says `approval: user`. The plugin asks for that approval
  itself: whenever a ready gate's checklist is met, the ticket is
  substantial and the current spec has no approval, it files an `approval`
  escalation with the project steward, or an `approve-spec` item on the
  Stewards page when the approver is the user (`approval: user`), whatever
  the steward's report says, and closes it once approved or no longer
  needed. When the project steward forwards an `approval` escalation to
  you, the plugin files the same `approve-spec` item and keeps the
  escalation open, linked to it, so a forwarded approval is answered with
  Approve/Decline exactly as `approval: user` is; a forwarded `decision`
  stays a question. An approval is recorded from the approver's
  words wherever they are: the project steward's guidance that resolves the
  request, the user's answer on the Stewards page, their message in the
  steward's thread, or their unsigned approving comment on the entity. A
  page answer that is neither an approval nor a clear refusal goes back to
  the project steward to interpret, rather than being remembered as a
  decline. A spec comment the user writes from their own thread counts
  toward the spec and, with `approval: user`, is its own approval. A request
  the approver declines is not made again until the spec changes, and while
  one is open the steward is told not to ask the user again: the request is
  on the Stewards page, and a report that asks anyway shows as a playbook
  violation in `bb stewards show`. The project file's optional
  `standingRules` list is shown in the approval wake, so the project
  steward adds only the limits a change needs, in at most three points,
  instead of restating rules that already bind every pull request. A
  decline's objections are carried to the ticket steward as a checklist;
  the same objection declined twice is forwarded to the user rather than a
  third round. When the entity changes while one of its
  escalations is with you, the project steward is woken with the change too,
  since you may have answered on the ticket rather than in its thread. A
  status waiting on the project steward or the user with no open
  escalation or needs item is flagged in `bb stewards list` and the digest.
- **"Needs you" items** are the structured things only the user can do. The
  plugin files the gate items (`approve-spec`, `approve-pr`, `merge`) from
  the snapshot; a steward's `decide`, `configure` and `provide-secret` asks
  are the one `escalations` record with `route: user` and a `resolution`
  (`choice`, `text`, `approve-decline`, `secret`, `done`), forwarded by the
  project steward (BB-30). Both appear on the Stewards page under **Blocked**,
  attached to their binding's card, with a link and a button each, in the
  digest, and by `bb stewards needs`. The buttons run on the server as the
  connected user,
  unsigned: Approve posts the "Approved <sha> from the Stewards page"
  comment, Merge re-checks the lane gate and squash-merges through the
  server's `gh` login, and every action wakes the binding's steward with the
  closure under "What changed". A button is shown only while the server can
  verify its preconditions; otherwise the item says why not. `bb stewards
  done <id>` closes one from a thread. A `choice` resolution carries fixed
  labels (two to six): the page shows one button per choice, a note field
  and **Other…** instead of a free-text **Answer**, and a choice is saved as
  guidance. `bb stewards done <id> --choice <label>` records the same from a
  thread. A `waitingOn` naming the user, the owner or a human is refused
  unless an open item says so; it never marks the effort blocked (BB-109). The sidebar's **Needs you** block and count
  badge show the same items, so a question reaches you where you already look
  (BB-46).
- **The reviewer role, and the worker's gate and merge commands (BB-133).**
  A playbook may name `models.reviewer` beside `models.steward` and
  `models.worker` (the same `provider/model/level` syntax), and a binding may
  override it with `steward_update { reviewerModel }`; the binding's override
  wins, then the playbook, then nothing. `bb stewards spawn-flags --role
  reviewer [<binding>]` prints the full `bb thread spawn` command for a
  reviewer — hidden, full permissions, the reviewer model, started from the
  worker thread that owns the pull request with that worker as its lifecycle
  owner and no parent (BB-323) — and fails clearly when no reviewer model is
  configured.
  The default role is `worker`, whose output is unchanged. `bb stewards gate
  <owner/repo#N> [--json]` reads the pull request fresh and prints the same
  verdict the page and the wake use (`prGate`): the lane, the latest
  `bb-review` marker and its sha, the matched decide-list entry and who
  decides, the escalation the reviewer's marker carries (BB-192), the
  approval found (owner comment, owner review or `bb-approval` marker) and
  its sha, the checks, the binding's open items, and `gate met: yes|no`,
  exiting 0 when met and 1 when not. `bb stewards merge <owner/repo#N>` runs
  the page's Merge action through one shared function: it re-reads the pull
  request, re-checks the gate, refuses with the gate's reason when it is
  unmet or another worker is mid-turn, and otherwise squash-merges, posts
  the "Merged:" comment (lane, approved sha, a "since then" line when the
  head moved past it, an escalation line when the reviewer escalated it to
  the owner, the merge commit, and a restart note when the project's
  guidance says a merge there restarts servers), and closes the Merge item.
- **The worker and reviewer skills (BB-134).** The plugin ships `build-tickets`
  (the worker's end-to-end loop: build, test, open the PR, spawn one reviewer,
  address its findings, merge by the lane gate, end at merge) and `pr-reviewer`
  (the reviewer's one-comment-per-round protocol, the `bb-review` marker and
  the lane classification) as plugin skills under `skills/`, so a worker or
  reviewer is spawned with just the skill name. The project-specific parts —
  its repos and their test commands, the restart note, the decide list
  (`bigDecisions`) and the standing rules — are read from the project's `.bb`
  (`AGENTS.md`, `stewards/project.json`, `bb stewards brief`) rather than
  written into the skills. A `.bb/skills/build-tickets` or
  `.bb/skills/pr-reviewer` copy with the same name overrides the plugin's, so
  a project can still pin its own: bb resolves project skills over plugin
  skills. `bb.agents.configure` gives every thread it sees every skill the
  plugin ships (`STEWARDS_SKILLS`: `stewards`, `build-tickets`, `pr-reviewer`,
  `onboarding`): a steward, the project steward, a worker, the onboarding
  thread, and any other thread on the server. That last part is deliberate:
  since BB-323 a worker's reviewer is spawned with no parent and the worker
  as its lifecycle owner, which the configure context does not carry, so the
  fallback is the only way it gets `pr-reviewer`. Only the tools differ by
  role.
- **One escalation chain (BB-30).** Every hop is one `escalations` row: a
  worker's `bb stewards escalate` goes to its steward, a steward's
  `steward_report { escalate }` to the project steward, and only the
  project steward reaches the user. Each layer decides from the guidance
  when it can and forwards only what it does not settle. Whoever decides
  answers the originating thread directly: the answer is recorded verbatim
  as guidance on the originating binding with who decided, the bindings in
  between get a quiet note and no turn, and the originating thread is told
  (a `bb thread tell` for a worker, a wake for a steward). The
  owner-reviewed lane is the project file's decide list (`bigDecisions`,
  each entry `decide: project | user`): the project steward approves a
  `project` entry (recorded in the store, bound to the pull request's head
  sha, never a GitHub comment or review) and forwards a `user` one to you.
  The reviewer's marker carries an optional `approver=owner|project`
  attribute on the owner-reviewed lane (BB-192). `approver=owner` — or a
  missing or unknown approver, fail closed — binds the gate to your
  unsigned approval: a project-steward `bb-approval` does not meet it
  whatever decide-list entry matched, and the project steward's `approve`
  RPC and approval wake refuse it and forward it to you. `approver=project`
  leaves the decide list in charge. The attribute is ignored on a
  `no-review` marker, and escalation only goes up.
  An unsigned comment or review whose first line carries a `bb-review` or
  `bb-approval` marker is a thread's, never the owner's approval, whether or
  not it is signed (BB-110).
  A missing or unknown mark, a change to the list, `bigDecisions`, `prGate`
  or the approval code is always yours.
- **Lessons** are a project steward's general judgements, made permanent in
  `.bb` instead of being lost with the ticket that raised them. It records
  one with `steward_update { lesson: { text, file, scope } }`. A lesson
  moves through tiers: `candidate` → `trial` → `promoted` → `retired`. A
  recorded lesson starts `trial`; the nightly pass promotes it when it is
  cited on 3 distinct bindings with no corrections and has been in trial 14
  days, and retires it at 30 days uncited or on any correction (a promoted
  one at 90 days uncited or 2 corrections). The thresholds, caps and decay
  half-life are under `lessons` in `stewards/project.json`; the design's
  defaults apply when the key is absent. Only a `procedure` lesson is promoted
  mechanically; a `boundary` one stays `trial` until its pull request merges,
  and two rare validation escalations are capped at
  `lessons.validations.perWeek` (default 1) per week, ordered by score: the
  boundary Review PR/Drop, and one Keep/Retire question when a promoted lesson
  has citations and a correction short of the retire count. Silence leaves a
  boundary lesson in trial and retires a mixed-evidence one on the next nightly
  pass; a Keep is remembered.
  Trial lessons are injected into
  wakes under `## Lessons (trial)`; only promoted ones reach the primary
  repo, with a `<!-- lesson:<id> -->` anchor, and only that lesson's own file.
  Because `.bb` is a directory on the primary repo's default branch (BB-106),
  a lesson lands as a pull request, never a fast-forward: the plugin opens one
  PR per lesson (or per publish when several touch the same file). A
  `procedure` lesson's PR is merged by the project steward at once; a
  `boundary` lesson — credentials and reach, who may direct a server,
  irreversible production steps — is filed on the Stewards page with
  **Review PR** and **Drop**, and only you merge the PR (a project-steward
  approval never counts). A lesson can never target `stewards/project.json` or
  `stewards/roles.json`, so it cannot move a big decision to the project,
  loosen the pull-request gate, relax an approval or change who is a steward.
  A user's answer to a forwarded escalation on the Stewards page (or from a
  thread) wakes the project steward with that answer as a lesson candidate: if
  it is a general judgement the playbook should carry, the project steward
  records it as a lesson. A resolve carries `cites: [ids]` — the lessons (and
  hand-written guidance units, below) it rested on — and the plugin counts
  `hits` (once per distinct binding), `corrections` and `lastCitedAt`. A forwarded escalation the
  guidance did not settle (one the project steward did not name with `entry`)
  asks you why on the page, and so does a repeat the nightly pass clusters
  under one playbook; the box's one-line placeholder says which. It never
  appears on a `bigDecisions` kind, a credential or a gate item, and one
  cluster is asked once. An empty box is always accepted, and only the owner's
  words — the page answer or an unsigned comment — or this project's own
  steward or worker threads teach. When your answer contradicts the
  recommendation, the project steward is woken once, in its thread, to ask why.
  `cites` may also name a hand-written guidance unit (`gu_…`, a paragraph of
  `AGENTS.md` or a playbook keyed by a hash of its own text), counted the same
  way; only an anchored `<!-- lesson:<id> -->` block is ever auto-written or
  auto-removed, and a hand-written unit is never retired. A lesson recorded
  from an after-the-fact thread follow-up settles that cluster for good, so the
  same why is never asked on the page again. `bb stewards lessons [--all]`
  lists tiers and counts with each lesson's hits, corrections and last
  citation; `bb stewards lessons --efficacy` prints the escalation-to-user
  trend and the hand-written units uncited for 90 days; `bb stewards
  drop-lesson <id>` drops one. The digest carries nothing about lessons.
  DESIGN.md §20.
- **A wait with no wake source (BB-154).** A steward's free-text `waitingOn`
  can name something the plugin never delivers, so the binding wakes only by
  requeue. On every reconcile the plugin asks whether any structured source is
  live on the binding: an open `holdBehind` or stack-wait, a merge hold, a
  deployment watch in `merged`/`deploying`, a running or parked worker
  (BB-389), an open escalation or need, or a pull-request watch. A typed
  `wait` (BB-333) may add liveness but never removes it (BB-389): a binding
  with any live source is not marked, whatever the wait says, and a wait the
  plugin cannot deliver no longer masks a source that can. With none, the
  binding is marked `noWakeSource`: its row reads `waiting, no wake source`,
  `bb stewards list`/`show` say so, and the next wake carries one paragraph
  telling the steward to name what will deliver the wait (a binding to hold
  behind, a pull request, a deployment target, a worker) or re-examine it.
  The reconcile is the column's only writer (BB-375), for every binding kind
  including ops: a `steward_report` derives the same sentence for its reply in
  the turn the wait is set, so the steward can act then, but stores nothing.
  The mark clears when a source appears or the wait is cleared.
  A typed `binding` wait is delivered on the same edges a `behind` hold
  lifts: when the waited binding merges all its pull requests or ends, the
  plugin notes the waiter, clears the stale wait so the next look cannot
  re-derive it live, and wakes it with a change line naming what happened
  (BB-410). It then behaves like `hold, behind` for waking. A typed `person`
  wait is delivered when the page item it names closes — a plain project
  question (`qst_`) or an escalation with no binding, which otherwise wakes
  only the project steward — with the same note, clear and reconcile
  (BB-411). A typed `deployment` wait is delivered when its watch settles,
  including a settlement that queued only a quiet note, and the stale wait is
  cleared (BB-411).
  Separately, the plugin counts consecutive wakes
  whose reason was `requeue` and whose report ended with the same trimmed
  `waitingOn`; at two (one plugin constant, not a `project.json` key) it
  raises one `stall` escalation to the project steward naming the binding,
  the wait, when it was first reported and the wake count. Any other wake
  reason, a changed wait or a new source resets the run, and a stall already
  open is not raised again. The nightly digest lists marked bindings and open
  stalls.
- **The nightly pass** (01:00 in the project's time zone by default, done by
  02:45) gives every open
  binding a turn, runs the live half of `bb stewards check` (teams, states,
  labels, repos, target readability and hooks leases), then wakes the project
  steward for the morning digest, which carries the check findings new or
  changed since the last pass. A mechanical sweep (every 30 minutes with a
  hooks service, every 5 without one, both settable as **Sweep every N
  minutes**) is the adoption and stuck backstop.
- **The Stewards page** (a nav panel, [app.tsx](app.tsx)) is no longer the
  list (BB-85). `board/<project>` is the project view: project name and
  project-steward link, **Waiting on you** (the needs-you items with no open
  binding — project-level questions and items whose binding ended), one line
  counting what the sidebar holds, the latest digest with its date and one
  collapsed lessons details block at the bottom (counts by tier, rows behind
  the disclosure, no buttons of its own). `board/<project>/<key>` is one
  effort's detail view, opened from its sidebar row: the same two-line effort
  row the sidebar shows — glyph, key, title / kind, phase, phrase — one size up
  with a crumb back to the project view; **Needs you** with the page's full
  controls (the free-text answer, the fixed choices, the secret form and the
  `approve-spec` note, which the sidebar does not have); **Status** (the
  summary, `Next: <nextAction> (<actor>)`, the blocked / on hold / stuck lines
  and the meta line with the stage and deployment); **Threads** (the steward,
  the workers and the pull request); and the lessons the effort wrote. An ended
  effort shows the key, title, how it ended and the archived thread; an unknown
  key says so. The page has no sidebar of its own (BB-94): it publishes the
  project and effort its path names through [board-route.ts](board-route.ts),
  and the sidebar thread list follows it, so the list is not remounted when the
  page opens.
- **Questions and asks to you** are escalations with `route: user`, kept in
  the store from the moment the project steward asks
  (`steward_update { ask }`, or forwarding an escalation) until it records
  your answer (`steward_update { resolve: "<id>", answer }`) or you close it
  on the page. A forwarded escalation and its ask close together. The
  nightly wake lists them, with the previous digest, what moved, what waits
  on you and what is stuck, all read from the store, so the digest does not
  depend on the project steward's memory.
- **Non-actions** (BB-335): every branch in `syncNeeds` and `reconcileOnce`
  that declines to act records a reason from a closed table
  ([non-actions.ts](non-actions.ts)) on its binding's `assessments` row: a
  short text and the day. The two named cases are the close of open items
  when a binding ends (`binding-ended-closed`) and the withdrawal of a
  spec-approval item the user declined (`needs-decline-closed`). The binding
  card, `bb stewards show` and the digest's **Non-actions** section render
  them. They are information only — never a need, a button, an open item or
  a Blocked/needs-you count — and they wake no one.
- **The settings page** (Settings → Plugins → Stewards, [app.tsx](app.tsx))
  shows each stewarded project's configuration, problems, project steward
  and nightly pass, runs `bb stewards check` on a button, and lists every
  open steward with its latest status record and open escalations. Each
  project's row also has the per-project switch that turns stewards on or
  off for that project on this server (BB-112); everything else is
  read-only, and steering stays with the project steward and
  `steward_update`.

- **@bb mentions.** A Linear comment that mentions `@bb` reaches this
  server through linear (`stewardsSession`, see linear's README, "@bb
  mentions"). A mention from the server's owner goes to the issue's ticket
  steward when the issue has an open binding, else to the project steward
  of the project whose file lists the issue's team; with neither, linear
  answers that stewards is not set up for that team. The wake
  ([wake.ts](wake.ts), `formatSessionWake`) carries the words, the session
  id and who asked, and the turn ends with exactly one
  `linear_session_reply`, plus a `steward_report` from a ticket steward.
  **A mention from anyone else runs no model turn at all.** bb core cannot
  withhold a turn's tools, so the words are parked under a short id
  (`r-xxxx`); the plugin answers the session itself, asking the owner to
  `confirm <id>`. Only that deterministic reply releases the one request,
  and the steward is then woken with it framed as the owner's confirmation.
  A vague "sure" releases nothing and is re-asked once. The three intents
  in BB-11 use tools stewards already have: "build this" is
  `ticket_update` (label and Todo), "halt work" is a hold plus a move
  to Backlog, and a redirect is `steward_update { guidance }`. A steward may
  put its own binding on hold for this, but only its parent or the project
  steward lifts a hold.

## The sidebar thread list and its toggle

BB-44 registers a replacement for bb's own sidebar thread list through the
exclusive `experimental_threadList` slot — one project dropdown, two-line
effort rows with the four glyphs, and the **Blocked**, **In flight**,
**Threads**, **Monitors** and **Recently ended** sections — that BB-45 makes
switchable from where you are and that, while it is on, pairs with a
rail-placement navigation provider rendering bb's own rail without its New
thread button (BB-184, BB-198).

**The row and the glyphs (BB-76).** An effort row is two lines: the glyph, the
entity key in bold and the title on line one; the kind (`ticket`, `pull
request`, `review`, `ops`), the entity's phase when it has one, and the status
phrase on line two (first match wins: `needs you`, a hold,
`stuck`, `N worker(s) running`, a lost hand-off (a parked worker is not one,
BB-389), a quiet worker finish, `waiting, no wake source`, the deployment
state, then the report's `nextAction` verbatim). A free-text `waitingOn` is a
plain line on the effort card, never a block or a phrase prefix (BB-109). A
row that needs you adds its prompt and one-click actions under line two, in
the same row. The glyph is one of four, in precedence order
`you › blocked › running › quiet`: a solid yellow dot when it waits on you, an
empty red ring when blocked, a blue ring that pulses slowly while a worker or
reviewer runs (CSS only, off under `prefers-reduced-motion`), and an empty grey
ring when quiet. One-off threads use the same four glyphs — yellow when unread,
blue animated while their agent runs, grey otherwise; an unsent draft draws a
small pencil beside the glyph and leaves its state alone (BB-195), so bb's own
glyph slot — where thread-briefs paints its stage ring — is never used. A
worker or reviewer child row under an effort, and a
one-off thread's children, share those glyphs and carry no role tag. An `ops`
binding that needs you or is blocked moves from Monitors into Blocked. A
**Recently ended** row is the same two-line effort row (BB-88): the grey quiet
ring, the kind, the entity's final phase and the end reason (`terminal`,
`deleted`, `label removed` for a removed label, `no longer listed` when the
entity is gone, `no longer configured` when the project stopped stewarding it)
in place of the status phrase, no children, and the
`ended N ago` stamp on the right. Its steward thread is usually archived, so the
title comes from the server and the row still renders when the thread is gone.

**Rows, highlighting and auto-expand (BB-85).** An effort row in Blocked, In
flight or Monitors and a Recently ended row are real links to the effort's
detail view; a worker or reviewer child row, a one-off thread and the project
steward row still open their thread. The row the board is showing is
highlighted, and a thread row is highlighted while its thread page is the
route. When navigation lands on a row inside a collapsed parent, the parent
expands so the row is revealed: the effort's row for a worker or reviewer, the
**Threads** section for a one-off thread, and **Monitors** or **Recently
ended** for their rows. An unread worker or reviewer never opens its effort
row (BB-131): workers are spawned with parent notifications off and are never
marked read, so they are almost always unread and the row would otherwise sit
open.

**The needs-you items and the picker count (BB-46, BB-85).** The project
picker popover (BB-181) shows each project's count in its row: the yellow effort rows
(the server's needs-you bindings, `needsCount`) plus the project's unread
one-off thread roots. The unread half is computed on the client from the host's
live thread view, so every project option gets it; the RPC names each project's
claimed thread ids (the project steward, each binding's steward thread, and every
worker), so a steward or worker thread in a project whose bindings the call does
not carry is not counted as a one-off root; a one-off root counts, but not its
unread children, and an unread worker or reviewer under a stewarded effort does
not count (BB-131). A needs-you effort shows the question or need's
text and its one-click actions inline under line two. The server describes each
item's `actions` once (`needActions`, `questionActions` and `withUserActions` in
`server.ts`) and both the sidebar and the page render that list, so the two
cannot drift: a fixed-choice question or a `decide` need carries one button per
choice, an `approve-spec` row **Open ticket** / **Approve** / **Decline**, an
`approve-pr` row **Open PR** / **Approve** / **Decline**, a `merge` row
**Open PR** / **Merge**, a `configure` row **Done**, a `provide-secret` row
**Provide** / **Done**, and a free-text question or need **Answer**. A link
action goes through the Open PR one-shot handoff (BB-102), which works for any
URL. There is no **Details** button: the
row itself opens the effort's detail view, where the free-text answer and the
secret form live. The actions make the same RPC calls the board does, the
server's refusal is shown in the row, and the row refetches on success. The items come from `stewardsSidebar` and each
carries the binding's entity key as `bindingKey`, so a row owns its item; a
project-level question with no binding has no row and stays on the Stewards
page. The plugin publishes `needs-you-changed { projectId }` on its realtime
channel whenever a sidebar- or board-visible binding state changes: a question
opened or answered, an escalation filed with or forwarded to the user or
resolved, a need filed, updated or closed, and a stage, phase, hold, status
report, requeue time, deployment state, title, link, ending or worker starting
or finishing — including from a steward's own tools — so every open sidebar,
the board page and the overview refresh within seconds. The half-minute poll
stays as the fallback.

**The footer toggle.** A `ShieldCheck` icon in the sidebar footer (next to
Settings) opens a small panel above the footer row with a **Stewards
sidebar** switch and one line of help. On writes `sidebar.threadListProvider`
= `stewards/sidebar` (the list BB-44 registers); off writes it back to bb's
own `thread-list/thread-list`. The sidebar's list swaps without a reload. The
footer is host-rendered and stays in place under either list, so the icon is
reachable in both states. Hide it like any footer item through bb's footer
preferences (Settings → Appearance → Sidebar → footer items, or
`sidebar.hiddenFooterItems`).

**The Appearance page alternative.** The same choice is Settings → Appearance
→ Sidebar → the thread-list provider; the toggle is a shortcut to it, not a
second setting. Both write the one UI preference.

**The default-provider pin.** bb resolves an unset (`__automatic__`)
provider to the first installed thread list other than the bundled
`thread-list/thread-list` — the stewards list — so without a guard BB-44
would change everyone's sidebar the moment it landed. On load the plugin
reads the preference and, when it is unset or `__automatic__`, sets it to
`thread-list/thread-list`. An explicit value, including `stewards/sidebar`,
is left alone. The write is best-effort: a failure is logged and the sidebar
keeps working. (`bb.onInstall` is not usable here; it does not run for
plugins baked into the `app` image.)

**Per client or per server?** Checked on a dev server: the preference is
**server-synced**, so a flip is per server, not per browser. Every open
window of that bb server shows the same list, and the choice survives a
reload. `bb settings ui get sidebar.threadListProvider` — a different client —
sees the value the toggle wrote, and bb tells the other clients the preference
changed. Each developer has their own server, so in practice
the choice is per developer.

## Configuration

In the project's `.bb`, read through multi-repo's `readProjectFiles` and
`repoSet` or — when multi-repo is not installed — through stewards' own host
entry (`project-source.ts`): a git repo is read at the default branch's
committed tip (`origin/<default>`), and a plain project directory is read from
`<dir>/.bb` on disk, where an edit takes effect on the next read:

```
stewards/
  project.json          Linear teams, excluded repos, label, nightly, project steward model
  roles.json            per-person watches keyed by GitHub login (ops, Sentry, Dependabot)
  playbooks/
    linear-tickets.md   front matter + one ## section per phase
    github-prs.md
    github-reviews.md
    ops-watch.md        no phases; ## New, ## Recurring and ## Returned sections
    deps-alerts.md      the Dependabot alert side: file, batch, tighten, close
    deps-prs.md         adopts dependabot[bot] pull requests; escalates, never merges
```

`bb stewards init` writes starting points ([templates.ts](templates.ts));
`bb stewards check` validates them against Linear and GitHub, and
`bb stewards check --create-labels` first creates the project's label in
every Linear team and every non-excluded GitHub repo (each reported as
created, existed or failed) so onboarding does not leave the label as a
by-hand step. A playbook that
fails to parse is reported and bindings keep running under the last good
version. Project file fields beyond the design: `nightly.until`,
`nightly.max`, `playbooks` (which playbook governs each kind),
`reviews.enabled`, `adoption.perPass`, `bigDecisions` (what reaches you;
defaults in [config.ts](config.ts)) and `deps` (below). `project.json` holds
conventions only; the watches that need an owner live in `roles.json`.

**Template stamps and drift (BB-328).** `init` writes a
`template: <name>@<hash>` front-matter line into each playbook it copies,
where the hash is of the shipped template text, so a project's own edits
leave it alone. `check` reports a copy whose stamp hash differs from the
current template as a `warning:` (never a `problem:`, and never a changed
exit status): `warning: ops-watch was copied from template <old>; current is
<new>.` A playbook with no stamp gets one "unknown origin" warning, and a
stamp naming a template that no longer exists is a warning too. A refresh is
never a mechanical overwrite: `bb stewards template <name>` prints the
current shipped text, and an unknown name lists the valid names and exits
non-zero. The nightly pass runs the live half of `check` and records its
warnings and problems — plus the parse half's warnings, which no wake
otherwise carries — in the morning digest and the project steward's wake,
deduplicated by fingerprint so an unchanged finding is said once and again
only when it changes (or clears and returns). `check` and the nightly pass
are read-only and need no new credential.

**Refreshing the drift (BB-328 Part 2).** When the nightly pass finds a
stamped playbook whose hash lags its template, it queues one refresh per
playbook and starts a short-lived worker thread with the project copy, the
current template text and the stamp's template name. The worker merges the
template into the project copy keeping the project's own additions, updates
the stamp, and publishes with `workspace_publish_guidance`; the plugin opens
the pull request, classifies the diff (purely additive means only insertions
and the front matter untouched apart from the stamp; a change to `models`,
`may`, a gate or `requeue-default` is never additive, and neither is a project
rule that contradicts the template) and lists the removals and rewrites in
the body. That classification is only the plugin's read of
the diff: the project steward reads it in the `## Playbooks to refresh` block
and decides with `steward_update { refreshAction: { id, action } }` — `merge`
for a purely additive, project-lane change, `forward` to file the owner's
Review PR/Drop item, `drop` to close it and decline. `merge` is refused unless
the decide list places the playbook `project` and the stored classification is
`additive`, so a removal, a rewrite or a contradiction can only go to the
owner; a branch pushed after it was classified is refused too, so only the
head the plugin read can be merged. The owner's Drop on the page closes the
pull request and declines it. At most one refresh is
open per playbook, a declined or failed refresh is not retried until the
template changes again, and the stamp is only updated by the merged pull
request, which is what stops the playbook being queued. A server on an image
that predates the stamp key does not run the queue and leaves the playbook
alone until it restarts.

`roles.json` (BB-105, version 2 in BB-163) assigns what each person's server
runs. Version 2 names each role once under `roles` and lists its holders
under `holders`:

```jsonc
{
  "version": 2,
  "roles": {
    "ops": {
      "k8sNamespaces": ["web-production"],
      "context": "prod",
      "team": "OPS",
      "autoAdopt": ["urgent"],
      "sentry": { "projects": [{ "org": "acme", "project": "web" }], "resolveOnDone": false },
      "dependabot": "all",
      "pulls": [
        { "repo": "acme/deploy",
          "match": { "title": "Update */config.yaml",
                     "branch": "update-*-config-yaml-*",
                     "paths": ["projects/*/config.yaml"] },
          "playbook": "sync-prs" }
      ]
    }
  },
  "holders": { "alice": ["ops", "projectSteward"] }
}
```

`roles` holds today's ops-style body once per name; `holders` maps a GitHub
login to the role names it holds. `projectSteward` is a built-in role with
no definition. A login's effective role is the merge of the roles it holds,
and every server runs only its own effective role: a login with no entry runs
no watches and is not the project steward for the project, and its home page
says `No role for <login> in roles.json`. `bb stewards check`, `bb stewards
list` and the Stewards page name the roles a server runs, and `list` and the
page attribute each ops or Dependabot binding to the role whose definition
owns its target, not only the login.
Ticket, labelled-pull-request and review adoption need no entry: they follow
the Linear assignee, the GitHub author and the GitHub requested reviewer, with
or without a `roles.json`, and a login that cannot be read adopts nothing and
shows one problem line. A role definition is
`{ k8sNamespaces, context?, team?, autoAdopt?, sentry?: { projects: [{ org,
project }], resolveOnDone? }, dependabot?: [repo, …] | "all", pulls?: [{ repo, match,
playbook }] }`; the fields
mean what they did in version 1. `k8sNamespaces` are watched with kubectl on
that person's machine (their kubeconfig `context` when named); `team` is
where their ops tickets are filed: a Linear team key (the first of
`linear.teams` by default, and it must be one of them) or a GitHub
`owner/repo` that must be in `repos.json`; `autoAdopt` names the Linear
priorities whose
tickets the ops steward labels for a steward itself when it files them (on a
GitHub target the issue gets `bb-managed`, `status:todo` and a
`priority:<level>` label instead of a Linear priority); every
ticket a watch files is assigned to this server's owner, the login the role
belongs to, and never to anyone else.
`sentry.projects` watches Sentry projects with the plugin's **Sentry token**
setting (a user auth token with `project:read`, `event:read` and
`event:write`; `Sentry API` for a self-hosted server), rung by the hooks service
the moment an issue is created or regresses and backed by the same periodic
look; the Sentry issue id is the fingerprint, and the wake carries the issue's
title, culprit, permalink, counts and latest stack trace
([sentry.ts](sentry.ts), DESIGN.md §18). With `sentry.resolveOnDone` on (it
defaults off), the look resolves a mapped issue whose ticket is Done while
Sentry still shows it unresolved — the plugin's only Sentry write — and notes
it in the look; `event:write` is the scope that write needs. `dependabot`
lists the repos whose alerts that person watches, or `"all"` for every repo in
`repos.json` not in `github.exclude`. `ops-watch.md` is read only when a role
watches a namespace or a Sentry project.

`pulls` (BB-164) declares pull requests the holder's server adopts by shape,
under a playbook, with no label: each entry is `{ repo, match, playbook }`,
where `match` names any of `title`, `branch`, `author` and `paths` and every
one given must match. A field is a glob in the decide list's `*` (within a
path segment) and `**` (across segments) dialect, so `title: "Update
*/config.yaml"` matches the sync PRs an app opens. `paths`
means every changed file matches one of its globs; it is checked only at
adoption, on the full snapshot (GitHub lists the first 100 changed files, so a
pull request with 100 or more files never matches a `paths` watch — fail
closed). `title`, `branch` and `author` are checked whenever the plugin has
them; the sweep's list carries only the repo and author, so it is
permissive there and the full snapshot decides. A watch with no `match.author`
matches only a pull request authored by the role holder's own GitHub login;
any other author must be named, as the synthesized Dependabot watch names the
bot logins. `match.author` may be written either as the bare GraphQL login
(`deploy-bot`) or with the `[bot]` suffix REST and `gh` show
(`deploy-bot[bot]`): the plugin strips a trailing `[bot]`
(case-insensitively) from both the pattern and the author before the glob
compare, so `app`, `app[bot]` and `app*` all match an app's PR. A pattern
left as only a wildcard plus the suffix (`*[bot]`) is not stripped, since it
would then match every author; it matches no author, and `check` says so.
This applies to `author` only, not `title` or `branch`.
The playbook must exist and be kind `pr`; it is read like any
other playbook, so a missing one is a `check` problem and its bindings end
`unconfigured` rather than falling back to a merge-capable playbook.

Dependabot is expressed on the same matcher: `dependabot: "all"` or a list
compiles into one synthesized watch per repo, with `match.author` set to the
bot logins and playbook `deps-prs`, prepended to the role's declared watches
(`DEPENDENCY_BOTS` stays the source of the bot list). Adoption is first match
wins: the synthesized Dependabot watches, then the declared watches, then the
labelled-author path, then the review path. So a watched pull request that
later gains `bb-managed` stays with its watch, and a Dependabot pull request
labelled by hand keeps `deps-prs`. The binding records the watch that adopted
it (`adoptedBy`, `<playbook>@<repo>`); `bb stewards list` and the board show
it, and it is what tells a watch binding from a label or review one. A
Dependabot pull request adopted before this column existed (no `adoptedBy`)
keeps today's behaviour through a fallback to the `deps-prs` playbook name.

A watched pull request is laned from the decide list like any other: there is
no per-watch lane override, and roles.json is not the decide list. Because a
pull request matching no entry is the owner's, a project that wants its
steward to merge watched pull requests adds a `decide: project` entry whose
`paths` cover them; the playbook's merge step still escalates anything the
guidance does not settle. A per-watch lane in roles.json would be a way for a
role to widen its own gate, and is rejected for that reason.

A version 1 `roles.json` (keyed by GitHub login, `projectSteward: true` plus
an inline `ops`) keeps parsing: each login becomes one synthesized role named
after the login, held by it alone, so nothing changes, and `bb stewards check`
prints a one-line hint to move to version 2. Holders are edited in `.bb` and
land by a guidance pull request like every other `.bb` change, not a local
setting: no server can see another's settings, and the file is the only place
`check` can say "no one is the project steward" or "two holders run the same
watch".

The project steward's server reports cross-server configuration problems: a
watch nobody runs, a watch two holders run, and no project steward.
Version 2 adds an error for an unknown role name, a warning for a role no
holder names, an error for a holder's roles disagreeing on `context` or
`team`, and (BB-164) a `check` error for each pull watch on a repo that is not
in `repos.json` or is in `github.exclude`, one whose playbook is missing or
not kind `pr`, one whose globs do not parse, and two roles with holders that
declare watches on the same repo (the only place two servers adopting the same
pull request can be caught). These are `check` and problem lines only: they never drop, merge or
reassign a binding, so a file with overlapping holders keeps running exactly
what it ran before. A role whose credential is missing on a machine (no
kubectl, no Sentry token) is that server's own `bb stewards check` line, not
a project-wide problem. A `project.json` that still carries `ops` runs
exactly as before on every server and adds one problem line saying the
watches now belong in `roles.json`; once `roles.json` is present it wins, and
the migration line stays.

Each server keeps its own bindings, so the project steward's server does not
see another server's. An escalation routed to `project` on a server that is
not the project steward therefore waits on its own binding; cross-server
routing is a later change. A review binding adopted before `roles.json`
landed keeps reviewing until its pull request closes — detach one by hand to
stop it.

A project is stewarded on a server only when both hold: its `.bb` has
`stewards/project.json` (the project *can* be stewarded) and the server's
local, per-project switch is on (this server *does* steward it). The switch is
keyed by project id and off by default, so a recreated project starts off
again and nothing in `.bb` changes. Switch it on each project's row of the
settings page, or with `bb stewards enable|disable [--project <id>]`.
Turning on sweeps the project at once and reopens the bindings the last
switch-off ended, including one whose stop turn is still running; a sweep
reopens any the switch left stranded, so a binding cannot stay ended while the
project is on. Turning off gives each open binding one stop turn, stops its
workers, archives the project steward, releases the leases and adopts nothing
new, keeping the records so turning back on resumes rather than starts over.
`bb stewards list` and `bb stewards check` say when a project is configured but
off on this server. Deleting a project goes through the same path and purges
the records instead of keeping them. `paused` is the global brake and is
unchanged.

The `deps` object is the dependency watch: `sla` (a duration or `asap` per
severity; critical→urgent, high→high, medium→medium, low→low), `batch` (the
window a medium or low alert may wait for company), and `autoAdopt` (the
severities whose tickets are labelled and moved to Todo when filed — on a
GitHub target the issue gets `bb-managed`, `status:todo` and a
`priority:<level>` label; any
other severity's ticket raises the owner's adoption decision, kept by the
plugin until answered, with one overdue reminder). A GitHub filing target
(`ops.team`, or a role's `team`, an `owner/repo` in `repos.json`) files with
`ticket_file`, assigned to this server's GitHub login, and reads state,
dedup and auto-adoption through the github source exactly as a Linear team
does through linear; `bb stewards check --create-labels` creates the
`priority:<level>` labels its `autoAdopt` names in the filing repo (and
`status:todo` when no `github-issues` playbook already creates it there).
`deps-alerts.md` and `deps-prs.md` are optional: a project that has not
written them runs no dependency watch. `bb stewards init` writes them, and
`bb stewards check` validates `deps.sla`, `deps.batch` and `deps.autoAdopt`
and reports each repo whose alerts the `gh` login cannot read.

Playbook front matter: `name`, `kind` (`ticket`, `pr`, `review`, `ops`),
`source` (`linear`, `github`, or `k8s` or `sentry` for `ops`), `phases` (state → `{ stage,
stuck }`, or `label:<name>` → the same to key a phase on a label; a present
matching label wins over the state, and a `label:` phase is entered by adding
the label and leaving the workflow state; none for `ops`), `terminal` (at
least one; none for `ops`), `ready` (`checklist`,
`substantial`, `approval: project` (default), `user` or `{ state: … }` (the
pre-BB-232 `{ linear-state: … }` still parses),
`substantial` (reviews only, BB-207: the criteria a reviewer judges the diff
against; a substantial pull request with no approved spec on a referenced
ticket is the owner's, with reason `product`),
`promote`, `may` (policy stated in every wake), `models` (`steward`, `worker`,
`reviewer` as `provider/model/level`; `claude` means `claude-code`; the model may hold
slashes, as Pi's `pi/fireworks/accounts/fireworks/models/…` do, and the last
part is the level only when it names one), `requeue-default`,
`follow-through` (how long a terminal binding may be kept open, 6h by
default), `skip-authors`, `owner-merges` (off by default; file the owner's
Merge item on a teammate's pull request too, BB-170), `deployment`.

`deployment` names where a merge is confirmed live (BB-53, BB-132): one
target or a list of them. A target has `name` (optional; reports and wakes
name it when there is more than one), `source` (`github`), `repo` (the repo
the deployment is created on, e.g. `acme/web`), `environment`,
`carries`, `timeout` (how long to wait for one, 6h by default) and the
optional `workflows` whose failure matters while it waits (BB-61). With it, a
merged pull request is recorded as awaiting deployment for each target, the
github plugin leases each repo as a `deployment_repo`, and a `deployment`
doorbell for the repo and environment wakes the binding. `carries` is either
free text the steward applies (the older behaviour, shown in the wake) or an
ordered list of rules the plugin evaluates itself, first match wins. A rule
is `{ when: { repo, paths? }, strategy }`, matched against the merged pull
request's repo and changed files. `strategy: { kind: ref-contains-merge }`
asks whether the deployment's ref has the merge as an ancestor.
`strategy: { kind: image-tag, manifest, image, workflow, job?, consumer? }`
reads the image's `newTag` from the manifest at the deployment's ref, finds
the workflow run it numbers, and compares the merge against what that run
built: the run's head sha without `job`; with `job`, the default branch as of
the job's `started_at`, or, with `consumer` (`dockerfile`, `pinArg`, `repo`),
the pin in the Dockerfile at that time, compared in the consumer's repo. The
plugin reports `deployed`/`not-yet` itself.

`ref-contains-merge` and `image-tag` match when at least one changed file is
under one of the rule's `paths` (or the rule lists none).
`strategy: { kind: live-at-merge }` names a merge nothing deploys: no build
or apply runs for the paths it lists (`.bb`, docs, markdown), so the merge is
live the moment it lands. It matches only when every changed file is under
its `paths`, so a merge that also touches a path another rule owns falls
through to that rule (first match wins), and an empty or unreadable file list
never matches it. The plugin marks such a watch `deployed` as soon as it
records the merge, with a note such as `live-at-merge: nothing deploys
.bb/**, docs/**, **.md`, and the steward is woken with the verdict and no
deployment to await. A doorbell, and a deployment
discovered on the sweep, is applied mechanically: an `in_progress` or
`created` deployment, and a `success` that does not carry the merge yet,
change no watch and leave a quiet note rather than a steward turn. The steward is woken only when a verdict settles a watch
(`deployed` or `failed`) or the first time no carries rule matches the merge
(BB-204). A watch no rule matches stays `deploying` with the missing rule as
its note, and is not woken again until a `steward_report`, the timeout, or a
playbook that adds a rule; `bb stewards check` reports `repo X has a
deployment target but no carries rule`. The watch's `merge <sha>` is now the
merge commit (`mergeCommit.oid`), not the head. The steward reports a verdict with
`steward_report { deployment: { state, key?, target? } }`; a failure/error
deployment or a timeout wakes it with the run URL. With no `deployment`, the
playbook behaves exactly as before.

The wake numbers the ready checklist, and `steward_report` takes each item by
its number (or the playbook's exact words). It stores the playbook's wording,
so the gate matches what the steward meant, and it refuses anything else and
records nothing, listing the numbers. Checklist items can then be as long as
a project needs.

## Onboarding a project

Setting the mechanics up is `bb stewards init`; writing the project-specific
content — the dependency graph between repos, what rebuilds or redeploys when,
how a merge is known live, the test commands, the project steward's login, and
a decide list whose `paths` make the lane gate work — is an authoring job, not
a form. It is done by a thread with the **onboarding skill**
([skills/onboarding/SKILL.md](skills/onboarding/SKILL.md)), which triggers on
"set up stewards", "onboard this project" and "adopt this project".

`bb stewards survey --json` is the survey the skill works from. It emits the
mechanical facts about the project's repos (from `repos.json` plus the
primary): the default branch, branch protection, languages and package
manifests, the test and typecheck commands CI runs (from `.github/workflows`),
Dockerfiles, the repo's labels,
and which repos reference which. It emits the Linear teams and their workflow
states, and what `.bb` already holds (project file, roles, playbooks), so
adoption can diff rather than start over. GitHub is read through the plugin's
`gh` writer and Linear through the existing source contract; a read that fails
is reported as `available: false` with the reason, never fabricated. Without
`--json` it prints the same facts as text.

The flow, in order: survey and read each repo's README; one batched interview
under ten questions for what only the owner knows; `bb stewards init` for the
skeleton, then fill `project.json` (`bigDecisions` with repo-dir-prefixed
`paths`, `deps`), `roles.json` and a short `AGENTS.md`, touching playbooks only
where the survey found a deviation; `bb stewards check --create-labels`,
which creates the project's label in each Linear team and non-excluded
GitHub repo before validating; then
`workspace_publish_guidance` and a pull request on the primary repo whose body
lists every assumption. A git repo is read at committed `origin/main` only, so
nothing is live until that pull request merges and `bb stewards enable` runs
only after. A plain project directory is read from `.bb` on disk, so its files
are live as soon as they are written and there is no pull request to wait for. On a partial `.bb` the same flow proposes additions only, matching
`init`'s never-overwrite rule, so adopting a project is the same as creating
one. It is deliberately short on day one; the lessons mechanism grows `.bb`
from real decisions afterwards.

The Stewards settings page offers **Set up stewards** on a project's row when
it has no `stewards/project.json`, or a `roles.json` with no `projectSteward`.
The action spawns an ordinary thread (never the project steward thread) with
the onboarding skill loaded; the overview lists every project, not only the
configured ones, so a project with no stewards content still gets a row.

## Enforcement

None beyond the playbook's word. A steward acts with the user's credentials
and a shell; its `may` list and the ready gate are stated in every wake, and
everything it writes is signed with its thread, so what it did is visible
afterwards. The runaway guard is the one hard stop. GitHub writes go through
`gh`; there are no write tools to check. Ops stewards are no exception:
kubectl acts as the developer, and only the plugin's verb gate and the
playbook keep the steward to reading.

## The contract with linear and github-watcher

[source-contract.ts](source-contract.ts) is copied byte for byte into
`plugins/linear` and `plugins/github-watcher`; `contract.test.ts` fails when the
copies drift. Sources serve `sourceSnapshot`, `sourceValidate`,
`sourceEnsureLabel` (the label create `check --create-labels` uses, optional
so a source without it is unavailable), `sourceAdoptable` and
`sourceSetInterest`; stewards serves `stewardsRing`, and `stewardsSession`
for linear's `@bb` mentions. The third source, `local`, is served by stewards
itself in-process (`sourceRpc("local", …)` never leaves the process), backed
by the `local_tickets` and `local_comments` tables; a local ticket is adopted
by state and a pull request cites its key.

## Develop

```sh
npm install --include=dev --legacy-peer-deps
npm run typecheck
npm test
bb plugin build
```

Test conventions: the gate-met tests in `server.test.ts` — the ones that
exercise the plugin's auto-merge — run a parked-worker variant as well as
the no-worker and running-worker ones. `parkWorker` inserts the shared
`parkedWorker` fixture from `fixtures.ts` (`finished`, which is still in
flight for delivery), so a gate-met pull request whose worker has parked is
exercised; a change to the merge path keeps that variant passing.

A server that bakes its plugins into an image adds this directory the way it
adds any other plugin, and needs multi-repo, linear and github-watcher at
versions that serve the contract. Ops stewards need `kubectl` on the
project's machine, with a kubeconfig that reaches the cluster. The plugin's
host entry runs it there.
