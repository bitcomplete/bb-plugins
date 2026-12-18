# Stewards — design

A BB plugin that gives a Linear ticket or a GitHub pull request **a long-lived
thread that manages it until it is done**. The thread, a **steward**, acts on
the entity as you, according to a playbook the project keeps in `.bb`, and you
steer it only from bb.

> This document is history and rationale, and it names `bb-gate` and other
> repos of one deployment of the plugin. That deployment is one project's
> setup, not a requirement: the plugin itself is deployment-neutral.

Status: built (steps 1–6 of the build order, ops stewards included). See
[README.md](README.md) for how it runs and where it goes beyond this design.

## Scope

**In scope.** Ticket stewards for labelled Linear issues and GitHub pull
requests; review stewards for every pull request in the project's repos; one
project steward per bb project that prioritizes across all of them; playbooks
and a project file in `.bb`; a level-triggered reconcile loop fed by the
existing bb-gate-hooks pipeline; workers for bounded tasks.

**Out of scope.**

- **Coordination between developers.** One person runs a project's stewards
  and is the only one managing the project. Two servers stewarding the same
  ticket is not a case this design handles.
- **Workstreams.** Nothing here reuses its code, views, scanner or thread
  hierarchy.
- **Automations.** No cron jobs or scripts. Stewards spawn threads; they do
  not run user code.
- **Hard enforcement.** A steward has your credentials and a shell. What it may
  do is policy, checked where it is cheap to check (see
  [Enforcement](#11-enforcement)).

---

## 1. Concepts

| Term | Meaning |
|---|---|
| **Entity** | A Linear issue or a GitHub pull request; for an `ops` binding, a watch target (§18). |
| **Binding** | The durable record that a steward manages an entity. Kinds: `ticket`, `pr`, `review`, `ops`. No TTL. |
| **Ticket steward** | The long-lived thread bound to a labelled ticket or pull request. Decides and delegates; does not write code. |
| **Review steward** | The long-lived thread bound to a teammate's pull request. Reviews it, as you, for as long as it is open. |
| **Project steward** | One per bb project. Reads every binding's status record, sets priorities and holds, routes escalations, writes the morning digest. |
| **Worker** | A short-lived child thread a steward starts for one bounded task: implement, fix CI, review a round. Archived with its steward. |
| **Playbook** | A file in `.bb/stewards/playbooks/`: adoption, phases keyed by entity state, the ready gate, allowed actions, models, terminal states. |
| **Project file** | `.bb/stewards/project.json`: the project's conventions — Linear teams, excluded repos, adoption label, nightly schedule, the project steward's model, `deps`, `bigDecisions`. |
| **Roles file** | `.bb/stewards/roles.json`: per-person watches keyed by GitHub login — project steward, ops namespaces, Sentry projects, Dependabot repos (BB-105). |
| **Spec** | What the entity should become: the playbook's terminal state, the ticket's description and acceptance criteria, its spec comments, and standing guidance. |
| **Snapshot** | The observed state, built by plugin code. |
| **Status record** | What a steward writes at the end of every judgment turn. |
| **Standing guidance** | Your instructions for one binding, re-sent on every wake. |
| **Ready gate** | Definition of ready, plus approval for substantial work, recorded against a hash of the spec. |
| **Escalation** | A condition on a status record, raised by a steward, that persists until resolved. |

The model is a Kubernetes controller. The spec is the desired state, the
snapshot is the observed state, and a steward's turn is one reconcile: read
everything, compare, take the next action, write status. Events are hints to
look again, never the input a decision is made from.

## 2. Decisions and why

These were settled while designing; each changes what gets built.

- **Playbooks, not freeform charters.** Behaviour should be predictable and
  reviewable across many tickets. A playbook is versioned in `.bb` and every
  steward picks up an edit on its next wake.
- **Long-lived threads are fine** as long as they cost little while idle and
  are organized out of the way. Idle threads cost nothing; the reconcile loop
  keeps wakes rare, and the sidebar layout keeps quiet stewards quiet.
- **The steward acts as you; you steer it from bb.** It comments, files
  sub-issues, opens pull requests and reviews under your identity. You never
  talk to it through the entity. Its comments keep the `— from bb thread <id>`
  signature: reviewers deserve to know they are answering an agent, the
  signature links back to the thread, and it is how a watch tells the thread's
  own comments from everyone else's.
- **Level-triggered reconcile.** Missed, duplicated or reordered webhook
  deliveries stop mattering, and the transcript stops being the source of
  truth, so compaction loses nothing important.
- **Opt-in by label** for tickets and pull requests: `bb-managed`.
- **Each kind of work has one owner, set by a human.** A `bb-managed` Linear
  ticket is adopted where this server's Linear login is an assignee; a
  labelled pull request where its GitHub login is the author; a teammate's
  pull request only where its GitHub login is a requested reviewer, checked
  once at adoption, the binding lasting until merge or close. Reassigning or
  unassigning an adopted ticket releases the old server with one stop turn and
  stops its workers, and the new assignee's server adopts it. The rule is the
  same with or without a `roles.json` project steward, and a login that cannot
  be read adopts nothing (BB-115).
- **Comments, not description edits.** A steward adds to a ticket with
  comments. It edits the description only when the scope changes.
- **Approval before substantial implementation.** A ticket must be fully
  specified before work starts, and approved first if it is substantial.
- **Sub-issues: handled in place, or promoted.** The parent steward decides,
  guided by the playbook.
- **The budget is advisory.** The project steward steers with priority and
  holds; the plugin does not block a steward from spawning work. One hard
  runaway guard remains.
- **A nightly reconcile pass** gives every open binding one judgment turn,
  overnight, to catch drift the event path misses.
- **Stewards escalate explicitly.** Automatic stuck detection is only a
  backstop.
- **One project steward per bb project**, spanning however many Linear teams
  and repos the project holds.
- **Models are a playbook field per role**, and whichever thread spawned a
  binding may override them.
- **Configuration lives in the project's `.bb`**, read through multi-repo, or
  through native git on the checkout when multi-repo is not installed (BB-107).
- **People make only the big decisions.** Stewards and the project steward
  decide everything the project's own guidance (AGENTS.md, architecture and
  design docs, the playbooks) settles. Only what the project file lists as a
  big decision reaches you, through the project steward.
- **Few tools.** Stewards get two: `steward_report` and `steward_update`.
  Everything else uses what every thread has: the `linear_*` tools, `gh`,
  and `bb thread` for workers. The github-watcher plugin adds no write tools.
- **Stewards end their own threads; the rest of the sidebar is the user's.**
  Stewards pin nothing and create no sidebar sections. A finished steward
  says so in its last turn and the plugin archives it when the binding ends;
  a later wake brings it back. A steward waiting on someone else stays in
  the sidebar between wakes too, and its finished workers and their reviewers
  stay with it (§5, "Waiting"). thread-briefs is asked,
  through each thread's metadata, to leave stewards alone entirely: between
  wakes a steward reads done while its entity is still open, and its title
  carries the entity key, so a brief is wrong on every count — and one is a
  model call per idle. (This
  first left archiving to thread-briefs, which archived every steward whose
  brief read done, whoever was next. The plugin now decides from the status
  record instead.)

## 3. Configuration

```
.bb/
  repos.json                   owned by multi-repo; the GitHub repos
  stewards/
    project.json               Linear teams, excluded repos, label, nightly,
                               project steward, deps, bigDecisions
    roles.json                 per-person watches keyed by GitHub login:
                               projectSteward, ops, Sentry, Dependabot (BB-105)
    playbooks/
      linear-tickets.md
      github-prs.md
      github-reviews.md
      ops-watch.md             only read when a role watches a namespace or
                               Sentry project (§18)
```

### `project.json`

```jsonc
{
  "version": 1,
  "linear": { "teams": ["ENG", "OPS"] },
  "github": { "exclude": ["acme/docs"] },
  "label": "bb-managed",
  "nightly": { "at": "01:00", "timezone": "America/New_York" },
  "projectSteward": { "model": "claude/claude-opus-5-5/high" },
  "bigDecisions": [
    "A public API, data contract or schema change other teams depend on",
    "New vendors, services or spending"
  ]
}
```

- **Linear teams are listed here**, by key. `repos.json` cannot hold them: its
  schema is strict, and multi-repo deliberately knows nothing about other
  plugins.
- **GitHub repos are not listed.** They are the project's `repos.json`, read
  through multi-repo, so a repo added to the workspace is stewarded without a
  second edit.
- **`github.exclude` takes repos back out**, as `owner/repo`, for repos that
  are in the workspace for reference but should not be stewarded. An excluded
  repo gets no lease, no adoption and no review stewards; its checkout still
  lands in every thread, so a ticket steward can still work in it. Exclusion
  only stops new bindings: one already running ends with
  `bb stewards detach`. An entry not in `repos.json` is a problem in
  `bb stewards check`, since a typo would leave the repo stewarded.
- `bb stewards init` writes the file, offering the Linear teams the connected
  user belongs to.
- `bb stewards check` validates the file and every playbook against Linear and
  GitHub.

### `roles.json`

The watches with no natural owner are assigned here, keyed by the signed-in
GitHub login the github plugin reads. Every server runs only its own entry, so
two developers never watch the same namespace, Sentry project or Dependabot
repo, and a project has one project steward. Ticket stewards follow the Linear
assignee and review stewards follow the GitHub requested reviewer; neither
needs an entry. A labelled pull request follows its author; an unassigned
labelled ticket is adopted nowhere and is listed read-only in the digest.

```jsonc
{
  "version": 1,
  "roles": {
    "jane": {
      "projectSteward": true,
      "ops": {
        "k8sNamespaces": ["bb-gate-production"],
        "context": "bc-prod",
        "team": "OPS",
        "autoAdopt": ["urgent"],
        "sentry": { "projects": [{ "org": "acme", "project": "web" }], "resolveOnDone": false },
        "dependabot": "all"
      }
    },
    "sam": { "ops": { "k8sNamespaces": ["devbox-production"], "dependabot": ["acme/web"] } }
  }
}
```

Version 2 (BB-163) names each role once under `roles` and lists holders
separately (`holders`: login → role names); `projectSteward` is a built-in
role with no definition, and a login's effective role is the merge of the
roles it holds, so every consumer of the old `config.role` is unchanged. A
version 1 file keeps parsing and maps to one synthesized role per login.
`check` reports an unknown role, no project steward, two holders
whose targets overlap, and a holder's roles disagreeing on `context` or
`team`; a role no holder names is a warning. These are reported only and
never change what runs.

- A login with no entry runs no watches and is not the project steward for
  the project; the home page says `No role for <login> in roles.json`. A file
  that is present but whose login cannot be read runs no roles — never every
  role — and says so. With no `roles.json` the legacy `ops` still runs, but
  adoption is unchanged: a ticket is this server's only where its Linear login
  is an assignee, a labelled pull request only where its GitHub login is the
  author, and a review only where its GitHub login is a requested reviewer
  (BB-115). An unassigned labelled ticket is adopted nowhere.
- The project steward's server reports cross-server problems: a watch nobody
  runs, a watch two logins run, and no project steward. A role whose
  machine lacks a credential (no kubectl, no Sentry token) is that server's
  own `bb stewards check` line.
- A `project.json` that still carries `ops` runs exactly as before on every
  server and adds one problem line; once `roles.json` is present it wins, and
  the migration line stays until the `ops` block is removed.
- A parse error keeps the last good copy in the plugin's own store; nothing
  per-server is ever written under `.bb`.
- Each server keeps its own bindings, so the project steward's server cannot
  see another server's. An escalation routed to `project` on a server that is
  not the project steward waits on its own binding; cross-server routing is a
  later change. A review binding adopted before `roles.json` landed keeps
  reviewing until its pull request closes, and is detached by hand to stop.

### Reading `.bb`

`.bb` here is the multi-repo project's own repo — the one holding `repos.json`,
`AGENTS.md` and `skills/` — not a `.bb` directory inside a code repo. Steward
settings belong to the project, not to any one repo: one project steward, Linear
teams, and every repo in `repos.json`.

The plugin runs on the server, not in a thread workspace, so it needs the
project's canonical `.bb` checkout. multi-repo already locates it (the
project's `local_path` source, preferring the server's own machine) and reads
it on the host. It gains one small cross-plugin RPC contract:

- `readProjectFiles({ projectId, paths })` — file contents from the project's
  `.bb`: a git repo's canonical checkout at its committed `master`, or a plain
  project directory's `<dir>/.bb` on disk.
- `repoSet({ projectId })` — the parsed repo set.

multi-repo still depends on no other plugin; stewards uses it when it is
installed and falls back to native git when it is not (BB-107). A git repo's
committed `master` is read, so a playbook edit published from a thread lands
as a `guidance-<threadId>` branch and takes effect when it is merged — that is
the review step, and it is deliberate. A plain project directory has no
commit: its `.bb` is read from disk, so an edit takes effect on the next read.

When multi-repo is not installed, stewards reads `.bb` through a handler in
its own host entry: for a git repo, `origin/<default>` after a fetch, never the
developer's working tree, with the repo set taken from the checkout's own
`origin`; for a plain directory, `<dir>/.bb` on disk. The two reads sit behind
one `ProjectSource` seam (`project-source.ts`), chosen once per project at
config load and cached with the config; only an unknown-plugin RPC error
selects native, and a spawn in native mode uses core's `project-default`
environment.

multi-repo's host-side read fetches and fast-forwards (`--ff-only`) the
canonical checkout at most once every ten minutes, then reads committed
HEAD; a checkout with local commits is left as it is and read as it is.

## 4. Bindings and adoption

| Kind | Trigger | Default playbook |
|---|---|---|
| `ticket` | `bb-managed` added to an issue in a listed Linear team | `linear-tickets` |
| `ticket` (watch) | a `tickets` watch in `.bb/stewards/project.json` matches a labelled, assigned issue by its labels and title (BB-246) | the watch's playbook |
| `pr` | `bb-managed` added to a pull request in a repo from `repos.json` not in `github.exclude` | `github-prs` |
| `review` | a non-draft pull request, authored by someone other than you, opened or marked ready in a repo from `repos.json` not in `github.exclude`; once `roles.json` names a project steward, only where your review is requested | `github-reviews` |
| `ops` | a namespace, Sentry project or Dependabot repo in this server's `roles.json` entry (§18) | `ops-watch`, `deps-alerts` |

- The plugin hears triggers through bb-gate-hooks `team` and `repo` leases,
  which already exist. The nightly pass re-lists labelled tickets and open
  pull requests as the correctness backstop.
- A new steward reports to its nearest managed ancestor's steward, or to the
  project steward when it has none. That is the binding's parent. The thread is
  spawned as a child of the parent binding's steward thread when that parent is
  open and has a thread (BB-245), and of the project steward otherwise, with
  `parentNotifications: off`, so bb's thread tree and the sidebar nest it under
  its parent without waking the parent on every turn. The environment is always
  the project steward's; the parent only changes the tree. `off` suppresses
  every automatic notification — turn outcomes, setup failures and exhausted
  retries — while explicit `bb thread tell` messages still arrive. Before bb
  0.47.0 the thread was not parented at all: bb woke a parent every time a
  child finished a turn, 88 of the project steward's first 96 turns on bithub.
  bb cannot re-parent a live thread, so when a parent steward ends an open child
  stays under it in bb's tree; the binding's `parentBindingId` is still moved up
  by `endBinding`, and only a later spawn (a respawn after the child's thread is
  lost) follows it.
- `--lifecycle-owner-thread` is used only between a steward and its workers.
  Stewards end on their own entity's terms.
- Your own pull requests get no review steward. They belong to the ticket
  steward that opened them, or to a `pr` binding when labelled.
- Turning stewards on for a project with many open pull requests would adopt
  them all at once. Adoption is capped per pass, oldest first, and the rest
  wait for the next one.
- **A ticket watch picks the ticket playbook by shape (BB-246).** A
  project-level `tickets` list in `.bb/stewards/project.json` matches a
  labelled, assigned issue by its labels (every named label present,
  ignoring case) and title (the decide list's `*`/`**` glob dialect). The
  first matching watch wins and the binding runs under that playbook; with
  none, the kind's default is unchanged. A label change after adoption does
  not re-route the binding: it keeps the playbook it was adopted under
  until it ends. `check` reports a watch naming a missing or non-ticket
  playbook.

### Binding record

| Field | Holds |
|---|---|
| source, entity id, key, url | The entity. |
| kind, playbook, playbook version | What governs it. |
| thread id, parent binding | The steward, and its nearest managed ancestor. |
| phase, stage | From the entity's state, through the playbook. |
| standing guidance | Instructions and decisions, appended through `steward_update`. |
| ready gate | Checklist state, substantial or not, approval and the spec hash it was given against. |
| priority, holds | Written by the project steward or a parent steward. |
| model overrides | Steward and worker models, when overridden. |
| status record | The latest one (§6). |
| requeue at, last snapshot, last judgment | Timers and the mechanical tier's memory. |
| created, ended, end reason | Lifecycle. |

Storage is SQLite with append-only migrations, as in the linear and github
plugins.

## 5. Lifecycle

- **Terminal.** The entity reaches a state the playbook declares terminal
  (Linear Done or Canceled; GitHub merged or closed). The steward gets a
  wrap-up turn — a final comment, saying the work is done — with its
  workers still running, and the binding ends after it. Its workers are
  stopped then, the thread is archived unless it is still running, and
  workers follow their lifecycle owner.
- **Follow-through.** A terminal state is not always the end of the work:
  merged is not deployed, and Done set by an automation is not verified.
  In its wrap-up turn the steward may keep the binding open with
  `steward_report { followThrough }`, saying what remains. Running workers
  keep going, it may start a worker for that work only, and it is woken as
  usual (a worker finishing, a comment, its requeue). Each of those turns
  says `followThrough` again or the binding ends after it; a turn without a
  report ends it too. The playbook's `follow-through` duration (6h by
  default) caps it from when it is first declared: past it, the workers are
  stopped, the binding ends, and the project steward is told what was left.
  The steward decides, not the plugin: a running worker alone does not hold
  a binding open, since a Canceled ticket's workers should stop.
- **Reopen.** The entity leaves a terminal state. The binding resumes and
  the same thread is woken, brought back from the archive. No second
  thread. An entity that leaves its terminal state while the binding is
  still ending — in its wrap-up turn or following through — takes the
  ending back: nothing is stopped or archived, and the steward is woken to
  reopen.
- **Detach.** The label is removed. Workers are stopped at once and the
  steward gets one turn to stop. Re-adding the label resumes it the same way. Deleting
  the steward thread detaches it until the label is removed and re-added.
- **Review stewards** end when the pull request is merged or closed.
- **Waiting.** A wake turn whose report names `other` as the next actor
  (a review posted and the author's move, a ticket in review waiting on
  reviewers) leaves the steward's thread in the sidebar. The binding stays,
  the thread stays addressable, and the next wake reaches it. A steward is
  not hidden between wakes, and its finished workers and their reviewers are
  not hidden with it either: hiding made the stewards sidebar drop a waiting
  or held steward from the list entirely (BB-93). The report is marked read
  (`threads.markRead`) when nothing needs the user, so the unread dot means
  "needs you"; a report that needs the user is left unread. The plugin never
  sets a thread's visibility now, so a thread the user hides by hand stays
  hidden even when it later asks a question; showing it again is the user's
  to undo. The
  open-escalation rule stays.
  binding end still archives the thread. Workers stay lifecycle-owned: they
  are the steward's children in bb, and the plugin stops them explicitly only
  when the binding ends (a detach, or a terminal state without
  follow-through). When a worker's final message asks a question, the next
  wake names it (`Worker thr_… asked: …`) ahead of every other change and
  tells the steward to answer it with `bb thread tell` or escalate before
  anything else; a worker archived since it asked is brought back on that
  wake so the tell reaches it, and a worker whose thread is gone is reported
  as gone, needing a fresh one.
- **Finished workers and reviewers.** A worker's turn ending marks it
  `finished`; once the reconcile that consumed its report has woken the
  steward, its thread is archived, so the sidebar keeps only work in flight.
  A worker that ended with a question for the steward stays visible until it
  is answered, and so does a worker whose binding needs the user. A reviewer
  is archived once its round is consumed — the worker's next turn ends, or a
  newer round reviewer is spawned for the same worker — and the newest
  reviewer for a worker is never archived while that worker is in flight.
  Messaging an archived worker from the plugin unarchives it first (`sendTo`),
  and it shows under its effort again; the steward's own `bb thread tell`
  refuses an archived thread, so it brings the worker back with
  `bb thread unarchive` first, or starts a fresh worker.
- **Parent ends first.** Promoted sub-issues still open are re-parented to the
  next managed ancestor, or the project steward.

## 6. The reconcile loop

### Mechanical tier

Plugin code. No model turn.

1. A ring arrives — a hooks doorbell for a watched unit, a worker or child
   steward changing state, guidance or an approval being recorded, a
   `requeueAfter` coming due. Rings are debounced per binding for a few
   seconds, so a push and its three check runs are one ring.
2. The snapshot is built through the source plugin's `snapshot` RPC:
   - entity fields, and the phase and stage they map to (a present
     `label:<name>` phase key wins over the state, BB-248);
   - human comments since the last judgment turn, excluding this thread's
     signed ones;
   - linked pull requests with reviews and checks;
   - sub-issues, with the status records of promoted ones;
   - workers and their bb status;
   - open escalations and the ready gate.
3. The snapshot is compared with the last one. A judgment turn is due only
   when something actionable changed:
   - phase changed, or a terminal state, reopen or detach (while a binding
     follows through, the rest of this list still wakes it);
   - a human comment, a review submitted, a review re-requested;
   - checks finished; a pull request merged, closed or pushed by someone else;
   - a worker finished or failed; a child steward's status changed;
   - guidance changed, an escalation resolved, an approval given or voided;
   - the spec changed (description edited, spec comment added);
   - `requeueAfter` came due.
   While any worker of the binding is in flight — from its spawn until it is
   stopped, failed or archived, across the idle between its turns — its own
   work on a pull request is not actionable: checks finishing, description
   edits, and pushes and comments from the developer's account, which the
   worker and the reviewers it starts post as, often unsigned, and the
   reviewer's `bb-review` markers, whichever account posts them. A round
   that changes the lane does wake it. A first marker, with no earlier round
   to change from, does not: the worker's own turn ending carries it, and
   waking on every first review would put back the wake the ticket removes.
   People, merges and closes still do.

   BB-52 narrows that to the worker's own pull request, and quiets three more
   causes. A pull request is the worker's own when its head branch is one of
   the binding's worker threads' branches, or a worker named its URL in its
   final message; anything else — a teammate's pull request, a link the
   plugin cannot tie to a worker — wakes the steward on the link ("Pull
   request linked (not this ticket's worker)") and keeps its checks, pushes
   and comments actionable. A state move between the playbook's `build` and
   `review` stages (In Progress ↔ In Review) is the worker's own loop, a
   quiet note; a move to any other stage, or a terminal state, still wakes. A
   worker's turn ending is a quiet note unless its final message asks a
   question or its thread is gone (a binding following through still hears
   the worker, since it waits on that result). BB-329: a worker says it is
   waiting with the `worker_park` tool, not with prose; a finish without that
   call is a plain finish, archived like any other, whatever its final text
   says. BB-389: a parked finish stays a quiet note even when the steward's
   own `waitingOn` or typed `worker` wait named the worker — the park is not
   over, so there is no hand-off prompt; the steward is woken by the worker's
   resume or by the pull request changing, and a binding following through
   still hears the worker as before. And a
   terminal state the steward's own last report already named ends the
   binding from the mechanical tier, with the wrap-up written from that
   report and no wrap-up wake; a terminal state someone else set still wakes.
   Rule 3 has a missing premise, and BB-83 adds it: a quiet finish assumes a
   louder event follows — a merge doorbell, a deployment, a terminal state.
   When none exists the binding sits with nothing able to wake it, so the
   plugin supplies the clock. A binding whose playbook stage is `build` or
   `review`, which is not ending or held, with no worker running, no own pull
   request open, no deployment watch `merged` or `deploying`, and no
   escalation or need waiting on the user, is idle in an active stage. The
   reconcile, the requeue tick and the sweep all evaluate that predicate; once
   it has held for the playbook's `idle-grace` (15m by default), the steward is
   woken with "Nothing is running and nothing is being waited on…" and that
   idle period is spent: the wake fires once per idle period, not once per
   grace. A worker finish that leaves such a
   binding is loud at once, without the grace, because the worker's final
   message is what the steward must read; a finish that leaves an open pull
   request, a pending deployment or a worker that parked with `worker_park`
   stays quiet as before. The wake fires once per idle period, not once per grace: a
   worker ending, an own pull request closing or a deployment watch changing
   starts a new period, and a steward that waits on something the plugin
   cannot observe is not woken every fifteen minutes. `idleInActiveStage` in
   `reconcile.ts` is the whole rule.
4. Otherwise the snapshot is recorded and the ring ends. Most rings end here:
   the steward's own comments, label churn, its workers at work. What
   changed is kept as a quiet note and shown with the next turn something
   else makes due.

#### Status the plugin writes itself (BB-203)

The status record is no longer written only by a steward turn. When the
plugin observes one of these itself, it patches the record in the same
reconcile, without a model turn, so the Stewards page and the sidebar are
current within a refetch (`reconcile.ts` `mechanicalStatus`, applied by
`server.ts`):

- an `approve-pr` item closed because an approval is present — by the owner
  on the page, by the project steward's `bb-approval`, or observed on GitHub
  — reads `Approved <pr>.` with `The worker merges it.`;
- an own pull request going open → merged reads `Merged <pr>.` with
  `Awaiting deployment.`;
- checks finishing on an own pull request fold into the phrase
  (`nextAction`), leaving the steward's `summary` alone;
- a deployment watch settling to `deployed` reads `Deployed <pr>.` with
  `Close the ticket.`

The write keeps the steward's phase, `waitingOn`, conditions and resources,
and goes through `patch`, so the realtime channel rings. `actor` follows the
standing rule — `user` only while a need or a `user` escalation is open — and
the approval event does not count the approval escalation it answers, so an
approval reads as the steward's worker merging, not as the user's. A binding
with no status record gets none: a mechanical write never invents the
steward's first report.

Which events still wake the steward is unchanged except where a running
worker already owns the next step. A new pull request comment, a checks
result, a link or follow, and a project-steward decision the worker was
told about by `tell` are quiet notes while a worker is in flight on that
pull request and nothing the user must act on is open. An open need or `user`
escalation keeps them loud, so the steward can reconcile the item it is
holding for the user. A human (non-reviewer, non-worker) comment, a
`changes-requested` or blocker marker with no worker in flight, a worker's
question or error, and anything that opens a need stay loud. The mechanical
status writes do not replace a wake that is otherwise due: they run before
it, so the page is right and the steward still makes the decision the turn
exists for.

Holds that wait behind other bindings (`holdBehind`) lift by state, not
only by the event that finishes the work. On every reconcile of a waiter,
when every binding it waits behind satisfies `finished` — every linked pull
request merged and the binding ended, terminal, or its steward reported
`noMorePulls` — the plugin releases the hold through the same path as a
merge-time release: the waiter is woken, the binding note and the project
note are written, and a lift that frees two waiters overlapping each other
re-holds the second behind the first. So a hold placed after its target
merged, or a `noMorePulls` report that arrives after the merge, lifts on
the next reconcile instead of waiting for the deploy. A hold with an empty
`holdBehind` is untouched. The `schedule` escalation the plugin files names
each conflicting binding's phase and its pull request facts — how many
linked pull requests are open and merged, and whether `noMorePulls` was
reported (with a note when a linked pull request could not be read) — so
the project steward can see merged-but-open work without a second look,
with no recommendation beyond holding behind it or starting now.

A typed `binding` wait is delivered on the same edges (BB-410).
`releaseBehind` — which runs when a binding begins and finishes ending and
on the merged-pulls edge — scans the project's open bindings for a stored
`wait: { kind: "binding", ref }` naming the ending key or binding id,
case-insensitively, notes the waiter with what happened, clears the wait so
the next look cannot re-derive it live, and schedules a reconcile whose wake
carries the note as an actionable change line. A `binding` wait therefore
behaves like `hold, behind` for waking. A typed `person` or `deployment`
wait is released by its own hook (BB-411), not by `releaseBehind`:
`releasePersonWaitsForQuestion` runs when a page item closes (the page's
answer, and a project steward's `resolve` of a plain question), and
`deploymentWaitRelease` runs on the deployment-settle paths, including the
re-evaluation loop that settles a watch with only a log. Each notes the
waiter with what happened, clears the stale wait so the next look cannot
re-derive it live, and schedules a reconcile whose wake carries the note as
an actionable change line.

### Judgment tier

The steward is woken with one message in a fixed form:

1. The phase's instructions from the playbook.
2. The ready gate's state.
3. Standing guidance, priority and holds.
4. The snapshot.
5. What changed since its last turn.

Each wake is self-contained, so compaction can be aggressive, and it is: after
a steward's or the project steward's turn the plugin compacts its context once
it holds more than a setting (120,000 tokens by default), and before a wake
that would push it over. Left to the provider, compaction comes near the
window's end, and every turn before then reads the whole transcript. A wake
too long to send gives up its snapshot and then its playbook text, never its newest guidance or what changed. The steward acts and must end its turn with `steward_report`,
which writes the status record:

| Field | Holds |
|---|---|
| phase, summary | Where the entity is, in a sentence. |
| next action, actor | What happens next, and who does it: `user` (the server's owner has to act), `steward` (the steward itself, including its own next step such as re-checking on the next deployment wake) or `other` (someone else). The actor is a party, not a pronoun: BB-95 misread `me` as the steward and filed its own re-check as needing the user. |
| waiting on | The party or artifact the next action waits on: checks, a review, a deployment, another team. It never marks the effort blocked; an open `stuck` escalation, a failed wake, a no-wake-source wait or a needs item does, and since BB-348 neither a hold nor a delegate wait does. The old name `blockedOn` is accepted as an alias for one release (BB-109). |
| requeue after | When to wake it if nothing else does. Defaults to the playbook's `requeue-default`. |
| conditions | Open escalations, `stuck`. |
| resources | Active workers, open pull requests, child stewards. |

A turn that ends without a report is noted; repeated misses raise `stuck`.

#### Turns that are not wakes

Not every turn a steward acts on is one the plugin composed. The turns it
does not compose are:

- a plain message the user types in the steward's thread, and a trusted
  `@bb` mention (the plugin builds a session wake for a mention, but the
  turn itself is the provider's; a mention from anyone other than the
  server's owner is answered by the plugin and starts no turn);
- a `bb thread tell` from another thread, including the answer to a worker's
  question;
- bb core's child-completed notice, and any other core notice a turn starts
  from;
- the first turn after the provider session was reconstructed following
  compaction.

On those turns the plugin has not just handed the steward a wake, so the
invariants reach it from two durable places, not from the transcript:

- **Per-turn system context.** The SDK exposes a per-thread system-context
  hook (`bb.agents.contributeInstructions`, resolved at `thread.start` and
  `turn.submit`, capped at 32768 characters on bb 0.49; it was 4096 through
  0.48), and the plugin injects the
  brief there on every turn, budgeted to `BRIEF_MAX_CHARS` (30000) so the
  whole phase and general section of every shipped playbook fits under the
  cap. It carries the thread id, the playbook's allowed
  actions, the ready gate's "start no implementation workers" line, the
  exact `bb thread spawn` command built from `models.worker` and the project
  environment, the standing rules, and "end with `steward_report`". It is
  built from the live binding, and because it is system context and not the
  transcript, compaction cannot lose it. **This is the path taken**; the
  design's fallback (a wake rule plus a preamble on every plugin-composed
  message) is not needed.
- **The durable commands.** `bb stewards brief [<binding>]` prints the whole
  brief — thread id, allowed actions, phase instructions, ready gate,
  standing guidance and holds, standing rules, the spawn command and "end
  with `steward_report`" — and defaults to the binding of `$BB_THREAD_ID`.
  `bb stewards spawn-flags [<binding>]` prints just the runnable spawn
  command. Every wake names both, so a steward whose injected context was
  somehow lost still has a fixed line to follow.

**Compaction hygiene.** The injected brief begins with a fixed prefix
pointing at `bb stewards brief` ("Your context may have been compacted … run
`bb stewards brief` before acting"). The SDK's `threads.compact` takes no
body and bb's compaction summary is provider-generated, so there is no
summary-prefix hook to write into; the fixed prefix lives in the per-turn
system context, which the provider keeps across compaction. Compaction
frequency is unchanged (the `compactAboveTokens` setting, 120k by default);
tuning it against the BB and bithub stewards is a follow-up, not this design.

#### Post-spawn validation

A worker is recognized by the `thread.created` handler by its lifecycle
owner or its parent — whichever the skill that spawned it set — and never as
a reviewer, which follows a worker as its lifecycle owner (BB-323) or its
parent. Before
the runaway guard, the handler compares the worker's provider, model,
reasoning level and environment provider with the playbook's `models.worker`
(or the binding's override) and the project's environment. On a mismatch it
stops the worker, notes the reason and the correct spawn command on the
binding, and wakes the steward. A fact the plugin cannot read (the model
before the thread has one, the environment before it is attached) is not a
mismatch: validation only acts on what it observed. This is the safety net
for every path that could spawn a worker wrong, including a compacted
steward that reconstructed the flags from memory.

### Not repeating itself

Comments and spawns are not idempotent. Before acting, a steward looks for
evidence in the world that it already did it — a signed comment, a linked
worker, an open pull request, a submitted review. Everything a steward writes
is signed with its thread, which is what makes that evidence findable.

### The nightly pass

At the project file's time, 01:00 US Eastern by default:

1. Every open binding gets one judgment turn whether or not anything changed,
   staggered and capped per night.
2. The live half of `bb stewards check` runs — the reads against Linear,
   GitHub and the ops targets and the hooks leases — and its `warning:` and
   `problem:` lines are recorded per project, together with the parse half's
   `warning:` lines (the template lag and unknown-origin warnings, which no
   wake otherwise carries; its `problem:` lines already appear on every wake
   under "Configuration problems"). They are compared with the last pass
   by fingerprint; the findings new or changed since then ride in the digest
   and the project steward's wake, so an unchanged finding is said once and
   again only when it changes, or clears and returns (BB-328). `check` and
   this pass are read-only and need no credential.
3. The project steward's pass follows, over the fresh status records; its
   reply is kept as the morning digest.

Before the wake, the same pass queues a refresh for every stamped playbook
that lags its shipped template and is not already open or deferred (BB-328
Part 2). The queue is one row per playbook in `playbook_refreshes`; each is
handed to a short-lived worker, and the project steward is woken when the
reviewed pull request is ready. The queue and its guardrails are described
under "A lagging playbook is refreshed" above.

All of it must finish before 03:00, when bb-gate's quiet window restarts
servers to apply staged updates and would kill a running turn.

### The shadow assessment (BB-293)

BB-291's direction is one assessment per binding: the merge gate, the worker
state and the wait liveness answered in one place instead of by the several
predicates that disagree today. This step adds only the derivation and the
evidence it is safe, in shadow:

- `assessment.ts` is pure. `assess` reads the rows a reconcile already has
  in hand — no extra GitHub or Linear call — and derives the gate (with the
decide-list mark and the recorded project approvals the `approvals.ts` path
omits), the worker state (an explicit `parked`, distinct from `running`) and
the liveness (wake source, idle, stall from the observable rows, not the
stored `noWakeSource` flag, which only a reconcile writes, for every binding
kind, an ops binding included (BB-375). BB-333 made the stored typed `wait`
the source of liveness, judged by its kind; BB-389 made it additive: a live
structured source is never overridden by a non-live wait, and a parked worker
is itself a source. `compare`
runs the predicates the assessment will replace and returns every
disagreement.
- `reconcile.ts` calls it on every binding inside a try/catch that can never
  change the reconcile's own result, stores the latest assessment per binding
  in `assessments`, and logs each distinct divergence to
  `assessment_divergences` (one row per binding/surface/old/new, with a first
  and last seen time and a count). The log is bounded by an age and a row
  count, pruned on each reconcile.
- `bb stewards divergences [--binding] [--surface] [--json]` prints the log,
  read-only. Nothing reads the assessment to decide or render anything: a
  consumer is added only after the comparison has run clean in production for
  several days. The log's `inputs` hold only ids, shas, states and timestamps.
- **The `compose.reasons` surface (BB-415, C8).** Each source contributes the
  reasons it has for not acting, from rows `assess()` already reads. The
  github contributor derives the per-pull declines it can see in the snapshot,
  the gate and the binding's merge hold (`gate-not-met`, `pull-draft`,
  `pull-closed`, `pull-foreign-owner`, `merge-held`); the local contributor the
  binding's hold (`deferred`); the linear contributor none. `stay-ended`,
  `ending-in-progress` and `follow-through-ran-out` are recorded on looks that
  return before the assessment, so no compared look reaches their branches;
  they cannot be compared under no-added-reads and stay with the recorded
  non-actions. The `reasons` are shadow: the existing `non_actions` writes and
  renders stay the answer. `compare` logs the codes the look itself declined
  against the composed codes, both sorted and both restricted to the codes a
  contributor owns, under `compose.reasons`; the reconcile passes the look's
  declines once it ends, because the per-pull declines run after `assess()`.
  `deferred` yields to the `nothing-to-do` and `worker-busy` declines, which run
  before the reconcile's own defer check. A code whose condition needs a source
  call or a merge race (`base-not-default`, `retarget-needed`, `head-moved`) is
  not derivable from those rows, so it appears as a divergence until a later
  consumer gives it a home; `merge-steward-filed` and `worker-running` are not
  contributor-owned, but the composer yields to them so it never composes a
  `pull-draft` the recorded branch would not have reached. The contribution
  adds no store read and no source call.

### Non-action reasons (BB-335)

Criterion 3 of BB-291: every branch in `syncNeeds` and `reconcileOnce` that
declines to act records why. `non-actions.ts` is the closed table of reason
codes, one short text each, rendered with the day it was recorded. The two
named cases are `binding-ended-closed` (`finishEnding` resolving an ended
binding's open items, no wake queued) and `needs-decline-closed` (`syncNeeds`
withdrawing a spec-approval item the user declined).

- A declining branch calls `decline(b, code, detail)`, which merges the reason
  into the `non_actions` JSON object on the binding's `assessments` row. The
  merge is a single read-free SQLite `json_set` upsert whose `WHERE` skips a
  code already recorded with the same day and text, so a tick that declines the
  same way writes nothing and no reconcile or wake adds a store read. The
  store method is `recordNonAction`; `recordAssessment` writes the same column
  when a reconcile passes reasons with it.
- The reason is joined into every full binding read, so the binding card in
  `app.tsx`, `bb stewards show` and the digest's **Non-actions** section render
  it from the rows they already hold, with no extra read and no extra page
  load. The digest section is built from the same `digestRecords`/`briefing`
  read as every other section.
- A non-action is information only. It is never a need, a button, an open item
  or a Blocked/needs-you count, and it wakes no one; recording it changes no
  branch's decision. `binding-ended-closed` is recorded only when the ending
  actually closed an open item (an ending with nothing open is not a
  non-action); `finishEnding` from a `gone` or `unconfigured` entity that closes
  nothing is therefore silent, as it always was.

## 7. The ready gate

No ticket reaches implementation until it is fully specified, and no
substantial ticket until it is approved.

```yaml
ready:
  checklist:
    - Problem and desired outcome are stated
    - Acceptance criteria are testable
    - Affected repos are named
    - Out of scope is stated
  substantial:            # any one makes approval required
    - more than one repo
    - schema or data migration
    - public API or contract change
    - estimate >= 3
  approval: project       # or user, or { state: Approved }
```

- **Specifying is done in comments.** In a `spec` stage the steward checks the
  ticket against the checklist. What it can work out — acceptance criteria,
  affected repos, a plan — it posts as signed **spec comments**. What it
  cannot, it asks through a `decision` escalation. It does not rewrite the
  description.
- **Approval.** A substantial ticket waits. By default the project steward
  approves it, judging the spec against the project's guidance, through
  `steward_update`. With `approval: user` you approve in the steward's thread,
  and the steward records it quoting your words. With a Linear signal, the
  steward waits for it.
- **The plugin asks for it.** Whenever the checklist is met, the ticket is
  substantial (or not yet judged) and the current spec has no approval, the
  plugin files an `approval` escalation with the approver — the project
  steward, or you with `approval: user` — after the steward's report or on
  the next look, and closes it when the gate passes or stops needing it.
  The gate does not depend on the steward remembering to escalate: on
  HUB-196 a steward posted a new spec and said only in its status that it
  waited on the project steward, which nothing delivers. Approving
  resolves the request; declining it (guidance + resolve) is remembered
  against the spec, which is not asked about again until it changes.
- **The approval is pinned to the spec.** It is stored with a hash of the
  description and the spec comments it was given against. The mechanical tier
  flags any change after approval; the steward judges whether it is material,
  and if so voids the approval and asks again.
- **Scope changes edit the description.** When the scope changes, the steward
  raises a `scope` escalation. Once it is decided, the steward updates the
  description to the new scope, signed, and posts a comment saying what changed
  and why. A description edit always voids the approval.
- **Out-of-order moves.** If someone moves the ticket into a `build` stage
  before the gate passes, the steward starts no workers and escalates.
- **Breaking down.** While specifying, the steward may file sub-issues with a
  parent and decide which to promote (§8).

## 8. Sub-issues

- **Handled in place (default).** Sub-issues are part of the parent's snapshot.
  The parent's workers do the work and the parent moves their states. Suits
  sub-issues that are slices of one plan.
- **Promoted.** A sub-issue labelled `bb-managed` — by the parent steward or by
  you — gets its own ticket steward, attached under its nearest managed
  ancestor, with its own ready gate. Suits sub-issues that need their own spec,
  approval or several pull requests.
- The playbook's `promote` field says when to promote.
- A child steward's escalations go to its parent steward first. Its status
  changes are actionable for the parent, and its resources count toward the
  parent's.

## 9. Reviews

Every non-draft pull request a teammate opens in one of the project's repos
gets a review steward.

- **Rounds.** For each round the review steward starts a review worker on the
  pull request head with fresh context and the playbook's review instructions.
  The worker returns findings; the steward posts them as your review, signed.
  A reviewer thread is archived once its round is consumed — the worker's
  next turn ends, or a newer round reviewer is spawned for the same worker —
  so six rounds do not leave six rows in the sidebar (§5).
- **Later rounds** — new pushes after your review, or a re-request — cover only
  what changed since your last review.
- **Reviews post without asking, approvals included.** The review steward
  requests changes for blocking findings, comments otherwise, and approves
  when nothing blocking is left. Every round opens with a `bb-review` marker
  naming the lane, so the plugin's gate files the owner's Approve item when
  the change is owner-reviewed — then the review steward comments rather
  than approves. On a teammate's pull request the owner's approval is their
  last step and the author merges, so the plugin files no Merge item; a
  playbook that sets `owner-merges: true` files one anyway (BB-170). It posts
  with `gh pr review`, signed. This makes an approval as you an agent's call;
  a project that wants branch protection to mean a person looked removes
  `approve` from the review playbook's `may` list and has the steward
  escalate instead.
- **A substantial pull request needs a product ack (BB-207).** The reviewer
  judges the diff against the review playbook's `substantial` criteria, never
  the pull request body, and checks for a ticket the pull request references
  with an approved spec. A substantial pull request with no approved spec is
  the owner's, with reason `product`: the review opens with a **Product**
  section and the owner's unsigned approval of it is the gate, a
  project-steward `bb-approval` notwithstanding. A referenced ticket with an
  approved spec is the ack, and a pull request judged not substantial is
  unchanged.
- **Authors to skip**, such as dependency bots, are a playbook field.
- **Cost.** Review stewards default to a small model. The work is in the
  workers, one per round.

## 10. Steering and escalation

### Steering

- **One binding:** say it in its steward's thread. The steward saves it with
  `steward_update`, and every later wake carries it.
- **The project:** say it to the project steward — "focus on auth this week",
  "hold everything touching billing", "use a stronger model on ENG-57". It
  turns that into priority, holds and model overrides on bindings.
- **All work of a kind:** edit the playbook.

### Escalation

An escalation is raised with the turn's `steward_report` and takes:

- a **kind** — `blocked`, `decision`, `scope`, `conflict`, `stuck`;
- **what it needs** — one answerable question;
- **what it will do meanwhile** — wait, continue the unblocked part, or proceed
  with a stated default.

An escalation is a condition on the status record, not a message, and stays
until it is resolved.

**One chain, one record (BB-30).** Every hop is one `escalations` row with
one shape: a machine-read envelope (id, origin thread and binding, the
chain of hops each with its rewording, the route the plugin assigned, the
status, and `meanwhile`), a free-text payload the model reads, and the
human-boundary fields (`resolution`, `choices`, `url`, and a secret's
variable, purpose and destination) the project steward supplies when the
route becomes `user`. `route` is assigned, never chosen: a worker's
`bb stewards escalate` goes to its steward, `steward_report { escalate }`
from a steward goes to the project steward, and only the project steward
reaches the user. Each layer decides from the guidance if it can; it
forwards only what the guidance does not settle, and forwarding to the user
is for the project file's decide list alone. Whoever decides answers the
originating thread directly: the answer is recorded verbatim as guidance on
the originating binding with who decided, the bindings in between get a
quiet note and no turn, and the originating thread is told (a `bb thread
tell` for a worker, a wake for a steward). A hop that names the origin
binding is not noted again: the origin binding's own steward reads the
answer as guidance, and its closure wake already tells it. The `questions`
table is gone,
and the steward-filed `decide`, `configure` and `provide-secret` needs are
escalations; the plugin-filed gate items (`approve-spec`, `approve-pr`,
`merge`) stay as they are.

- **Routing:** nearest managed ancestor, then the project steward. Each level
  decides it from the project's guidance by writing guidance onto the binding
  (`steward_update` with `resolve`) — which clears the condition and wakes the
  steward — or forwards it up with a recommendation.
- **To you only for big decisions.** The project file's `bigDecisions` list
  says what they are: by default scope changes beyond clarification, shared
  API and schema changes, irreversible production changes, new spending, and
  conflicts between people. The project steward forwards such an escalation
  and asks you in its own thread, which thread-briefs then shows as waiting
  on you. Nothing else reaches you.
- **Your answer**, in any of the threads involved, becomes standing guidance.
- **An answer on the entity.** You may answer by editing the ticket,
  commenting, or moving it, rather than in a thread. Then only the steward
  would hear, and the escalation would stay with you. So when the entity
  changes while one of its escalations is with you, the project steward is
  woken with the change, and resolves the escalation or leaves it open.
  The steward's own signed description edit does not count.
- **Waits nobody hears.** A status whose `waitingOn` names the project
  steward or you, with no open escalation, is flagged in `bb stewards list`
  and the project steward's wakes, so the nightly digest shows the drift.
- **Backstop:** a status record that has not advanced within the playbook's
  `stuck` limit gets a `stuck` escalation raised for it.

## 11. Enforcement

`may` lists what a playbook allows a steward to do, and every wake states it.
It is policy, not a wall: nothing checks it. A steward acts with your
credentials and a shell, GitHub writes go through `gh`, and adding checking
write tools would duplicate `gh` for little gain. Irreversible actions rely
on the platforms, such as branch protection. Everything a steward writes is
signed with its thread, so what it did is always visible afterwards. The one
hard stop is the runaway guard (§12).

## 12. The project steward

- **Reads** status records (`bb stewards list`, `bb stewards show`) and your
  focus guidance. Never transcripts; that is what keeps it small however many
  bindings are open.
- **Decides** what stewards escalate, from the project's guidance, and
  approves substantial specs. Writes priority, holds, model overrides and
  decisions onto bindings with `steward_update`, forwards big decisions to
  you, and writes the morning digest as its reply to the nightly wake.
- **Woken** at the end of the nightly pass, by escalations that reach it, and
  by your messages.
- **It decides the owner-reviewed lane (BB-30).** The owner-reviewed
triggers are one list in `stewards/project.json` (`bigDecisions`), each
entry marked `decide: project | user`. The plugin raises an
`approve-decline` escalation to the project steward when the reviewer's
marker puts a pull request in the owner-reviewed lane. The project
steward classifies it into an entry and either records a project-steward
approval for a `project` entry (`steward_update { binding, approve,
entry }`), which posts a signed `bb-approval` marker on the pull request,
keeps its comment id in the store and wakes the worker, or forwards it to
you for a `user` one. Only a marker whose comment id the store recorded
counts, so a hand-typed lookalike never does, and an approval is of the
pull request, so a later head is covered unless the worker added scope.
The reviewer can escalate to you in its `bb-review` marker with
`approver=owner` (BB-192). The escalation is binding: the gate then needs
your unsigned approval and a project-steward `bb-approval` never meets it,
whatever entry matched; `approver=project` leaves the decide list in
charge, a missing or unknown approver is read as `owner` (fail closed), and
the attribute is ignored on a `no-review` marker. The project steward's
`approve` RPC and the approval wake refuse an escalated pull request and
forward it to you, and `bb stewards gate` prints the escalation beside the
decide-list winner. Escalation only goes up: no marker can move a `user`
match down.
A missing entry, an unknown mark, a `user` entry, or a change to the
decide list, `bigDecisions`, `prGate` or the
approval code is always yours, whatever the list says; a signed comment
never satisfies either. `prGate` accepts the project-steward approval for
a `project` entry, and the user's unsigned GitHub approval is unchanged.
- **Questions and asks are escalations.** Whatever the project steward
asks you is an `escalations` row with `route: user` and a `resolution`
(`choice`, `text`, `approve-decline`, `secret`, `done`), not a sentence in
its reply and not a separate table. A row is made when the project
steward asks you itself with `steward_update { ask: { question,
resolution, … } }`, or when it forwards an escalation to you. The page
picks its buttons from `resolution` alone; a `secret` carries the
variable, purpose and destination the requester thread uses. Resolving it
at any layer delivers the answer to the originating thread, records it as
guidance there, and notes the bindings between.
- **The digest is written from the record.** The nightly wake carries a
  section the plugin assembles from its tables: the previous digest with
  its date; what moved since then (open bindings whose status record
  advanced, bindings that ended, questions answered); what waits on you
  (open questions, then open escalations with you that no question covers,
  such as approval requests); and what is stuck or held (open `stuck`
  escalations, bindings on hold). The project steward writes prose and
  priorities on top, and is told the record wins where it disagrees with
  its earlier digest. Only the latest digest is kept.
- **Budget is advisory.** Status records report what each binding uses; the
  project steward keeps the total sensible through priority and holds.
- **Runaway guard.** A hard cap on worker spawns per binding per hour: a
  worker past it is stopped and the steward told. Not a budget.

## 13. Models

```yaml
models:
  steward: claude/claude-sonnet-5-5/medium
  worker: claude/claude-opus-5-5/high
```

- A playbook names the models for its stewards and their workers. The project
  file names the project steward's.
- The project steward (any binding) and a parent steward (its children) can
  override a binding's models with `steward_update`; a steward can override
  its own workers' model. The override is applied with the thread's
  sticky model (`bb thread update --model`), takes effect from the next turn,
  and is stored on the binding so it survives restarts.

## 14. Playbooks

YAML front matter, then one Markdown section per phase holding that phase's
instructions.

```yaml
name: linear-tickets
kind: ticket
source: linear
phases:
  Backlog:     { stage: spec }
  Todo:        { stage: spec }
  In Progress: { stage: build }
  In Review:   { stage: review, stuck: { days: 3 } }
terminal: [Done, Canceled]
ready: { ... }                    # §7
promote: "A sub-issue that needs more than one pull request or its own approval."
may: [comment, edit-description, set-state, set-labels, create-sub-issue, open-pr, request-review, spawn-worker]
models: { ... }                   # §13
requeue-default: 2d
follow-through: 6h                # how long a terminal binding may be kept open (§5)
deployment:                       # where a merge is confirmed live (BB-53); omit and nothing changes
  source: github
  repo: bitcomplete/bb-gate
  environment: production
  carries: "The pinned BB_PLUGINS_REF contains the merge commit."   # the steward's rule
  timeout: 6h
  workflows: [bb-server.yaml, image.yaml]   # a failed run of one wakes the steward (BB-61)
```

- **Phases are the entity's own states**, so the playbook needs no state
  machine. A ticket moved by hand is followed.
- **A copied playbook carries a template stamp (BB-328).** `bb stewards init`
  writes a `template: <name>@<hash>` front-matter line into each playbook it
  copies, where the hash is of the shipped template text, so a project's own
  edits leave it alone. `check` compares the stamp with the current template
  and reports a lag as a `warning:` (never a `problem:`, and never a changed
  exit status): `warning: ops-watch was copied from template <old>; current is
  <new>.` A playbook with no stamp gets one "unknown origin" warning, and a
  stamp naming a template that no longer exists is a warning too.
  `bb stewards template <name>` prints the current shipped text, and an
  unknown name lists the valid names and exits non-zero. A refresh is a
  reviewed change, never a mechanical overwrite; Part 2 queues it.
- **A lagging playbook is refreshed through a reviewed pull request
  (BB-328 Part 2).** When the nightly pass finds a stamped playbook whose
  hash differs from its template's, it queues one refresh per playbook
  (`playbook_refreshes`) and starts a short-lived worker thread with the
  project copy, the current template text and the stamp's template name. The
  worker merges the template into the project copy keeping the project's own
  additions, updates the stamp, and publishes with
  `workspace_publish_guidance`. The plugin reads the published branch, opens
  the pull request on the primary repo, and classifies the diff for the
  body: *purely additive* means only insertions and the front matter
  untouched apart from the stamp, and a change to `models`, `may`, a gate or
  `requeue-default` is never additive; a project rule that contradicts the
  template is never additive either, whatever the line diff looks like. The
  classification is the plugin's read, not the worker's claim; the project
  steward reads the diff in the `## Playbooks to refresh` block and decides
  with `steward_update { refreshAction: { id, action } }` — `merge` for a
  purely additive, project-lane change, `forward` to file the owner's Review
  PR/Drop item, `drop` to close it and decline. `merge` is refused unless the
  decide list places the playbook `project` and the stored classification is
  `additive`, so a removal, a rewrite or a contradiction can only go to the
  owner; it also refuses a branch pushed after it was classified, so only the
  head the plugin read can be merged. The owner's Drop on the page closes the
  pull request and declines it. The guardrails are the row's:
  at most one refresh is open per playbook, a declined or failed refresh is
  not retried until the template changes again, and the stamp is updated only
  by the merged pull request — which is what stops the playbook being queued.
  A server on an image that predates the stamp key runs no queue at all and
  leaves the playbook alone until it restarts.
- **A phase may be keyed on a label too (BB-248).** A `label:<name>` key in
  `phases` matches a present label on the entity, ignoring case, and wins over
  the state-keyed phase; with no matching label the state decides as before.
  A `label:` phase is entered by adding the label and leaving the workflow
  state where it is, on both sources; `set-state` still covers moving a Linear
  state and swapping GitHub status labels. github-watcher's synthesised
  `status:*` state is unchanged, so a GitHub playbook may key on either form
  and one playbook can carry both sources' keys. `bb stewards check` warns
  when a `label:` key names a label the Linear team or GitHub repo does not
  have, and does not report it as a missing workflow state.
- **`deployment` is where a merge is confirmed live (BB-53).** It names the
  source (`github`), the target repo and environment, the rule the steward
  applies to decide whether a deployment carries a merge, and the timeout. A
  merged pull request is recorded as awaiting deployment, the github plugin
  leases the repo as a `deployment_repo`, and a `deployment` doorbell wakes
  the binding with the deployment and the rule. The plugin never evaluates the
  rule: the steward reports the verdict, and the ticket closes with one
  comment once every pull request is merged and deployed. A failure/error
  deployment or a timeout wakes the steward with the run URL. No `deployment`
  is exactly today's behaviour.
- **`deployment.workflows` names the builds that must not fail while a merge
  waits (BB-61).** Each entry is matched, ignoring case, against a
  `workflow_run` doorbell's file path, basename or name. A run of a named
  workflow that ends in failure, cancellation or timeout wakes every binding
  on that repo still awaiting a deployment, once per run id and attempt, with
  the run's URL, conclusion and head sha and the open watches; the watch's
  state is not moved, and the steward applies its playbook as for a timeout.
  The plugin assumes nothing about images, tags or pins and never matches the
  run's `sha`, which is usually the deploying repository's commit. Empty, or
  absent, wakes nobody: no `workflows` is exactly today's behaviour.
- **A deployment that predates its watch is read, not waited for (BB-59).**
  A doorbell can be missed, most obviously across the server restart every
  `bb-plugins` merge causes, and a deployment that landed before the watch was
  recorded never rings. So when a `merged` watch is first recorded, and on
  every sweep for a watch still in `merged` or `deploying`, the plugin reads
  the target repo's recent deployments for the playbook's environment through
  the github plugin's source contract (`sourceDeployments`, never `gh` in the
  server). The newest one is applied exactly as a doorbell would be: a success
  moves the watch to `deploying` with its id, ref, sha and URL and wakes the
  steward with the playbook's rule; a failure or error gives the failure wake.
  A read that repeats what a watch already recorded is not news, so the sweep
  does not re-wake for the same deployment. No deployments leaves the deadline
  and the timeout path untouched. The plugin still never evaluates `carries`.
- **Stages** — `spec`, `build`, `review` — are what the plugin acts on (the
  ready gate blocks `build`). State names are what a person sees.
- **`owner-merges` keeps the owner's Merge item on a teammate's pull request
  (BB-170).** Off by default: the owner's approval is their last step and the
  pull request's author merges. Set it on the review playbook for a project
  that wants the owner to press Merge anyway. The owner's own agent pull
  requests and the dependency watch's bot pull requests always file it.
- **Validation.** Phases must be workflow states of every listed team, labels
  must exist. A playbook that fails is reported by `bb stewards check` and in
  the project steward's digest, and bindings keep running under the last good
  version.

## 15. Organization

- Stewards are children of their parent steward, or of the project steward
  when they have none, with parent notifications off (§4), so bb's thread tree
  nests each under its parent. bb does not re-parent a live thread when its
  parent ends: a child spawned under an initiative that later ends stays under it
  visually, even though the binding's `parentBindingId` moved up (`endBinding`).
  The sidebar's own list (§21) derives the same nesting from each binding's
  `parentKey`, one level deep, so the two views agree. Who reports to whom is in
  the bindings. Grouping in the sidebar is bb's: the project organization
  groups a project's threads by itself, and the stewards thread list (§21)
  groups by binding. The plugin makes no sidebar sections and pins nothing.
  (Until BB-39's successor removed it, each stewarded project got a section
  of its own, named after the project, that every steward, worker and
  reviewer was filed into; `project_stewards.section_id` and
  `placed_threads` are what that left in the store, unused.)
- Stewards, the project steward included, are kept out of thread-briefs
  entirely (`threadBriefs: false`): no summary, no stored brief, no status
  section, no ring, no auto-archive. One idle between wakes would read done,
  and a summary would be a model call per idle. Workers and reviewers are
  tagged the same way by the `thread.created` handler. The project steward is titled
  "<project name> project steward".
- Workers are children of their steward, owned by it through
  `--lifecycle-owner-thread` and started with `bb thread spawn --project …
  --parent-self --parent-notifications off --lifecycle-owner-thread
  "$BB_THREAD_ID" …`; the plugin recognizes them by
  that owner or their parent, and a worker an older steward left with only the
  owner is still recognized. A reviewer is started from its worker with that
  worker as lifecycle owner and no parent (BB-323), because bb core refuses a
  child for an active Pi parent; the plugin recognizes it by that owner or its
  parent. `parentNotifications: off` keeps a worker's
  finish from waking the steward: its final message arrives in the next wake,
  which lists finished workers. The worker nests under its steward's row,
  because bb's list trees by parent thread. A finished worker's thread is archived once the reconcile that
  consumed its report has woken the steward, and a reviewer once its round is
  consumed, so a long-running binding does not leave its finished rows loose
  (§5). The plugin only ever archives a steward, worker or reviewer, never
  deletes one: deleting a parent thread deletes every descendant, archived
  ones included (get-bb/bb#6129), so deleting the project steward row by hand
  would take every steward, worker and reviewer under it.
- **A deleted project is purged.** `bb project delete` tombstones every
  thread in the project with a `thread.deleted` each, which the handler
  turns into an ended binding, and the project leaves `projects.list` at
  once (bb filters soft-deleted projects out). The sweep reads the list
  once, and for every project the store knows that is not in it, ends the
  open bindings that had no thread yet (adopted but never woken, ops
  targets), then `purgeProject` deletes its bindings and everything keyed
  by them, its lessons, citations and project-steward row, and the cached
  configuration and kv "last good" copies go with it, so the next interest
  push drops its leases. Purging rather than keeping ended rows is forced by
  the lookup: `byEntity` is global and oldest-first and `maybeAdopt` treats
  any binding as a claim, so a dead project's rows would keep a successor
  project from ever adopting the same tickets. A failed list read throws
  before the step, so a transient error purges nothing; and a project the
  plugin was asleep for when it was deleted is caught the same way on the
  next sweep.
- Whether a steward is waiting on you, waiting on someone else, or done is
  thread-briefs' judgment from its transcript. A steward waiting on someone
  else is left in the sidebar, not archived and not hidden (BB-93): it stays
  addressable, and its finished workers and their reviewers stay visible with
  it. The unread dot is cleared after a report that needs nobody. Ended
  bindings are archived by this plugin, not by thread-briefs.

## 16. Architecture

### `plugins/stewards`

- **Configuration:** the project file and playbooks through multi-repo, and
  validation.
- **Store:** bindings, status records, escalations, workers.
- **Reconciler:** mechanical tier, debounce, nightly pass, `requeueAfter`
  timers, escalation routing.
- **Threads:** spawning stewards, recognizing workers, building wake messages.
- **Agent tools:** `steward_report` and `steward_update` (which also
  records and completes lessons, §20).
- **CLI:** `bb stewards init | check | template | list | show | needs | done | detach | pass | digest | lessons | drop-lesson`.
- **UI:** the Stewards page, a nav panel (BB-85): `board/<project>` is the
  project view — the project name and project-steward link, **Waiting on you**
  (the needs-you items with no open binding: project-level questions and items
  whose binding ended), one line counting what the sidebar holds, the latest
  digest with its date and the collapsed lessons block. `board/<project>/<key>`
  is one effort's detail view, opened from its sidebar row: the sidebar's
  two-line effort row (§21) one size up with a crumb back, **Needs you** with
  the page's full controls, **Status** (summary, `Next: … (actor)`, the
  blocked / on hold / stuck lines and the meta line), **Threads** (the steward,
  the workers and the pull request) and the lessons the effort wrote. An ended
  effort shows the key, title, how it ended and the archived thread; an unknown
  key says so. The page has no sidebar of its own: it publishes the project and
  effort its path names through the module-level store in
  [board-route.ts](board-route.ts) (BB-94), and the sidebar thread list follows
  it, so the list is not remounted when the page opens.
  Settings → Plugins → Stewards keeps each project's configuration and health.

### Changes to linear and github

- **A source contract**, in a contract file the three plugins share:
  `snapshot`, `validate`, `adoptable` (labelled tickets and open pull requests,
  for the nightly backstop), `setInterest`, and stewards' `ring`.
- **Leases and rings.** The hooks clients hold `team` and `repo` leases for
  the units stewards asks for, plus an issue lease for every bound entity, and
  forward rings to stewards over cross-plugin RPC. Existing `linear_watch_issue` and
  `github_watch` are unchanged.
- **linear:** description editing on `linear_update_issue`, which today changes
  state, assignee, labels and priority only.
- **github:** no new tools. Every GitHub write goes through `gh`, signed by
  the steward.

### Change to multi-repo

The cross-plugin RPC contract in §3, plus `mergeGuidance`: the narrow
fast-forward of the canonical `.bb` to a thread's published guidance branch
for a `.bb` definition. Since BB-108 a lesson lands as a pull request on
the primary repo and stewards no longer calls `mergeGuidance`; `pushGuidance`
(`workspace_publish_guidance`) is still the branch push. Only the stewards
plugin may call `mergeGuidance`.

### bb-gate

The three edits to `docker/bb-server/Dockerfile` for a new plugin directory —
the sparse checkout line, the `mv` line, `BB_PLUGIN_DIRS` — before the first
image that should carry it. No hooks change: `team` and `repo` leases exist.

### .bb

A `stewards/` directory with the project file and the default playbooks, and a
note in `AGENTS.md`.

## 17. Build order

Whichever repo is consumed lands first: multi-repo's RPC and the source
plugins' contract before stewards uses them, bb-plugins before bb-gate.

1. **Linear ticket stewards.** Project file and playbooks through multi-repo,
   label adoption, bindings, mechanical tier, snapshot, status records,
   standing guidance, the ready gate, terminal, reopen and detach.
2. **Pull requests, workers, sub-issues.** Linked pull requests in snapshots,
   workers, model overrides, the runaway guard, promotion and
   parent routing, labelled pull requests.
3. **Project steward.** Escalation routing and decisions, big decisions to
   you, priority and holds, the nightly pass, the morning digest.
4. **Reviews.** Review bindings, review workers.
5. **Board.** Built: the Stewards page, the question record (§12), and the
   digest assembled from records.
6. **Ops.** Built in this plugin (§18), with kubectl on the developer's
   machine; nothing changes in bb-gate or devbox.

## 18. Ops stewards

Every other kind manages work that already exists as a ticket or a pull
request. Nothing watched production, so operational problems were noticed by
a person or not at all. An `ops` binding watches a **target** and turns what
goes wrong there into Linear tickets for the project steward to adopt.

```jsonc
"ops": {
  "targets": [
    { "kind": "k8s-namespace", "name": "bb-gate-production" },
    { "kind": "sentry-project", "org": "acme", "project": "web" }
  ],
  "team": "BB",                 // where tickets are filed; the first linear.teams entry when left out
  "autoAdopt": ["urgent"]       // priorities labelled when filed, without asking; empty by default
}
```

- **The entity is the target.** One binding per target, keyed
  `k8s-namespace/<name>` or `sentry-project/<org>/<project>`, with the
  source `ops`: there is no source plugin behind it, and
  `source-contract.ts` does not change. It has no phases
  keyed on entity state and no terminal state. It lives while the project
  file lists its target: taken out, the binding ends (`unconfigured`) and
  its thread is archived; put back, the same binding and thread resume.
  `bb stewards detach` ends it until the target is taken out and put back,
  as a ticket stays detached until its label is. It reports to the project
  steward and has no workers. In the sidebar it sits under **Monitors**,
  a quiet row with its last wake; a `watch` stage only survives in the board
  RPC for the CLI. In `bb stewards list` it shows when it last looked and how
  many problems are failing.
- **The plugin looks with kubectl, as the developer; the steward judges.**
  There is no cluster identity of the plugin's own. The project's machine
  — the developer's, a tailnet node, where the steward's turns run too —
  has `kubectl`, which reaches the cluster through the developer's
  kubeconfig (for bc-prod, the Tailscale API proxy) as them. The plugin's
  server is elsewhere, so it asks the machine to run kubectl through its
  host entry (`host.ts`, one method, `opsKubectl`), and reads with it
  (`kubectl.ts`): pods, Warning events, Deployments, and the last log lines
  of a failing container, with obvious credentials redacted. `ops.context`
  names the kubeconfig context; the machine's current one otherwise. A look
  happens at every sweep and requeue. It is the ops binding's snapshot
  (`bindings.ops_look`), and the wake carries it.
- **Fingerprints.** A problem is named by its target, its workload (a
  Deployment's pods share it whatever their generated names, so a rollout
  or a second replica is the same problem), its container, and an error
  signature from the container's status: `CrashLoopBackOff:<last reason>:<exit
  code>`, `ImagePullBackOff`, `Restarted:OOMKilled:137`, `Failed:Evicted`,
  `Unschedulable`, `NotReady` (a running pod unready for ten minutes). Log
  text is evidence, never part of the name: it changes on every line.
- **The fingerprint map** (`ops_fingerprints`) holds, per project, each
  fingerprint ever seen and the Linear ticket it is tracked under. The
  steward reports what it did in `steward_report { opsTickets: [{
  fingerprint, ticket, did: filed | commented | reopened }] }`, and the
  plugin records it. Each look classifies its findings against the map, and
  reads each ticket's state through linear's `sourceSnapshot`:
  - **new** — no ticket. Worth a turn at once.
  - **recurring** — its ticket is open, or cannot be read (a comment on a
    closed ticket does less harm than a duplicate). Worth a turn at the
    requeue, so a crash loop is one comment per `requeue-default`, and
    never a second ticket.
  - **returned** — its ticket was Done or Canceled and the problem is back.
    Worth a turn at once. The playbook's `## Returned` section decides
    between reopening and filing anew; the default comments on a ticket
    closed within two weeks and escalates a reopen, and otherwise files a new
    ticket linking the old one.
  Every `requeue-default` the steward takes a turn whatever the look
  found; a healthy one is cheap, a wake that says "all healthy" and a
  report with actor `other`, which leaves the thread visible until the next
  look. A sweep's look between requeues wakes it only for a new or
  returned problem.
- **Triage is the project steward's.** The steward files one ticket per new
  problem — pod, since when, the evidence, a diagnosis, a priority, and the
  fingerprint on a line of its own — and raises one `decision` escalation
  for the tickets of the turn ("Filed BB-N (high): …. Recommend adopting.").
  The project steward adopts by adding the label and moving the ticket to
  Todo, the ordinary path, and the team lease brings a ticket steward; or
  declines with a reason. `ops.autoAdopt` names priorities the ops steward
  labels itself when filing, without escalating.
- **Read-only is a convention, not a wall.** There is no separate
  identity: the plugin assumes kubectl read access is available on the
  machine, and uses whatever credential is there. **That ambient
  credential may be broader than read** — a developer's usually can
  delete, exec and patch — **and the verb allowlist is the plugin's only
  guard.** Every kubectl call the plugin makes passes one function,
  `kubectlRefusal`, checked by the server before it asks and by the host
  entry before it runs: only `get`, `describe`, `logs` and `auth can-i`,
  and no flag that swaps the kubeconfig, credentials or identity. The playbook's `may` list says the same for the
  steward's own kubectl (`kubectl get`, `describe`, `logs`, `auth can-i`,
  then filing, commenting and escalating), and like every `may` list it is
  advisory (§11): nothing stops the steward's shell. A real wall, such as a
  read-only identity for kubectl, would slot in behind that one function.
- **`bb stewards check`** validates `ops` (namespace names, Sentry slugs,
  duplicates, that the team is one of `linear.teams`), then runs kubectl
  on the project's machine for each namespace: `get` its pods, events and
  deployments, and `auth can-i` for its logs. A target kubectl cannot
  reach — no kubectl, the machine not on the tailnet as the developer, no
  kubeconfig or context for the cluster, pods forbidden — is a problem,
  "cannot read the target". Writes the identity holds there are said, not
  counted as a problem: they are expected of a developer. For each Sentry
  project it reads the project with the plugin's token (no token, or a
  refusal, is a problem) and says how doorbells arrive: the bb-gate-hooks
  stream's state, or that there is no service here.
- **When kubectl cannot read the target**, the binding is made but its
  steward is not spawned or woken; `bb stewards list` shows `cannot read
  the target`, and the first look that succeeds wakes it.

### Sentry projects

A `sentry-project` target is the push source the k8s look lacks: an error
that does not crash a pod is still an issue in Sentry, and Sentry knows of
it the moment it happens. The target runs the same `ops-watch` playbook
and the same fingerprint map; what differs is how the plugin looks and
what a wake carries.

- **The credential is the plugin's, a secret setting.** `sentryToken` on
  the stewards plugin holds a Sentry *user auth token* with `project:read`,
  `event:read` and `event:write`, entered by the user in the plugin's
  settings and never pasted into a thread; `sentryApiUrl` points at a
  self-hosted Sentry. The
  ticket's decision: no `sentry` plugin, because the source contract has no
  use for one and a new plugin would mean the three plugin lists in the
  `bb-server` Dockerfile. The steward's thread holds no token: it diagnoses
  from the wake's evidence and the code in its workspace. **Until a token
  is set, the look fails with "no Sentry token is configured"; that one
  failure wakes the steward**, which files the `provide-secret` need naming
  the setting (variable `SENTRY_TOKEN`, setting `sentryToken`, the Sentry
  auth-tokens page, the scopes) and does nothing else; later looks are quiet
  until the token appears. Any other read failure (403, a wrong URL) is logged and shown by
  `bb stewards check`, and wakes nobody, as a namespace kubectl cannot read
  does not.
- **Doorbells come from bb-gate-hooks directly** (`hooks-client.ts`, a copy
  of github-watcher's without the GitHub parts), since there is no source
  plugin to lease through. The plugin holds one stream for the `sentry`
  source, opened once a project lists a Sentry target, and leases a
  `project` per target, sent as `org/slug` and leased under the slug that
  doorbells carry as their unit, plus an `issue` per issue in the
  fingerprint map that has a ticket and was seen within thirty days, so a
  resolved ticket's issue still rings when it regresses. Every lease is
  proven with the token; without one nothing is leased, and bb-gate-hooks
  refusing the token is said once per token. A doorbell names an issue id
  and, usually, the project slug: every open Sentry binding whose target is
  that slug, or whose fingerprint map holds that id, notes the id as *rung*
  and looks (bb-gate/docs/hooks.md, "Sentry"). The loop's sweeps (on
  connect, after a failed or late renewal, every ten minutes, and every two
  minutes while the stream is down) have every Sentry binding look for
  itself, and the plugin's own sweep and requeue do the same, so **the
  periodic look is the backstop**: with bb-gate-hooks down, a new issue is
  seen at the next look.
- **The look** reads the project's unresolved issues, newest activity
  first (fifty), and each rung id the list does not carry. The sightings
  are the issues *first seen* since the last look, *regressed* or
  escalating in Sentry and active since, *rung* by a doorbell, and *known*
  (in the fingerprint map) and still firing since; an issue Sentry has
  resolved is never one, even when rung. Twenty at most, regressions
  first. For the first five the latest event is read for its stack trace.
  The rest of the unresolved list is shown for context, ten lines.
- **The fingerprint is the Sentry issue id**: it is what the doorbell
  carries, what the API is keyed on, and stable across events, so one
  issue is one ticket however often it fires. The map's summary is
  `WEB-12: <title> (<culprit>)`.
- **The wake** (`formatSentryWake`) carries, per finding, the short id,
  title, level, culprit, permalink, event and user counts, first and last
  seen, Sentry's substatus, why it is in the look, and the latest event's
  stack trace — each exception as a header, frames innermost last, in-app
  frames marked `*` with their source line — all redacted by the same rule
  as the kubectl look's log lines (`redactLine`): a bearer token or an
  `api_key=` in an error message does not reach a ticket.
- **What wakes the steward** (`sentryChanges`): a new issue, one back after
  its ticket was resolved, and one Sentry marks regressed under an open
  ticket, at once; a doorbell for an issue under an open ticket only when
  the steward has not filed or commented within a `requeue-default`, so a
  noisy issue is one comment per interval, not one per event (the
  playbook's "a second event on the same Sentry issue is a comment, never a
  second ticket"); and the requeue, as for every ops binding. A known issue
  seen again, and one no longer seen, are noted quietly.
- **The plugin writes exactly one thing in Sentry.** With
  `ops.sentry.resolveOnDone` on (it defaults off, so a project opts in),
  the look resolves a mapped issue whose ticket is in a completed state
  (Done) while Sentry still shows the issue unresolved, with one
  `PUT /api/0/issues/<id>/` carrying `{ "status": "resolved" }` and one
  quiet note in the look ("Resolved WEB-12 in Sentry: BB-N is Done").
  Canceled tickets (won't fix), open tickets and issues Sentry has already
  resolved are left alone; no last-seen or deploy-timing guard is added,
  since Sentry's own regression detection reopens the issue if it fires
  again, and the existing Returned path handles that. The write needs the
  token's `event:write` scope: a 403 is one note per look naming the
  missing scope, and the look skips the rest of its resolves and otherwise
  completes. Assigning or commenting on a Sentry issue is not in the `may`
  list, and the token's scopes are the wall.

## 18. Needs you items and one-click actions

Everything a person had to do on a ticket used to exist only as prose,
repeated across Linear comments, the project steward's digest and the stewards'
replies. A **needs** record makes it structured: one row per thing the user
must do, with a link, one line of what, steps, and a close rule. Under
BB-30 the steward-filed asks (`decide`, `configure`, `provide-secret`) are
the one `escalations` record with `route: user` and a `resolution`; the
plugin-filed gate items (`approve-spec`, `approve-pr`, `merge`) stay as
needs. Both appear on the effort's detail view under **Needs you**, attached
to its binding by its entity key (or, with no open binding, in the project
view's **Waiting on you**), in the digest, and by `bb stewards needs` and
`bb stewards show`. The detail's needs-you item keeps the page's full controls
— the free-text answer box, the rationale box, the fixed-choice buttons and
**Other…**, the secret form and the `approve-spec` note — where the sidebar's
inline block carries only the one-click actions. A `route: user`
escalation is rendered from its `resolution` alone: `choice` (one button
per label), `text` (the answer box), `approve-decline`, `secret` (the
requester thread and bb's secure form) or `done`.

| kind | filed by | link | done when | one-click action |
| -- | -- | -- | -- | -- |
| `approve-spec` | plugin, when the ready gate waits and the playbook's approver is `user`, or when the project steward forwards an `approval` escalation to the user | the ticket | gate approval recorded | **Approve** / **Decline** (with an optional note); Approve records the approval on the gate, as BB-13 does from any surface |
| `approve-pr` | plugin, when a `user`-marked owner-reviewed pull request is forwarded to the user, or the project steward's approval is not the gate's | the pull request | owner approval seen in the snapshot | **Approve**: on a teammate's pull request posts an unsigned APPROVED review; on the owner's own (an agent PR) posts the unsigned comment "Approved <sha> from the Stewards page". **Decline** posts a CHANGES_REQUESTED review on a teammate's pull request (a comment when there is no note) and does not ask the same round again |
| `merge` | plugin, when the lane gate is met, no worker is running and the pull request is the owner's own or a dependency bot's (a teammate's pull request files none unless its playbook sets `owner-merges: true`), or by a steward whose worker reported a refused merge | the pull request | the pull request merged | **Merge**: the server re-checks the gate itself, squash-merges through the server's `gh` login, posts the "Merged: …" comment, and wakes the steward |
| `decide` | project steward (today's forwarded question) | the entity | answered | **Answer** (the text box), or one button per `choices` label and **Other…** |
| `provide-secret` | steward, with the variable name and purpose, and either the `writeEnv` dotenv path (or `worker`) or the `setting` of one of the plugin's secret settings | the dotenv, or the stewards secret setting | the requester's `bb secret request` (and `bb stewards secret import` for a setting) completes | **Provide**: the server spawns a fixed-prompt requester thread, opens bb's secure form in its first turn, and navigates to it on both the page and the sidebar; **Done** is the manual escape hatch |
| `configure` | steward, for a step outside the repos (install an app, grant a permission, enable an event, set a setting) | the external page where it happens | the user presses Done, or the steward observes it done | **Done** (with an optional note, saved as guidance) |

The rules that hold:

- **One gate function.** `prGate` in `reconcile.ts` is the build-tickets lane
  gate: the reviewer's latest marker has verdict `approved`,
  every check has passed, and, in the owner-reviewed lane, the owner has
  approved — an unsigned approving comment or an APPROVED review by the
  connected user, or, for an entry the decide list marks `project`, the
  `bb-approval` marker the project steward posted, whose comment id the
  store records (BB-30, BB-77); a signed comment is a thread's, never the
  owner's. An unknown
  lane is owner-reviewed, not no-review. Any comment whose first line opens
  a `bb-review` marker is a round, however it is spelled: a marker missing
  `verdict=` reads its verdict from a bare word (`changes-requested`) or as
  `unreadable`, and one missing `lane=` is the owner's, so a malformed later
  round closes the gate rather than leaving an earlier `approved` as the
  latest word (bb-plugins#88 asked the owner to approve a head the reviewer
  had just rejected that way). The merge
  button, the item the plugin files and the wake's "Lane gate" line all read
  it, so a steward is told whether a pull request's gate is met in the same
  words the button acts on.
- **The buttons run on the server as the connected user, unsigned**, so they
  count as human actions. Approve-PR is a real APPROVED review on a
  teammate's pull request and a comment on the owner's own (GitHub refuses a
  self-review); Merge uses the server's `gh` token through the GitHub API.
  The server never signs one with a thread id.
- **A button is offered only while the server can verify its preconditions.**
  `syncNeeds` recomputes the plugin's items on every look and closes the ones
  whose condition no longer holds; the page marks one whose condition has moved
  since as not actionable and says why ("reviewer round 3 pending", "a worker
  is still running"). The merge action re-checks `prGate` against a fresh
  snapshot before it merges.
- **A `provide-secret` item's import is bound to its requester.** Provide
  spawns a fixed-prompt requester thread on the binding's machine with its
  worker model and records the thread id against the need; the need stays open
  until the requester finishes. `bb stewards secret import` accepts only that
  thread, only while the need is open, and only for the need's own `setting`; a
  non-secret setting, another thread, another setting, a file on another host,
  and any import after the need closes are refused. The limit rests on
  `ctx.threadId`, the thread id the CLI client posts (the same assumption
  `bb stewards init` makes about "the thread's" machine): a shell could spoof
  it, so the import is also confined to a setting the plugin itself declared
  `secret: true`, and the value is never readable back through the plugin. The
  value never appears in argv, logs, messages or output.
- **Every action wakes the steward with the item's closure** under "What
  changed", and the wake lists the binding's open items and says not to ask the
  user about them in prose. Closing an item from the page or with
  `bb stewards done <id>` does the same.
- **Fixed choices.** A `decide` item filed with `steward_report { needs }`
  may carry `choices`, two to six short labels kept in the item's `data`; a
  `steward_report { escalate }` may carry the same, kept on the escalation
  and copied onto the question when the project steward forwards it. The page
  shows one button per choice, a note field and **Other…** (which reveals the
  text box with **Answer**); a `decide` item or question without choices
  shows the text box and **Answer**, never **Done** (`configure` keeps
  **Done**, since its "what" names the step being confirmed). The free-text
  **Answer** requires text: the page disables it while the box is empty, and
  the sidebar opens the effort's detail view instead of closing the item
  empty. Pressing a
  choice closes with `Chose: <label>` plus the note, saves the choice (and
  note) as guidance on the binding, and wakes the steward with "The user
  chose <label> for <what>" under What changed. A forwarded escalation
  answered by a choice resolves with the choice as its guidance, exactly as
  `steward_update { guidance, resolve }` records it. `bb stewards done <id>
  --choice <label> [--note …]` does the same from a thread and refuses a
  label not among the item's choices. The CLI, the digest and every wake list
  the choices after the item.
- **A forwarded approval is a need.** When the project steward forwards an
  `approval` escalation to the user, the plugin files an `approve-spec` need
  on the binding and keeps the escalation open, linked to it
  (`data.escalationId`), instead of a free-text question: the binding is
  waiting on the user's approval exactly as `approval: user` would be. The
  page's Approve and Decline, and `bb stewards done` for Approve, record the
  gate verdict and resolve the open `approval` escalations in the same step,
  so the project steward is not left holding the request. A forwarded
  `decision` escalation stays a question; with `choices`, it is answered by a
  button per label, and a choice is recorded as guidance.
- **Dedupe.** A need is keyed by (binding, kind, url) while open: a steward
  that re-reports updates the wording rather than adding a row. The store
  enforces it with a partial unique index.
- **`waitingOn` stays for third parties.** A `steward_report` whose
  `waitingOn` names the user, the owner or a human with no open needs item is
  refused and told to file one, so the ask reaches the page instead of only
  the prose. The wait is a plain line on the card, not a block: blocked is
  only an open `stuck` escalation, a failed wake, a no-wake-source wait or a
  needs item (BB-109, BB-348).

## 19. Dependency stewards

Nothing kept dependencies current: a vulnerable or stale package was
noticed by a person reading a build log, or not at all. GitHub does the
scanning, and the stewards turn its findings into tickets. Two kinds of
binding do it.

```jsonc
"deps": {
  "sla":       { "critical": "asap", "high": "1d", "medium": "7d", "low": "30d" },
  "autoAdopt": ["critical", "high"],
  "batch":     { "medium": "7d", "low": "30d" }
}
```

- **Dependabot alerts are an `ops` target kind**, `{ "kind": "dependabot",
  "repo": "owner/repo" }`. The default is every repo in `repos.json` not in
  `github.exclude`; the project file may list explicit targets instead. The
  binding's key is `dependabot/owner/repo`, it runs the `deps-alerts`
  playbook, and it is woken by the `dependabot_alert` doorbell rather than a
  look interval.
- **The github plugin reads the alerts** with the developer's token from
  `GET /repos/{owner}/{repo}/dependabot/alerts`, through the shared
  `sourceDependabotAlerts` RPC. It leases each watched repo as a
  `dependabot_repo` (a plain `repo` lease does not receive alert doorbells)
  and rings stewards for each `dependabot_alert` doorbell. Reading alerts
  needs the token's alert access; a `rejected: forbidden` lease is a skip,
  not an error, and `bb stewards check` says which repos are skipped.
- **Severity maps onto priority and the deadline.** critical → urgent and
  due now, high → high and due in a day, and so on. `asap` escalates at
  once rather than waiting for the adopt pass. The alert's fingerprint is
  `owner/repo#<alert number>` (the alert's own numbering), recorded in the
  ops fingerprint map so a recurrence is a comment, never a second ticket.
- **The SLA clock is the alert's own `created_at`**, not when this server
  first saw it, so a watch binding recreated days later does not hand a
  ticket a fresh deadline beside the one the ticket was filed with (SC-111
  drifted three days that way and every digest repeated the wrong date).
  The plugin owns the deadline: it never reads Linear's `dueDate` (the
  source contract does not carry it), and the wake shows the computed date.
- **Adoption of a ticket for a severity `deps.autoAdopt` does not name is
  the owner's decision, and the plugin keeps it.** The steward used to
  raise one `decision` escalation from the filing thread; when that thread
  was deleted the question went with it, and nothing re-raised it. Now the
  moment a report lists such a ticket as filed (and at every look, as the
  backfill for a ticket inherited, found by dedup, or filed by a thread that
  never reported), the plugin records a `deps_decisions` row keyed by ticket
  and files a `decide` need on whichever binding watches the repository,
  with choices **Adopt**, **Keep tracking** and — only when the playbook's
  `may` list declares `dismiss-alert` — **Dismiss as not used** (the
  recommended one first: dismiss when no alert has a fixed version). It
  shows in `bb stewards needs`, on the Stewards page and in the digest's
  "Needs you" until the owner answers, the ticket is labelled, or it
  closes; a recreated binding re-files the item on itself. The answer
  reaches the dependency steward under "What changed" and the wake says
  what each choice means. A `Keep tracking` answer is a snooze: the plugin
  records the date the answer's note gives (or one SLA window from today) as
  `snoozed_until` and re-files the same decision when it arrives. When the
  deadline (or the snooze) has passed the plugin reminds once: it rewords
  the item "overdue by N days", adds a note to the project steward's next
  wake (so the digest names the deadline rather than promising to raise it
  later) and records the reminder on the decision.
- **Provenance without a log table.** The fingerprint map records the thread
  that filed a ticket (`filed_by_thread`), and each decision keeps its
  raised-at and raised-by. `bb stewards show` prints the fingerprint rows
  with the filing thread and every decision with its status, dates and
  resolution, so "did anyone ask, and who filed it?" is answered with the
  filing thread deleted.
- **critical and high get their own ticket; medium and low coalesce** into
  one open ticket per repo per ecosystem. A new alert joins that ticket
  when its due date is inside the new alert's deadline, and otherwise
  tightens the ticket's due date to the new deadline. The plugin computes
  the plan (`new`, `join` or `tighten`) from the fingerprint map and gives
  it to the steward in the wake; the steward files or comments.
- **A fixed or dismissed alert leaves the open list**, the look says so,
  and the steward trims it from its ticket or moves the ticket to Done when
  nothing is left.
- **The nightly pass re-lists every watched repo's open alerts**, so a
  missed doorbell costs a night, not a deadline.
- **`deps-prs` adopts the bot's version-update pull requests.** A
  `dependabot[bot]` pull request in a watched repo gets a `pr` binding under
  the `deps-prs` playbook whether or not it is labelled. It gets the same
  independent reviewer round a ticket worker's pull request gets, and the
  ordinary pull-request gate then files the `merge` need for a person to
  press; the steward never merges. A major bump or anything touching an
  owner-reviewed path is escalated with the reason.
- **A replacement pull request moves the binding.** A bump that cannot
  merge as is (the build breaks, the reviewer blocks on part of it) is
  redone by a worker as a new pull request on its own branch, and the bot's
  is closed. The steward reports `steward_report { replacedBy: "owner/repo#N" }`
  and the plugin moves the binding to the replacement: same id, thread,
  playbook, guidance, escalations and workers; the entity, snapshot and
  phase become the replacement's, items filed for the old pull request are
  withdrawn, an ending begun by the old one's close is undone, the thread is
  retitled and the leases refreshed. The replacement must be an open pull
  request in the same repository with no steward of its own. Without this
  the binding stays on a closed pull request, the gate never looks at the
  replacement, and nothing files its Merge item, because the plugin never
  adopts a pull request the signed-in login wrote.

`bb stewards init` writes `deps-alerts.md` and `deps-prs.md`; a project
that has not written them runs no dependency watch, which is how the feature
is off until it is wanted. The dependency watch's targets are derived from
the repo set, so a repo added to `repos.json` is watched without a second
edit.

## 20. Lessons

A project steward's decision that corrects a design is a general rule, but
it reached the playbook only when a person rewrote it: the same answer was
costing a build and a review round on one ticket, then again on the next.
A **lesson** makes the answer a record and, for most of them, lands it.

- **Recording.** The project steward calls
  `steward_update { lesson: { text, file, scope } }`, usually with the
  `binding` and `resolve` it is deciding. `text` is the wording as it should
  read in `.bb`, `file` is the file it belongs in (`AGENTS.md`,
  `stewards/linear-tickets.md`, …), and `scope` is `procedure` or
  `boundary`. Only the project steward may record one — a binding steward
  still escalates — and it is kept with the binding and escalation it came
  from in the `lessons` table. A lesson is `pending` until its text is found
  in its file at `.bb` HEAD, or it is dropped. When the user answers a
  forwarded escalation on the Stewards page or from a thread, the project
  steward is woken with the answer and asked whether it is a general
  judgement: the answer is a lesson candidate for its next turn. A plain
  question with no escalation behind it wakes nobody.
- **Counts (BB-35 step 2).** A `steward_update { resolve }` carries
  `cites: [lesson ids]` — the lessons the decision rested on — and the wake
  says a decision must cite what it was decided from. The plugin records
  `hits` (one per distinct binding), `corrections` (the owner's answer or
  unsigned comment on the entity differing from the steward's recommendation
  on a decision that cited the lesson), and `lastCitedAt`, keeping the cited
  bindings and the escalation's cited lessons. This step only records:
  nothing is promoted, retired or written to `.bb` from these counts yet.
  Only the owner's own words, or this project's steward or worker threads,
  may create, cite or correct a lesson; a signed or non-owner comment never
  does.
- **Tiers and transitions (BB-35 step 3).** Every lesson carries a `tier`:
  `candidate` (store only, never in a wake) → `trial` (in the store, injected
  into steward and project steward wakes under `## Lessons (trial)` with its
  id) → `promoted` (committed to `.bb` with a `<!-- lesson:<id> -->` anchor) →
  `retired` (removed from the file; the row kept). The old `status` column is
  kept and still tracks the file state (`pending`, `merged`, `dropped`); the
  migration maps `pending` → `trial`, `merged` → `promoted`, `dropped` →
  `retired`, once and idempotently. The nightly pass (and every sweep) applies
  the thresholds under `lessons` in `project.json`, with the design's defaults
  when the key is absent: trial → promoted at 3 distinct-binding hits, 0
  corrections and ≥ 14 days in trial; trial → retired at 30 days uncited or
  any correction; promoted → retired at 90 days uncited or 2 corrections; any
  lesson → retired when a newer one in the same file supersedes it. A
  citation's weight halves every `decayHalfLifeDays`, so the lowest-scoring
  promoted lesson is the one displaced when a file is at `promoted.maxPerFile`.
  A lesson is `trial` from the moment the project steward records it; the
  nightly pass is what moves it. A `boundary` lesson is the exception: the
  pass never promotes it, because it changes the escalation boundary, so it
  waits for the user's Merge through the validation escalation below. The
  thresholds and caps are the whole mechanism — no model judges a tier. The
  project steward may still `complete` a trial by hand, which promotes a
  procedure lesson at once and bypasses `promoted.maxPerFile`; that is an
  explicit override, and the nightly pass is the mechanical path, not the only
  one.
- **The rationale box (BB-35 step 4).** The plugin sets `rationaleWanted` on
  an escalation only when the page should ask the user why, and the page shows
  the box only then, with a one-line placeholder naming the reason. It asks
  when the project steward forwards a routine decision the guidance did not
  settle — a forward with no `entry` naming a decide-list entry — and when the
  nightly pass clusters a question with an earlier one under the same playbook
  (`clusterKey` normalises the wording; the playbook keeps kinds apart). It
  never asks on a `bigDecisions` kind the project could never decide, on a
  credential or a plain step, or on a gate item (`approve-pr`, `merge`,
  `approve-spec`); and one cluster is never asked twice — a supplied rationale
  (`rationale_given`) settles it for good, while an empty box leaves it open
  for a later repeat. An empty box is always accepted, and the answer rides
  with the lesson candidate the project steward is woken for. When the user's answer
  contradicts the recommendation, the plugin sets the after-the-fact ask and
  the project steward is woken once, in its thread, to ask why — one follow-up,
  never repeated. Only the owner's words (the page answer or an unsigned
  comment) or this project's own steward or worker threads reach it.
- **Validation escalations (BB-35 step 5).** Only two rare conditions ask the
  user to confirm a lesson, and `lessons.validations.perWeek` (default 1) caps
  how many of one project's validation items may be filed in a rolling week,
  ordered by score, so the rest wait. The budget covers every user-facing
  lesson question, including the boundary Merge/Drop the project steward files
  by hand when it `complete`s a lesson: that filing is the project steward's
  explicit override, and it still spends a slot so the user is not asked twice
  in one week. A **boundary** trial lesson that meets the promotion threshold
  is not promoted mechanically: the plugin files the existing Merge/Drop item
  on the Stewards page, and the lesson stays `trial` until the user Merges —
  silence leaves it in trial, which is safe because a trial lesson widens
  nothing. A **promoted** lesson with mixed evidence — citations and a
  correction short of the count that retires it, read from the lifetime
  counters step 2 keeps — gets one Keep/Retire question; the decayed score only
  orders the queue, it does not gate the condition. Keep is remembered
  (`validated_at`) so it is never asked again, and silence retires it on the
  next nightly pass. Procedure lessons never produce one. The two conditions
  are pure (`planValidations` in `lessons.ts`); the nightly pass enforces the
  cap and the silence default. A validation escalation is a `needs` item of
  kind `decide` whose `data.validation` names the condition, so it renders with
  the page's existing choices and writes only the lesson's own anchored text.
- **Guidance-unit indexing and the efficacy view (BB-35 step 6).** The
  hand-written guidance gets the same meter. Every paragraph of `AGENTS.md`
  and the playbooks at `.bb` HEAD is a *guidance unit* keyed by a hash of its
  own text (`gu_…`), read on demand and never stored: a citation names it in
  `cites` alongside a lesson id, and the plugin counts distinct bindings and
  `lastCitedAt` per unit (`guidance_citations`, one row per project, unit and
  binding). A hand-written unit is never written or retired by the plugin;
  only an anchored `<!-- lesson:<id> -->` block is ever auto-written or
  auto-removed, and a retirement touches only that block. `bb stewards lessons
  [--all]` shows each lesson's hits (distinct bindings), corrections and last
  citation; `bb stewards lessons --efficacy` prints the project line —
  escalations reaching the user per week, and the hand-written units uncited
  for 90 days with a suggested removal. Nothing appears in the digest or on
  the page beyond the collapsed block.
- **The lesson settles the cluster it answers (BB-35 step 6).** A lesson the
  project steward records from an escalation (or from the binding's
  outstanding after-the-fact ask) carries that escalation's cluster key and
  settles the cluster for good (`rationale_given` on every escalation of the
  cluster). A much-later forward of the same wording under the same playbook
  therefore gets no page box for a why the user already gave in the project
  steward's thread — the suggestion step 4 deferred.
- **The promotion and retirement write only the lesson's own anchored text,
  as a pull request (BB-108).** A promotion the nightly pass queues is listed
  under `## Lessons to land`; the project steward adds the block
  (`<!-- lesson:<id> -->` and the wording) to the named file, publishes with
  `workspace_publish_guidance`, and completes it. A retirement is listed under
  `## Lessons to retire`; the project steward replaces the block with
  `<!-- lesson:<id> retired -->`, publishes, then
  `steward_update { lessonAction: { action: "retire" } }`. With `.bb` a
  directory on the primary repo's default branch (BB-106) there is nothing to
  fast-forward, so the plugin opens a pull request on the primary repo's
  origin from the published `guidance-<thread>` branch: one per lesson, or one
  per publish when several lessons touch the same file. The body names the
  lesson id, the anchor and the proposing steward, and is signed. The PR path
  refuses before anything is opened: a lesson's `file` may never be
  `stewards/project.json`, `stewards/roles.json` or `bigDecisions`, so a
  lesson can never move a big decision to the project, loosen the pull-request
  gate, relax an approval or change who is a steward; the decide list,
  `bigDecisions`, `roles.json` and `prGate` are outside a lesson's reach by
  construction. `retireLessonAnchor` in `lessons.ts` is the normative
  definition of the retirement edit; the project steward makes it by hand and
  the helper is what the tests pin.
- **Procedure lessons are merged by the project steward.** Playbook procedure,
  sequencing and conventions are what the project steward may already decide.
  It applies the text to the file in its `.bb` checkout, publishes with
  `workspace_publish_guidance`, and `complete` opens the pull request; the
  project steward squash-merges it at once through the server's gh login, with
  no person asked, and the merge commit's sha is recorded on the lesson. This
  is the only way a self-merged lesson reaches the HEAD that
  `readProjectFiles` — and so every steward — reads.
- **Boundary lessons wait for the owner's approval.** Anything that would
  change the steward's own escalation boundary — credentials and reach, who
  may direct a server, irreversible production steps — is never merged by the
  plugin. The project steward publishes it, `complete` opens the pull request
  and files a BB-15 `decide` item on the binding with the fixed choices
  **Review PR** and **Drop**. Review PR points the owner at the pull request;
  the owner approves and merges it on GitHub, and a project-steward approval
  never counts for it. The lesson is marked merged when the pull request
  merges. Drop closes the pull request, marks the lesson dropped and closes
  the item.
- **The guard.** The self-widening guard is enforced in the PR path before a
  branch is pushed or a pull request is opened, so a lesson row that predates
  the record-time guard can never move the decide list or the roles split.
  Before a procedure merge the plugin re-checks the pull request: every changed
  path must be a file of a lesson published on that branch, and this lesson's
  file must carry the anchor the call names. Anything else is refused and noted
  on the lesson, so a lesson can never smuggle a second change into an
  auto-merged pull request. A reviewer still sees the diff like any other
  change.
- **Status is observed, not assumed.** Every sweep and nightly pass reads
  each pending lesson's file at `.bb` HEAD and marks it `merged` when the
  anchored text is there, however it got there, and reads a pending lesson's
  pull request through the github source and marks it `merged` when it
  merged, closing the owner's Review PR item; a retired lesson is skipped so
  an observation never resurrects it. `dropped` is set by the user's Drop
  button, the project steward's `drop` action, a retirement, or
  `bb stewards drop-lesson <id>`.
- **The nightly prompt and the digest.** The project steward's nightly wake
  lists the trial lessons to decide from, the promoted ones queued to land and
  the retired ones to remove, with the last refusal reason where one was
  refused. The digest carries nothing about lessons: the merged-lessons
  section is gone, and `bb stewards lessons --all` is where their state is
  read.
- **Surfaces.** Every lesson is in one collapsed details block at the bottom
  of the Stewards page's project view, with counts by tier and the rows behind
  the disclosure (no buttons of its own; the boundary Merge / Drop stays the
  need on the effort's detail); `bb stewards list` names the pending ones,
  `bb stewards lessons [--all]` lists them all with their counts, and
  `bb stewards lessons --efficacy` prints the escalation-to-user trend and the
  uncited guidance units; `bb stewards drop-lesson <id>` drops one.
- **Undo.** A merged lesson is an ordinary commit on the primary repo's
  default branch; `bb stewards lessons --all` names its `mergeSha` and branch.
  To undo it, open a revert pull request on the primary repo, or let the
  nightly pass retire it once it is uncited for `promoted.retireDays` and
  remove the anchored block through `## Lessons to retire` (itself a pull
  request). The row is kept with `tier: retired` either way. A
  boundary lesson is undone the same way once the owner has merged it. A
  lesson recorded by an image before this step gets the column default
  `candidate`, and the remap has already run at its own index, so after a
  roll-forward it is invisible to wakes; `bb stewards lessons --all` still
  shows it, and re-recording it as a fresh trial is the way back.

## 21. The sidebar thread list

An opt-in replacement for bb's own sidebar list, registered through the
exclusive `experimental_threadList` slot (`plugins/stewards/app.tsx`). One
project picker popover in the live view (BB-181, matching the host's
`ProjectSelector`); the sections top to bottom are **Blocked**
(needs-you rows first, then blocked), **In flight** (running before quiet),
**Waiting** (the quiet efforts with a wait the plugin will deliver, collapsed,
BB-348), **Threads** (one-off threads, collapsed), **Monitors** (the `ops`,
Dependabot and Sentry bindings, collapsed), **Recently ended** (collapsed), and
the project steward demoted to one small row at the bottom. Rows in the **Threads**
section and their children carry bb's own thread actions context menu, so
archive, pin, rename, split and delete still work on the user's own threads. An
effort row, and the worker and reviewer rows nested under it, carries no thread
actions (BB-202): the plugin owns those threads, so a hand-archive is undone by
the next wake (`sendTo`), delete takes the descendants with the parent, rename
is overwritten by the plugin's retitle, and pin and split do not apply. Held and
waiting stewards are ordinary rows
here: the plugin does not hide a thread between wakes (BB-93), so a steward
waiting on someone else shows in **Waiting**, **Blocked** or **In flight**
rather than dropping out of the host's live feed.

**Two-line effort rows and the four glyphs (BB-76).** An effort row is two
lines. Line one is the glyph, the entity key in bold, and the title, which
takes the available width and truncates last; the key prefix is stripped from
the steward thread's title (titled `<key>: <title>`, or `<Review key>:
<title>`), so the key and title are not repeated. Line two is the kind
(`ticket`, `pull request`, `review`, `ops`), the entity's own phase when it has
one (omitted for ops), and the status phrase. A row that needs you adds its
prompt and one-click actions under line two, in the same row, with no tinted
callout box.

A **Recently ended** row is that same row (BB-88): `sidebar.ts`'s
`endedEffort` builds the ended binding as a quiet effort with no children, the
entity's final phase, and the end reason in the status-phrase slot (`terminal`,
`deleted`, `label removed` for a removed label, `no longer listed` when the
entity is gone, `no longer configured` when the project stopped stewarding
it), and the row keeps the `ended N ago` stamp
at the right, which is what distinguishes the section. The steward thread is
usually archived by then, so the title comes from the RPC and the row renders
without the thread actions menu when the thread is no longer in the live view.

The glyph is one of four shapes, in precedence order `you › blocked › running ›
quiet`: a solid yellow dot when it waits on you, an empty red ring when
something has gone wrong (an open `stuck` escalation, a failed wake or a wait
with no wake source, BB-154/BB-348 — the free-text `waitingOn` never blocks,
and since BB-348 neither does a hold or a delegate wait), a blue ring that
pulses slowly while a worker or reviewer runs, and an empty grey ring when
quiet. The pulse is CSS
only and stops under `prefers-reduced-motion`. One-off threads use the same four glyphs — yellow
when unread, blue animated while their agent runs, grey otherwise — except a
draft, which keeps bb's own `ThreadStatusGlyph`. A worker or reviewer child row
under an effort, and a one-off thread's own children, use those same one-off
glyphs and carry no role tag; the indent is the only sign of the role. The
project steward footer row is the grey ring. Steward rows carry no
thread-briefs ring at all: the single off switch leaves every steward thread
with no brief, so this list's own glyph is the only one they draw.

**The status phrase (BB-76, BB-109, BB-348).** First match wins: `needs you`;
`wake failed: <reason>` (BB-255); `stuck` for an open stuck escalation;
`waiting, no wake source` (BB-154); `waiting on review from <names>` when a
delegate wait names its requested reviewers (BB-338 — a wait, not a failure, so
it reads after the red phrases and ahead of the other quiet ones); `held behind
<holdBehind keys>` when `holdBehind` is non-empty, else `on hold`; `N worker(s)
running` counting only workers whose worker-table status is `running` (a busy
steward or reviewer with no running worker falls through, rather than reading
`0 workers running`); the lost hand-off when `waitingOn` names a finished
worker or a loud hand-off note is pending (BB-152 — a parked worker is not
finished, so a wait naming it is not a lost hand-off, BB-389); `worker
finished, next look <time>` when the binding has a pending quiet worker-finish
note and no running worker (BB-83 — the status summary a finished worker left
behind must not keep the row, and the time is the binding's `requeueAt`); a
dated wait as `waiting on <text> until <date>` (BB-247); the newest deployment watch's state
(`deploying`, `deployed`, `deploy failed`), ahead of the free-text `nextAction`
whatever the actor (BB-86); the status `nextAction` verbatim, with `the other
party` standing in for an `other` actor that has no report (an external wait is
not a block, so its colour follows the glyph); otherwise `no report yet`. The
phrase's colour follows the
glyph's. `sidebar.ts` derives `state`, `section`
and `phrase` as pure functions and sorts by the section rules; `sidebar.test.ts`
covers every rule and the precedence.

**Sections.** Blocked holds the needs-you (yellow) and blocked (red) efforts,
whether stewarded or `ops`; a needs-you, stuck, no-wake-source or
wake-failure `ops` binding leaves Monitors for Blocked. Waiting (BB-348) holds
the top-level quiet stewarded, non-ops efforts whose wait the plugin will
deliver (a hold, a delegate wait, a typed or dated wait, or an `other`-actor
report with a next action), collapsed and pinned first; a parent whose nested
child is not waiting is demoted to In flight. In flight holds the rest of the
stewarded, non-ops efforts, running before quiet, then by recency. Pinned rows
stay first within their section. Recently ended holds the ended bindings,
newest first, each built by `endedEffort` as a quiet effort with no children
(BB-88). `buildSidebar` returns `blocked`, `waiting`, `efforts`, `threads`,
`monitors` and `ended` separately, and the split is unit tested in
`sidebar.test.ts`.

**Rows, highlighting and auto-expand (BB-85).** A stewarded effort row in
Blocked, In flight, Waiting or Monitors and a Recently ended row are real links
to the
effort's detail view (`board/<project>/<key>`, §16); a worker or reviewer child
row, a one-off thread and the project steward row still open their thread. An
effort row is highlighted while the board shows that effort's detail, and a
thread row is highlighted while its thread page is the route
(`bg-state-active bb-sidebar-selected-row`, with `aria-current="page"` on the
anchor). When navigation lands on a row
inside a collapsed parent, the parent expands so the row is revealed: the
effort's row for a worker or reviewer, the **Threads** section for a one-off
thread, and **Waiting**, **Monitors** or **Recently ended** for their rows. An
unread
worker or reviewer never opens its effort row (BB-131): workers are spawned
with parent notifications off and are never marked read, so they are almost
always unread and the row would otherwise sit open. The Stewards
page has no sidebar of its own (BB-94): the host mounts one list, in the
`experimental_threadList` slot, and it stays mounted across the page the way it
does across thread pages. `BoardPage` publishes the project and effort its path
names through a module-level store ([board-route.ts](board-route.ts)),
subscribed with `useSyncExternalStore`; the list highlights and reveals that
effort and follows that project, and clears both when the page unmounts. A
project pick while the page is mounted moves it. A user who pinned bb's own
list sees bb's list on the Stewards page rather than the stewards one.

**Row transitions only while the list is on screen (BB-91).** Each effort,
ended and thread row carries a `view-transition-name`, and the list's poll
wraps a data commit in `document.startViewTransition` so a row moving between
sections glides. A view transition hoists every named element in the document
into the top layer for the crossfade, hidden or not, and the host keeps the
sidebar mounted when it is closed: on a phone the drawer sits under the page
content and is `inert`, on desktop the collapsed sidebar is `inert` (rail) or
`visibility: hidden` (offcanvas). So the poll animates only when the list's
root is on screen (no `[inert]` ancestor and `checkVisibility` true), and the
page and overview polls, which have no named rows, never start one. Otherwise
the sidebar's rows flashed over the Stewards page and thread pages on a phone
for the length of the crossfade.

**bb's row chrome and hover actions (BB-182, BB-202).** Every row takes bb's
own single-row height (`--bb-sidebar-row-height`, 2.5rem on coarse pointers via
`--bb-sidebar-row-height-coarse`): a one-line thread row is exactly that tall,
and the two-line effort row uses it as a minimum with `py-1`. Hover is bb's
`hover:bg-sidebar-accent hover:text-sidebar-accent-foreground` and the selected
row is `bg-state-active bb-sidebar-selected-row`, with the row text on
`text-sidebar-foreground`. A **Threads** row backed by a live thread carries
bb's two hover actions — the live thread's **Archive** action and its
thread-actions menu, revealed by bb's `bb-sidebar-hover-actions-row` /
`bb-sidebar-hover-actions` host classes and kept open while the menu is open —
and the title reserves their width with `bb-sidebar-hover-actions-inset`
(`--bb-sidebar-hover-actions-inset: calc(var(--spacing) * 15)` for the two
actions) so it truncates instead of running under them. An effort row and the
worker and reviewer rows nested under it carry none (BB-202): the plugin owns
those threads, so archive is undone by the next wake, delete takes the
descendants, rename is overwritten by the plugin's retitle, and pin and split do
not apply; those rows drop the inset reservation so the title gets the width
back. The wrapper is hidden where the pointer cannot hover, so touch keeps the
context menu. A Recently ended row whose thread is gone has no hover actions,
as before. The base left inset is bb's 8px (`pl-2`), nested worker and reviewer
rows keep the 14px per-level indent, and the effort row's second line and its
inline needs block are derived from the same title offset so they stay under
the title.

**Grouping is the steward relationship, then the thread tree.** A worker
belongs to its binding through the plugin's `workers` table and a reviewer
through the live thread whose parent is a claimed worker, so the grouping
survives a worker spawned without a parent. The thread tree (`parentThreadId ?? lifecycleOwnerThreadId`)
places what the records do not cover: a worker an older steward parented under
it, and a one-off thread's children. BB-72 restored the parent link — stewards
under the project steward, workers under their steward, reviewers under their
worker — so the tree and the records agree.
**A child steward's effort nests under its parent's (BB-245).** The RPC carries
each binding's `parentKey`, and `buildSidebar` attaches an effort whose parent
is another effort in the same tab one level under it, with its own glyph and
line two; a parent that is ended, in another project, or itself nested leaves
the child top-level, so nesting stops at one level. A nested effort that is
blocked is also listed flat in **Blocked**, with `in <parent title>` on line
two, so a collapsed parent hides nothing that needs the user; an unread thread
in a nested effort opens the parent's row as a worker tree's does, and an ended
child is flat in **Recently ended**, as before.
The pure grouping and ordering live in `sidebar.ts` and are unit tested; the
component joins them to `experimental_useSidebarThreads` and polls
`stewardsSidebar` on the board's half-minute visibility-aware cadence.

**The inline needs-you actions and the picker count (BB-46, BB-76).** The
sidebar is where the user already looks, so what waits on them is shown there,
not only on the Stewards page. An effort that needs you appears once, at the
top of **Blocked**, with a yellow dot; under its line two it shows the
question or need's text and its one-click actions. The server describes each
item's `actions` once (`needActions`, `questionActions` and `withUserActions`
in `server.ts`) and both the sidebar and the page render that list, so the two
cannot drift: a fixed-choice question or a `decide` need carries one button per
choice, an `approve-spec` row **Open ticket** / **Approve** / **Decline**, an
`approve-pr` row **Open PR** / **Approve** / **Decline**, a `merge` row
**Open PR** / **Merge**, a `configure` row **Done**, a `provide-secret` row
**Provide** / **Done**, and a free-text question or need **Answer**. **Provide**
is the one action that navigates to the thread it spawns: both surfaces carry
the requester thread id in the reply and wait, bounded, for it to reach the
live thread list before navigating, so the steward's row is expanded with the
requester highlighted (BB-177, BB-240); a question's **Answer** and a
`provide-secret` row's **Done** carry no thread id and do not navigate. A link
action records its URL in the plugin's one-shot handoff and navigates to the
effort's detail view, whose `navigate.openUrl` opens it from inside the pane
(BB-102); the RPC actions make the same `stewardsAnswerQuestion` /
`stewardsNeedAction` calls the page makes, with the server's refusal shown in
the row. There is no **Details** button: the row
itself opens the effort's detail view (BB-85), where the free-text answer and
the secret form live. The inline block adds no write path the page does not
already make. The
project picker popover (BB-181) carries each project's count in its row. That
count is the server's needs-you binding count (`needsCount`, every open binding
with an open need, question or route-`user` escalation — broader than
`needsUser` since BB-237, which drops a need the server cannot act on yet, so
the pill can exceed the yellow rows) plus the project's unread one-off thread
roots, computed on the client from the host's live thread view so every option
gets it (BB-160). The RPC carries, per project,
the claimed thread ids — the project steward, each binding's steward thread, and
every worker the store holds — so a steward or worker thread in a project whose
bindings this call does not carry is not mistaken for a one-off root (BB-160). A
one-off root that is unread counts; its unread children do not, and an unread
worker or reviewer under a stewarded effort does not either (BB-131). `stewardsSidebar`
carries, per project,
`needs: { count, items }` with the board's row shapes, each tagged
`question`/`withUser`/`need` and carrying the binding's entity key as
`bindingKey` so a row owns its item; the effort row filters the items by that
key. A project-level question with no binding has no effort row and stays on
the Stewards page.

**One source of truth.** `server.ts`'s `needsYou(projectId, { actionableOnly
})` builds the board's `questions`, `withUser` and `needs` lists in one place;
the board calls it unfiltered, the sidebar calls it with `actionableOnly`, and
`bb stewards needs` prints it, so the surfaces cannot drift and a non-actionable
need is on the page but not in the sidebar's items.

**Realtime, not the poll.** The store takes an optional
`onProjectChange(projectId)` callback, wired in `server.ts` to
`bb.realtime.publish("needs-you-changed", { projectId })`; the store stays
free of bb. The channel string is unchanged from the narrower "needs you"
signal (BB-90), so a server and client built from different images keep
talking across a restart. `patch` compares the binding before and after and
fires when a sidebar/board-visible column changed (`stage`, `phase`, `hold`,
`hold_behind`, `status`, `pending`, `requeue_at`, `deployments`, `title`,
`url`, `ending`, `ended_at`, `thread_id`, `no_wake_source`), staying
silent for per-turn bookkeeping (`lastJudgmentAt`, `lastSnapshot`, `wokeAt`,
`awaitingReport`, `missedReports`, `archiveWhenIdle`, `manualDetach`, the
model-check flags) and same-value writes; `addWorker` and `setWorker` fire
too. `status` and `pending` ring like any other visible column (BB-205): the
BB-95 phrase gate is gone, because a report that changes only the summary,
next action or `waitingOn` is still visible in the effort's Status card, and
the ring stays bounded by the turn-level coalescing, the client's
`REFETCH_DEBOUNCE_MS` debounce and `usePolled`'s deep-equal payload drop.
`note()` writes its queued-notes column without a signal — a note is a
reason for the next judgment turn, and its one visible effect, the "worker
finished" phrase, is published by `setWorker` when the worker's status
changes. The callback also fires from the needs-you mutation points — a
question filed (`ask`) or answered (`answer`, `answerQuestionOnly`,
`answerEscalation`), an escalation filed route-`user` (`escalate`) or forwarded
to the user or resolved (`reroute`, `resolve`, `approve`, `decline`), and a
need filed, updated or closed (`fileNeed`, `closeNeed`, `closeNeeds`,
`closeNeedByKey`). A synchronous coalescing guard makes one question filed or
answered publish exactly one event even when the operation nests (`answer`
resolves its escalation). Every open sidebar refetches when the event names the
project it shows, the board page refetches when it names its project, and the
overview (which covers every project) refetches on any event; the half-minute
poll remains the fallback.

**Data age and retry (BB-205).** `usePolled` keeps the time of the last
successful fetch and whether the last fetch failed, and retries a failure on
a backoff of 1 s, 2 s, 4 s … capped at `POLL_MS`, reset on the next success.
It refetches on `visibilitychange` (visible), `pageshow`, window `focus` and
`online`, not just the 30 s poll; the wakes share the refetch debounce, so a
mobile resume's three events make one RPC. The project and effort views (and
the sidebar, in its old refresh-failed spot) show a top banner when the
payload is older than ~90 s or the last fetch failed — "Updated 24m ago ·
refreshing…" or "Refresh failed, retrying · updated 24m ago" — which clears
on success and replaces the old bottom "Refresh failed" line. A shared
`useNow` hook ticks once a minute so the "ago" labels advance with no data
change, and re-reads the clock on the same wake events, so a suspended
webview that missed its interval shows the real age on resume rather than
the clock from before the suspension.

**The default provider, checked (BB-44 criterion 1).** With
`sidebar.threadListProvider` unset it is `__automatic__`, which bb resolves to
"the first installed thread list plugin other than the bundled
`thread-list/thread-list`". Registering the slot therefore makes the stewards
list active on every client that has not pinned a provider, and
`bb settings ui get sidebar.threadListProvider` on the dev server reads
`__automatic__`. **The guard was needed:** without it the list would win by
default. On load the plugin (`server.ts`, `pinSidebarThreadListProvider`)
reads the preference and, when it is unset or `__automatic__`, sets it to
`thread-list/thread-list`; an explicit value is left alone, and a failure is
logged, never thrown. `bb.onInstall` is not usable here — it does not run for
plugins baked into the `bb-server` image — so the pin is on load. BB-44 and
BB-45 are one landing; BB-44 must not land alone.

**The footer toggle (BB-45).** `app.tsx` registers a
`experimental_sidebarFooter` disclosure (`id: "sidebar"`, `icon:
"ShieldCheck"`): a switch that writes the thread-list preference and, in step
with it, the navigation preference (BB-184). On sets `<pluginId>/sidebar` and
`<pluginId>/navigation`, the ids BB-44 and BB-184 register; off sets
`thread-list/thread-list` and restores the navigation. It lists the
preferences when the disclosure opens and, on an HTTP 409 revision conflict,
re-lists and retries once with the fresh revision. `__automatic__` (or a
missing entry) reads as on, because it means the stewards list is the
effective provider until the pin makes the choice explicit. The preference is
server-synced, so a flip is per server: every window of one bb server shows
the same list. Each developer has their own server behind bb-gate, so it is
per developer in practice.

**The navigation provider (BB-184, BB-198).** The host picks the sidebar's
navigation from `sidebar.navigationProvider`, and an unset (`__automatic__`)
value resolves to the first installed provider other than the bundled
`navigation/rail` — the stewards plugin's. To keep that from switching
everyone the moment the image rolls, the load-time pin sets `navigation/rail`
when the preference is unset or automatic, exactly as it pins the thread list;
an explicit value is left alone. `app.tsx` registers a `rail`-placement
`experimental_sidebarNavigation` provider (`id: "navigation"`, no
`headerComponent`) whose component renders the slot's deprecated
`experimental_Original`, so the column is bb's own bundled Rail exactly: Home,
Plugins, Skills, Automations, the plugin panels and More, with Settings drawn
by the host at the bottom for rail placement. Because no `headerComponent` is
registered, the host draws no navigation header (bb 0.48.1's
`SidebarNavigationHeader` returns null and `SidebarTopReserveRow` gets no
`headerSlot`), so the Rail's New thread button — its only in-sidebar part — is
gone; the stewards list has its own compose button beside the project picker,
and the `thread.new` shortcut and the home page keep New thread reachable.
`experimental_Original` is deprecated and scheduled for removal. When a
`BB_REF` bump drops it, draw the icon column from
`experimental_useSidebarNavigation` instead (the SDK's `goHome` action for
Home, hidden items under More); the provider and this section change in the
same pull request. Because the toggle writes both preferences, turning the
list off restores the navigation the user had: on saves it in the plugin's
store (a per-server `server_settings` row, through
`stewardsSetNavigationRestore`); off restores the saved value, or
`navigation/rail` when none is saved. The switch still reads as on from the
thread-list key alone, so a list turned on from Settings → Appearance keeps
bb's navigation until the user also picks "Stewards" there — a known gap.



## 22. Onboarding a project (BB-180)

The mechanics of stewards are generic; the content is not. `bb stewards init`
writes a skeleton (`project.json` with the default decide list and six default
playbooks), and every project-specific fact — the dependency graph between
repos, what rebuilds or redeploys when, how a merge is known live, the test
commands, the project steward's login, and the decide-list `paths` the lane
gate matches — is left blank. On bb-gate that gap was closed by hand over
weeks. A new or adopted project cannot run stewards safely without it.

Onboarding is an authoring job, so it is a skill on a thread, not a wizard.
Three pieces, in order:

1. **`bb stewards survey --json`** ([survey.ts](survey.ts), server.ts). A CLI
   command that emits the mechanical facts the skill would otherwise
   re-derive. Per repo (from `repos.json` plus the primary): the default
   branch, branch protection, languages and package manifests, the test and
   typecheck commands CI runs (parsed out of `.github/workflows`), Dockerfiles
   and deploy manifests (`kploy`, `bc-prod.yaml`), the repo's labels, and the
   other repos its files reference by name or URL. From Linear: the teams and
   their workflow states. From `.bb`: whether `project.json`, `roles.json`,
   `repos.json` and each playbook are already there, and which login
   `roles.json` marks as the project steward, so adoption can diff rather than
   start over. GitHub is read through the plugin's own `gh` writer
   ([github.ts](github.ts), `tree`, `branchProtection`, `labels`,
   `fileContent`); Linear through the existing source contract. A read that
   fails is reported `available: false` with the reason, never fabricated.
   The derivation is pure and fixture-tested (`survey.test.ts`), so every
   field is covered without a network.
2. **The onboarding skill** ([skills/onboarding/SKILL.md](skills/onboarding/SKILL.md)).
   It ships in the plugin directory, so it reaches every developer's server in
   the `bb-server` image. It triggers on "set up stewards", "onboard this
   project" and "adopt this project". Its procedure is fixed: survey first
   and read each repo's README; one batched interview under ten questions for
   what only the owner knows (project steward login, the owner's decisions
   versus the project steward's with candidate `paths`, how a merge is known
   live, label, nightly window, ops watches, repos to exclude); `bb stewards
   init` for the skeleton and then fill `project.json` (repo-dir-prefixed
   `bigDecisions.paths`, `deps`), `roles.json` and a short `AGENTS.md`,
   touching playbooks only where the survey found a deviation; `bb stewards
   check`; `workspace_publish_guidance` and a pull request on the primary
   whose body lists every assumption, so review is the second interview. It
   runs `bb stewards enable` only after that pull request merges, because a git
   repo is read at committed `origin/main` only; a plain project directory is
   read from `.bb` on disk, so its files are live as soon as they are written
   and there is no pull request to wait for. On a partial `.bb` the same
   flow proposes additions only, matching `init`'s never-overwrite rule, so
   adopting a project is the same as creating one. It is short on day one by
   design: the lessons mechanism grows `.bb` from real decisions.
3. **The page entry point.** The Stewards settings overview
   (`stewardsOverview`) now lists every project, not only the configured ones,
   and each row carries `onboard: true` when the project has no
   `project.json` or a `roles.json` with no `projectSteward`. Those rows show
   a **Set up stewards** button that calls `stewardsOnboard`, which spawns an
   ordinary thread (identified by `pluginMetadata.role === "onboarding"`, so
   it is never the project steward thread) with the onboarding skill loaded
   through `bb.agents.configure` and the project's own environment. The
   button is page-only (`caller.kind === "client"`).

## Known limits

- **Multi-repo projects only.** A bb project whose source is a single
  ordinary git repo has no `.bb` repo. It could read `.bb/stewards/` inside
  that repo instead, but that needs stewards' own host-side read in place of
  multi-repo's RPC.
- **One developer per project.** Nothing stops a teammate's server from
  stewarding the same ticket.
- **`may` is not a wall.** See §11.
- **Deploys are observed through the playbook's `deployment` target (BB-53).**
  A merged pull request whose playbook names one is recorded as awaiting
  deployment; a GitHub Deployment doorbell wakes the binding, and the steward
  decides from the playbook's rule whether it carries the merge. A project
  that names no target keeps "merged" as the terminal state and follows
  through as before. A deployment that already exists is read through the
  github plugin's source contract on the first watch and on the sweep
  (BB-59), so a missed doorbell costs a sweep, not the timeout; the read
  never evaluates `carries`. A build that fails, is cancelled or times out
  between merge and deployment is forwarded from a `workflow_run` doorbell
  when the playbook names it in `deployment.workflows` (BB-61); the plugin
  only forwards the fact, and a `bb-gate` without the doorbell kind falls
  back to the timeout as before.
- **One developer's server and machine watch production.** An ops binding
  runs on the server of the developer who runs the project's stewards, and
  looks with kubectl on their machine, as them, like everything else here
  (one developer per project). Nothing looks while either is down: in
  particular during bb-gate's 03:00–05:00 US Eastern quiet window, when
  staged updates restart servers, and while the machine is off or off the
  tailnet. A crash then is seen at the first look after. Nothing pages
  anyone either: this is periodic looks, not alerting.
- **Read-only rests on the gate and the playbook.** kubectl runs with the
  developer's own rights (§18); a steward that ignored its `may` list could
  use them.
- **Healthy pods' logs are never scanned**, so an error that does not
  crash, restart or unready a pod goes unseen. A `sentry-project` target
  covers the errors Sentry sees (§18); Alertmanager or Prometheus alerts
  through bb-gate-hooks remain separate work.
- **Comments and the team lease.** bb-gate-hooks does not always know a
  Linear comment's team, so a team lease alone misses some comments. That is
  why every binding also holds an issue lease for its own entity (§16).
  Comments on unbound sub-issues are seen only by the parent's snapshot on its
  next wake.
