import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ACTOR_MIGRATIONS, ALERTMANAGER_LOOK_MIGRATIONS, BACKLOG_LOOK_MIGRATIONS, BACKLOG_SNAPSHOT_MIGRATIONS, BACKLOG_WRITE_MIGRATIONS, CHECK_FINDING_MIGRATIONS, COMPOSED_RESOURCE_MIGRATIONS, TRIAGE_OCCURRENCE_MIGRATIONS, ESCALATION_REWAKE_MIGRATIONS, HUDDLE_MIGRATIONS, LEARNED_SLACK_MIGRATIONS, LOCAL_TICKET_MIGRATIONS, NON_ACTION_MIGRATIONS, PLAYBOOK_REFRESH_MIGRATIONS, TYPED_WAIT_MIGRATIONS, WAIT_BUDGET_MIGRATIONS, WAIT_SLACK_MIGRATIONS, WAIT_DIVERGENCE_MIGRATIONS, APPROVAL_MARKER_MIGRATIONS, ASSESSMENT_MIGRATIONS, ASSUMPTION_MIGRATIONS, BASE_MIGRATIONS, CHAIN_MIGRATIONS, DATED_WAIT_MIGRATIONS, DEPS_DECISION_MIGRATIONS, ENDED_READ_MIGRATIONS, ESCALATION_ROUTE_MIGRATIONS, GUIDANCE_MIGRATIONS, HANDOFF_MIGRATIONS, REHOME_MARK_MIGRATIONS, REVIEWER_ROUND_WAKE_MIGRATIONS, REVIEWER_ROUND_DELIVER_MIGRATIONS, IDLE_MIGRATIONS, INITIATIVE_IDLE_MIGRATIONS, LESSON_COUNTER_MIGRATIONS, LESSON_PR_MIGRATIONS, LESSON_TIER_MIGRATIONS, MERGE_BEHIND_MIGRATIONS, MIGRATIONS, PULL_REQUESTER_MIGRATIONS, PULL_WATCH_MIGRATIONS, RATIONALE_MIGRATIONS, RETARGET_PULLS_MIGRATIONS, REVIEWER_MODEL_MIGRATIONS, REVIEWER_REQUEST_MIGRATIONS, SERVER_SETTINGS_MIGRATIONS, STACK_MIGRATIONS, STACKED_PULLS_MIGRATIONS, VALIDATION_MIGRATIONS, WAKE_RETRY_MIGRATIONS, WAKE_SOURCE_MIGRATIONS, WORKER_CHECK_MIGRATIONS, STANDUP_MIGRATIONS, STANDUP_BINDING_MIGRATIONS, STANDUP_DELEGATION_MIGRATIONS, STANDUP_COMPLETED_MIGRATIONS, WORKER_STOP_REASON_MIGRATIONS, WORKER_PARK_MIGRATIONS, createStore, lessonScope, statusRecordSchema, type Binding } from "./store.js";

/** MIGRATIONS without the groups appended after the ones these order tests assert. */
const beforeActorMigrations = MIGRATIONS.slice(0, MIGRATIONS.indexOf(ACTOR_MIGRATIONS[0]!));

function store() {
  const db = new Database(":memory:");
  for (const sql of MIGRATIONS) db.exec(sql);
  let now = 1_000;
  const s = createStore(db, () => now);
  const binding = s.create({ projectId: "p1", source: "linear", entityId: "uuid-12", entityKey: "ENG-12", url: null, title: "Fix login", kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });
  return { s, binding, advance: (ms: number) => (now += ms) };
}

describe("questions to the user", () => {
  it("are kept from ask to answer, and an answered one is never open again", () => {
    const { s, binding, advance } = store();
    const q = s.ask({ projectId: "p1", bindingId: binding.id, escalationId: null, question: "File an a11y ticket?", context: "Seen in review." });
    expect(q).toMatchObject({ id: expect.stringMatching(/^qst_/u), projectId: "p1", bindingId: binding.id, status: "open", answer: null, createdAt: 1_000 });
    const unbound = s.ask({ projectId: "p1", bindingId: null, escalationId: null, question: "Freeze on Friday?", context: null });
    expect(s.openQuestions("p1").map((x) => x.id)).toEqual([q.id, unbound.id]);
    expect(s.openQuestions("p2")).toEqual([]);

    advance(500);
    expect(s.answer(q.id, "Yes, file it.", "thr_project")).toBe(true);
    expect(s.answer(q.id, "Again", "thr_project")).toBe(false);
    expect(s.question(q.id)).toMatchObject({ status: "answered", answer: "Yes, file it.", answeredBy: "thr_project", resolvedAt: 1_500 });
    expect(s.openQuestions("p1").map((x) => x.id)).toEqual([unbound.id]);
    expect(s.answeredSince("p1", 1_200).map((x) => x.id)).toEqual([q.id]);
    expect(s.answeredSince("p1", 1_600)).toEqual([]);
  });

  it("made by forwarding an escalation, closes with it either way round", () => {
    const { s, binding } = store();
    const ask = () => {
      const x = s.escalate({ bindingId: binding.id, kind: "decision", question: "Include SSO?", meanwhile: "Wait.", route: "user", recommendation: null });
      return { x, q: s.ask({ projectId: "p1", bindingId: binding.id, escalationId: x.id, question: x.question, context: null }) };
    };

    // Resolving the escalation, from anywhere (here the binding ending), closes the question.
    const first = ask();
    expect(s.resolve(first.x.id, "The binding ended.")).toBe(true);
    expect(s.question(first.q.id)).toMatchObject({ status: "answered", answer: "The binding ended.", answeredBy: "plugin" });

    // Closing the question resolves the escalation.
    const second = ask();
    expect(s.answer(second.q.id, "No SSO.", "user")).toBe(true);
    expect(s.escalation(second.x.id)).toMatchObject({ status: "resolved", resolution: "No SSO." });
    expect(s.resolve(second.x.id, "late")).toBe(false);
    expect(s.openQuestions("p1")).toEqual([]);
  });

  // BB-325: a question whose binding has ended is not open with the user; the
  // one-time close still finds it, closes it, and finds nothing the next time.
  it("hides a question on an ended binding, and lists it for the one-time close", () => {
    const { s, binding } = store();
    const q = s.ask({ projectId: "p1", bindingId: binding.id, escalationId: null, question: "Why did you skip the delivery lookup?", context: null });
    const unbound = s.ask({ projectId: "p1", bindingId: null, escalationId: null, question: "Freeze on Friday?", context: null });
    s.patch(binding.id, { endedAt: 2_000, endReason: "terminal" });
    // The ended binding's question is not open; the project-scope one still is.
    expect(s.openQuestions("p1").map((x) => x.id)).toEqual([unbound.id]);
    expect(s.openOnEndedBindings("p1")).toMatchObject([{ escalation: { id: q.id, bindingId: binding.id }, entityKey: "ENG-12", endReason: "terminal", endedAt: 2_000 }]);
    // Once closed, it is never found open again.
    expect(s.resolve(q.id, "The binding ended.", "plugin", false)).toBe(true);
    expect(s.openOnEndedBindings("p1")).toEqual([]);
    expect(s.question(q.id)).toMatchObject({ status: "answered", answer: "The binding ended." });
  });

  // BB-325: several late reports from one ending are one note, not one each.
  it("folds a silent project note per binding", () => {
    const { s } = store();
    s.noteProjectFolded("p1", "late report from ended binding ENG-12 (terminal, 2026-01-01T00:00:00Z): ", "closed question qst_1.");
    s.noteProjectFolded("p1", "late report from ended binding ENG-12 (terminal, 2026-01-01T00:00:00Z): ", "escalation: Include SSO?");
    s.noteProjectFolded("p1", "late report from ended binding ENG-13 (gone, 2026-01-02T00:00:00Z): ", "escalation: Gone?");
    expect(s.peekProjectNotes("p1")).toEqual([
      "late report from ended binding ENG-12 (terminal, 2026-01-01T00:00:00Z): closed question qst_1. escalation: Include SSO?",
      "late report from ended binding ENG-13 (gone, 2026-01-02T00:00:00Z): escalation: Gone?",
    ]);
  });
});

describe("the fingerprint map", () => {
  const ops = (s: ReturnType<typeof store>["s"], projectId = "p1") =>
    s.create({ projectId, source: "ops", entityId: "k8s-namespace/prod", entityKey: "k8s-namespace/prod", url: null, title: "Ops watch: prod", kind: "ops", playbook: "ops-watch", playbookVersion: "v1", parentBindingId: null, phase: "watching", stage: null });
  const fp = "k8s-namespace/prod/web/app#CrashLoopBackOff:Error:1";

  it("enters a problem on first sight with no ticket, and counts each sighting after", () => {
    const { s, advance } = store();
    const b = ops(s);
    const first = s.sight("p1", b.id, [{ fingerprint: fp, summary: "web crashes" }]);
    expect(first.get(fp)).toMatchObject({ fingerprint: fp, bindingId: b.id, ticketKey: null, firstSeenAt: 1_000, lastSeenAt: 1_000, seenCount: 1, filedAt: null, lastCommentedAt: null });
    advance(60_000);
    const again = s.sight("p1", b.id, [{ fingerprint: fp, summary: "web crashes, 9 restarts" }]);
    expect(again.get(fp)).toMatchObject({ ticketKey: null, firstSeenAt: 1_000, lastSeenAt: 61_000, seenCount: 2, summary: "web crashes, 9 restarts" });
    expect(s.fingerprints(b.id).map((f) => f.fingerprint)).toEqual([fp]);
  });

  it("points a problem at the ticket filed for it, and a comment moves only the last word", () => {
    const { s, advance } = store();
    const b = ops(s);
    s.sight("p1", b.id, [{ fingerprint: fp, summary: "web crashes" }]);
    expect(s.recordTicket("p1", "k8s-namespace/prod/other#x", "OPS-1", "filed")).toBe(false);
    advance(1_000);
    expect(s.recordTicket("p1", fp, "ops-7", "filed")).toBe(true);
    expect(s.fingerprint("p1", fp)).toMatchObject({ ticketKey: "OPS-7", filedAt: 2_000, lastCommentedAt: 2_000 });
    advance(1_000);
    s.recordTicket("p1", fp, "OPS-7", "commented");
    expect(s.fingerprint("p1", fp)).toMatchObject({ ticketKey: "OPS-7", filedAt: 2_000, lastCommentedAt: 3_000 });
    // Back after OPS-7 was closed, filed anew: the next sighting is OPS-9's.
    advance(1_000);
    s.recordTicket("p1", fp, "OPS-9", "filed");
    expect(s.fingerprint("p1", fp)).toMatchObject({ ticketKey: "OPS-9", filedAt: 4_000 });
    // Another project's map is its own.
    expect(s.fingerprint("p2", fp)).toBeNull();
  });

  it("keeps a GitHub issue key's spelling and folds a Linear key to upper case (BB-235)", () => {
    const { s } = store();
    const b = ops(s);
    s.sight("p1", b.id, [{ fingerprint: fp, summary: "web crashes" }]);
    s.recordTicket("p1", fp, "acme/web#50", "filed");
    expect(s.fingerprint("p1", fp)).toMatchObject({ ticketKey: "acme/web#50" });
    s.recordTicket("p1", fp, "eng-12", "commented");
    expect(s.fingerprint("p1", fp)).toMatchObject({ ticketKey: "ENG-12" });
    // A dependency decision keyed by a GitHub issue keeps its spelling too.
    const decision = s.raiseDepsDecision({ projectId: "p1", ticketKey: "acme/web#50", entityId: "dependabot/acme/web", fingerprints: [fp], severity: "medium", raisedBy: null, needId: null });
    expect(decision.decision).toMatchObject({ ticketKey: "acme/web#50" });
    expect(s.depsDecision("p1", "acme/web#50")).toMatchObject({ ticketKey: "acme/web#50" });
  });

  it("keeps an ops binding's last look", () => {
    const { s } = store();
    const b = ops(s);
    expect(b).toMatchObject({ source: "ops", kind: "ops", opsLook: null, lastSnapshot: null });
    const look = { at: 5, target: "k8s-namespace/prod", error: "403: forbidden", pods: 0, healthy: 0, deployments: [], warnings: [], logs: "unneeded" as const, notes: [], findings: [] };
    expect(s.patch(b.id, { opsLook: look }).opsLook).toEqual(look);
  });
});

describe("the triage occurrence record (BB-419)", () => {
  const key = "fp#job@2026-11-27T22:00:00Z";

  it("claims once, records the composed reply, and leaves posted_ts for the post", () => {
    const { s, binding, advance } = store();
    expect(s.triageOccurrence("p1", key)).toBeNull();
    expect(s.claimTriageOccurrence("p1", binding.id, key, 1_000)).toBe(true);
    // The claim is durable: a duplicate delivery gets false and never composes.
    expect(s.claimTriageOccurrence("p1", binding.id, key, 2_000)).toBe(false);
    s.recordTriageOccurrence("p1", key, { composedAt: 1_500, text: "**What failed?**\n..." });
    expect(s.triageOccurrence("p1", key)).toMatchObject({ bindingId: binding.id, claimedAt: 1_000, composedAt: 1_500, text: "**What failed?**\n...", postedTs: null });
    // The Slack post records the ts later without touching the text (BB-420).
    advance(1_000);
    s.recordTriageOccurrence("p1", key, { postedTs: "1795751111.152339" });
    expect(s.triageOccurrence("p1", key)).toMatchObject({ text: "**What failed?**\n...", postedTs: "1795751111.152339" });
    // Another project's occurrence is its own.
    expect(s.triageOccurrence("p2", key)).toBeNull();
  });
});

describe("needs you items", () => {
  it("are deduplicated by (binding, kind, url) while open, and close once", () => {
    const { s, binding, advance } = store();
    const first = s.fileNeed({ bindingId: binding.id, kind: "configure", url: "https://linear.app/secret", what: "Add the client secret", how: "Settings → API", filedBy: "steward" });
    expect(first).toMatchObject({ id: expect.stringMatching(/^need_/u), kind: "configure", status: "open", filedBy: "steward", createdAt: 1_000 });
    // The same key updates the wording rather than adding a row.
    advance(10);
    const again = s.fileNeed({ bindingId: binding.id, kind: "configure", url: "https://linear.app/secret", what: "Add the client secret (new wording)", how: null, filedBy: "steward" });
    expect(again.id).toBe(first.id);
    expect(s.openNeeds(binding.id)).toHaveLength(1);
    expect(s.openNeeds(binding.id)[0]!.what).toBe("Add the client secret (new wording)");
    // A different url is a different item.
    s.fileNeed({ bindingId: binding.id, kind: "configure", url: "https://linear.app/agent", what: "Install the agent", how: null, filedBy: "steward" });
    expect(s.openNeeds(binding.id)).toHaveLength(2);
    // Closing it lets the same key be filed again as a new row.
    expect(s.closeNeed(first.id, "done")).toBe(true);
    expect(s.closeNeed(first.id, "again")).toBe(false);
    expect(s.needs(binding.id, true).filter((n) => n.kind === "configure")).toHaveLength(2);
    const refiled = s.fileNeed({ bindingId: binding.id, kind: "configure", url: "https://linear.app/secret", what: "Add the client secret again", how: null, filedBy: "steward" });
    expect(refiled.id).not.toBe(first.id);
    expect(s.needs(binding.id, true)).toHaveLength(3);
  });
});

describe("countNeedsUser (BB-104)", () => {
  // The same predicate the SQL count evaluates from the store's own reads.
  // Only a route-`me` escalation counts (BB-208); project, steward and parent
  // ones do not. The status actor does not count by itself (BB-213, BB-349): a
  // report files no item from it, so the actor is true only through an open
  // row. The server's row predicate is narrower since BB-237 (a non-actionable
  // need is not a yellow row), but the count is still every open item waiting
  // on the user.
  const needsUser = (s: ReturnType<typeof store>["s"], b: Binding): boolean =>
    s.openEscalations(b.id).some((x) => x.route === "user") || s.openNeeds(b.id).length > 0 || s.openQuestions(b.projectId).some((q) => q.bindingId === b.id);

  const add = (s: ReturnType<typeof store>["s"], n: number) =>
    s.create({ projectId: "p1", source: "linear", entityId: `uuid-${n}`, entityKey: `ENG-${n}`, url: null, title: null, kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });

  const userStatus = (at: number) => ({ phase: "Todo", summary: "Waiting", nextAction: "On the user", actor: "user" as const, waitingOn: null, requeueAfterMs: null, conditions: [], resources: { workers: [], pullRequests: [], children: [] }, at });

  it("counts exactly the open bindings needsUser flags: each condition once, and once when a binding has all four", () => {
    const { s, binding } = store();
    // The base binding: actor `user` alone does not count (BB-213, BB-349); the
    // report files nothing from it, so the row needs an item of its own.
    s.patch(binding.id, { status: userStatus(1_000) });
    expect(needsUser(s, s.binding(binding.id)!)).toBe(false);
    // One binding per remaining condition. The escalation that counts is the
    // one routed to the user; escalations routed elsewhere are added below.
    const escalation = add(s, 13);
    s.escalate({ bindingId: escalation.id, kind: "decision", question: "Q", meanwhile: "m", route: "user", recommendation: null });
    const need = add(s, 14);
    s.fileNeed({ bindingId: need.id, kind: "configure", url: "", what: "Enable it", how: null });
    const question = add(s, 15);
    s.ask({ projectId: "p1", bindingId: question.id, escalationId: null, question: "Which?", context: null });
    // All four on one binding: still one row.
    const all = add(s, 16);
    s.patch(all.id, { status: userStatus(1_000) });
    s.escalate({ bindingId: all.id, kind: "decision", question: "Q", meanwhile: "m", route: "user", recommendation: null });
    s.fileNeed({ bindingId: all.id, kind: "configure", url: "", what: "Enable it", how: null });
    s.ask({ projectId: "p1", bindingId: all.id, escalationId: null, question: "Which?", context: null });
    // An open escalation routed to someone other than the user does not count.
    for (const [i, route] of (["project", "steward", "parent"] as const).entries()) {
      const elsewhere = add(s, 20 + i);
      s.escalate({ bindingId: elsewhere.id, kind: "decision", question: "Q", meanwhile: "m", route, recommendation: null });
    }
    // An ended binding, and one whose escalation and need are resolved: neither counts.
    const ended = add(s, 17);
    s.patch(ended.id, { endedAt: 2_000 });
    const resolved = add(s, 18);
    s.resolve(s.escalate({ bindingId: resolved.id, kind: "decision", question: "Q", meanwhile: "m", route: "project", recommendation: null }).id, "Done.");
    s.closeNeed(s.fileNeed({ bindingId: resolved.id, kind: "configure", url: "", what: "Enable it", how: null }).id, "done");
    // A NULL status column is not the `user` actor, and another project's
    // open need is not this project's.
    add(s, 19);
    const other = s.create({ projectId: "p2", source: "linear", entityId: "uuid-99", entityKey: "ENG-99", url: null, title: null, kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });
    s.fileNeed({ bindingId: other.id, kind: "configure", url: "", what: "Enable it", how: null });

    const open = s.open("p1");
    const expected = open.filter((b) => needsUser(s, b)).length;
    expect(expected).toBe(4); // escalation, need, question, and all four
    expect(s.countNeedsUser("p1")).toBe(expected);
    expect(s.countNeedsUser("p1")).not.toBe(s.countNeedsUser("p2"));
    expect(s.countNeedsUser("p2")).toBe(1);
  });
});

describe("the sidebar's narrow binding reads (BB-294)", () => {
  const add = (s: ReturnType<typeof store>["s"], projectId: string, n: number) =>
    s.create({ projectId, source: "linear", entityId: `uuid-${n}`, entityKey: `ENG-${n}`, url: null, title: null, kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });

  it("claimedThreadIdsByProject is one grouped query matching the old full parse, ended bindings included", () => {
    const { s, binding } = store();
    s.patch(binding.id, { threadId: "thr_steward" });
    s.addWorker("thr_w1", binding.id, "Work");
    s.addWorker("thr_w2", binding.id, "More");
    // The project steward's own thread is claimed too.
    s.patchProject("p1", { threadId: "thr_project" });
    const other = add(s, "p2", 20);
    s.patch(other.id, { threadId: "thr_other_steward" });
    s.addWorker("thr_other_worker", other.id, "Work");
    // An ended binding is included too: its worker can outlive its steward.
    const ended = add(s, "p1", 21);
    s.patch(ended.id, { threadId: "thr_ended_steward", endedAt: 2_000 });
    s.addWorker("thr_ended_worker", ended.id, "Work");

    // The old derivation, over every fully parsed binding plus the project rows.
    const expected = new Map<string, Set<string>>();
    const claim = (projectId: string, threadId: string | null) => {
      if (threadId === null) return;
      const set = expected.get(projectId) ?? new Set<string>();
      set.add(threadId);
      expected.set(projectId, set);
    };
    for (const p of s.projects()) claim(p.projectId, p.threadId);
    for (const b of s.all()) {
      claim(b.projectId, b.threadId);
      for (const w of s.workers(b.id)) claim(b.projectId, w.threadId);
    }
    const actual = s.claimedThreadIdsByProject();
    expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [projectId, threads] of expected) expect([...actual.get(projectId)!].sort()).toEqual([...threads].sort());
  });

  it("reads a project's open escalations, workers and parent keys in one query each", () => {
    const { s, binding } = store();
    // A parent in another project, an ended child, and a worker on each.
    const parent = add(s, "p1", 30);
    const child = s.create({ projectId: "p1", source: "linear", entityId: "uuid-31", entityKey: "ENG-31", url: null, title: null, kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: parent.id, phase: "Todo", stage: "spec" });
    s.patch(parent.id, { threadId: "thr_parent" });
    s.addWorker("thr_parent_worker", parent.id, "Parent work");
    s.addWorker("thr_child_worker", child.id, "Child work");
    const ended = add(s, "p1", 32);
    s.patch(ended.id, { endedAt: 2_000 });
    s.addWorker("thr_ended_worker", ended.id, "Ended work");
    const other = add(s, "p2", 33);
    s.addWorker("thr_other_worker", other.id, "Other work");
    s.escalate({ bindingId: binding.id, kind: "stuck", question: "Stuck", meanwhile: "Wait", route: "project", recommendation: null, projectId: "p1" });
    s.escalate({ bindingId: other.id, kind: "stuck", question: "Other stuck", meanwhile: "Wait", route: "project", recommendation: null, projectId: "p2" });

    expect(s.openEscalationsForProject("p1").map((x) => x.bindingId)).toEqual([binding.id]);
    expect(s.workersForProject("p1").map((w) => w.threadId).sort()).toEqual(["thr_child_worker", "thr_parent_worker"]);
    expect(s.parentKeysForProject("p1").get(child.id)).toBe("ENG-30");
    expect(s.parentKeysForProject("p1").get(parent.id)).toBeNull();
    // An ended binding is not in the open parent-key map.
    expect(s.parentKeysForProject("p1").has(ended.id)).toBe(false);
  });

  it("endedSince returns only the window, newest first, at most the limit, this project only", () => {
    const { s } = store();
    const ended = (n: number, at: number) => {
      const b = add(s, "p1", n);
      s.patch(b.id, { endedAt: at });
      return b;
    };
    ended(30, 3_000); // before a since of 4_000
    const newest = ended(31, 9_000);
    const older = ended(32, 7_000);
    const oldest = ended(33, 6_000);
    const other = add(s, "p2", 99);
    s.patch(other.id, { endedAt: 9_500 });

    expect(s.endedSince("p1", 4_000, 30).map((b) => b.key)).toEqual([newest.entityKey, older.entityKey, oldest.entityKey]);
    expect(s.endedSince("p1", 8_000, 30).map((b) => b.key)).toEqual([newest.entityKey]);
    expect(s.endedSince("p1", 0, 2).map((b) => b.key)).toEqual([newest.entityKey, older.entityKey]);
    expect(s.endedSince("p1", 10_000, 30)).toEqual([]);
  });

  it("bindingProjectIds names every project with a binding, without parsing one", () => {
    const { s } = store();
    add(s, "p2", 20);
    const ended = add(s, "p3", 21);
    s.patch(ended.id, { endedAt: 2_000 });
    // A project with only a steward row is not a binding project.
    s.patchProject("p4", { threadId: "thr_p4" });
    expect([...s.bindingProjectIds()].sort()).toEqual(["p1", "p2", "p3"]);
    expect(s.projectIds().sort()).toEqual(["p1", "p2", "p3", "p4"]);
  });

  it("openBindingIds lists only the project's open binding ids", () => {
    const { s, binding } = store();
    const ended = add(s, "p1", 21);
    s.patch(ended.id, { endedAt: 2_000 });
    add(s, "p2", 20);
    expect(s.openBindingIds("p1")).toEqual([binding.id]);
    expect(s.openBindingIds("p2")).toHaveLength(1);
  });
});

// BB-295: the sweep's two loops and the overview's counts read narrow rows; a
// mixed seed gives the same answer as the old `store.all` derivation.
describe("the sweep's narrow binding reads (BB-295)", () => {
  const add = (s: ReturnType<typeof store>["s"], projectId: string, n: number, kind: "ticket" | "ops" = "ticket") =>
    s.create({ projectId, source: kind === "ops" ? "ops" : "linear", entityId: `uuid-${n}`, entityKey: kind === "ops" ? `ops-${n}` : `ENG-${n}`, url: null, title: null, kind, playbook: kind === "ops" ? "ops-watch" : "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });

  it("openOfKind and endedOfKind match the old store.all filter on a mixed seed", () => {
    const { s } = store();
    const openOps = add(s, "p1", 1, "ops");
    const endedOps = add(s, "p1", 2, "ops");
    s.patch(endedOps.id, { endedAt: 5_000, endReason: "unconfigured" });
    const detachedOps = add(s, "p1", 3, "ops");
    s.patch(detachedOps.id, { endedAt: 6_000, endReason: "unconfigured", manualDetach: true });
    add(s, "p1", 4, "ticket");
    const endedTicket = add(s, "p1", 5, "ticket");
    s.patch(endedTicket.id, { endedAt: 7_000 });
    add(s, "p2", 6, "ops");

    expect(s.openOfKind("p1", "ops").map((b) => b.id)).toEqual([openOps.id]);
    expect(s.openOfKind("p1", "ops").map((b) => b.id)).toEqual(s.all("p1").filter((b) => b.kind === "ops" && b.endedAt === null).map((b) => b.id));
    // The ended read has no meaningful order for the sync; compare as sets.
    expect(s.endedOfKind("p1", "ops").map((b) => b.id).sort()).toEqual(s.all("p1").filter((b) => b.kind === "ops" && b.endedAt !== null).map((b) => b.id).sort());
    expect(s.endedOfKind("p1", "ops").map((b) => [b.entityId, b.endedAt, b.manualDetach]).sort()).toEqual([
      [endedOps.entityId, 5_000, false],
      [detachedOps.entityId, 6_000, true],
    ]);
  });

  it("heldBySwitchOff matches the old switchOffHeld derivation on a mixed seed", () => {
    const { s } = store();
    const seed = (n: number, fields: Partial<Binding>) => {
      const b = add(s, "p1", n);
      s.patch(b.id, fields);
      return b;
    };
    const heldOpen = seed(20, { ending: "disabled" });
    seed(21, { ending: "terminal" });
    const heldEnded = seed(22, { endedAt: 5_000, endReason: "disabled" });
    seed(23, { endedAt: 6_000, endReason: "disabled", manualDetach: true });
    seed(24, { endedAt: 7_000, endReason: "terminal" });
    const old = s.all("p1").filter((b) => (b.endedAt === null && b.ending === "disabled") || (b.endedAt !== null && b.endReason === "disabled" && !b.manualDetach)).map((b) => b.id);
    expect(s.heldBySwitchOff("p1").sort()).toEqual([heldOpen.id, heldEnded.id].sort());
    expect(s.heldBySwitchOff("p1").sort()).toEqual(old.sort());
  });

  it("bindingCount counts open and ended bindings, and nothing for an unknown project", () => {
    const { s } = store();
    const ended = add(s, "p1", 20, "ops");
    s.patch(ended.id, { endedAt: 5_000 });
    expect(s.bindingCount("p1")).toBe(2);
    expect(s.bindingCount("p2")).toBe(0);
  });
});

// BB-318: adoption keys on the one open binding for an entity, across every
// project on the server. An ended binding in one project must not block
// another project, and no two open bindings may claim the same entity.
describe("adoption claims (BB-318)", () => {
  const fields = (projectId: string) => ({
    projectId,
    source: "linear" as const,
    entityId: "uuid-318",
    entityKey: "ENG-318",
    url: null,
    title: "Move me",
    kind: "ticket" as const,
    playbook: "linear-tickets",
    playbookVersion: "v1",
    parentBindingId: null,
    phase: "Todo",
    stage: "spec" as const,
  });

  it("an issue moved between teams is adopted by the new project: an ended binding does not block it", () => {
    const { s } = store();
    const first = s.create(fields("p1"));
    s.patch(first.id, { endedAt: 2_000, endReason: "moved" });
    // The ended binding no longer answers the open-claims lookup, so p2 adopts.
    expect(s.openByEntity("linear", "uuid-318")).toBeNull();
    const second = s.createIfNoOpen(fields("p2"));
    expect(second).toMatchObject({ projectId: "p2", entityId: "uuid-318", endedAt: null });
    expect(s.openByEntity("linear", "uuid-318")?.id).toBe(second!.id);
    // `byEntity` prefers the open binding, so rings, sessions and approvals
    // act on the project that owns the entity now, not the old ended row.
    expect(s.byEntity("linear", "uuid-318")?.id).toBe(second!.id);
  });

  it("byEntity prefers the open binding, and otherwise the newest ended one", () => {
    const { s, advance } = store();
    const older = s.create(fields("p1"));
    s.patch(older.id, { endedAt: 2_000, endReason: "moved" });
    advance(1_000);
    const newer = s.create(fields("p2"));
    s.patch(newer.id, { endedAt: 4_000, endReason: "moved" });
    expect(s.byEntity("linear", "uuid-318")?.id).toBe(newer.id);
    const open = s.createIfNoOpen(fields("p3"));
    expect(s.byEntity("linear", "uuid-318")?.id).toBe(open!.id);
  });

  it("an ended binding in another project does not block adoption either", () => {
    const { s } = store();
    const old = s.create(fields("p2"));
    s.patch(old.id, { endedAt: 3_000, endReason: "detach" });
    expect(s.createIfNoOpen(fields("p1"))).not.toBeNull();
  });

  it("two live bindings for one entity are still refused", () => {
    const { s } = store();
    const first = s.create(fields("p1"));
    expect(s.openByEntity("linear", "uuid-318")?.id).toBe(first.id);
    // A second project cannot claim an entity another project already holds
    // open, and the refused call writes no row.
    expect(s.createIfNoOpen(fields("p2"))).toBeNull();
    expect(s.all().filter((b) => b.entityId === "uuid-318" && b.endedAt === null)).toHaveLength(1);
  });
});

describe("lessons", () => {
  it("are recorded pending with their source, and resolved once", () => {
    const { s, binding, advance } = store();
    const x = s.escalate({ bindingId: binding.id, kind: "decision", question: "New column?", meanwhile: "Wait.", route: "project", recommendation: null });
    const lesson = s.addLesson({ projectId: "p1", bindingId: binding.id, escalationId: x.id, file: "stewards/linear-tickets.md", text: "A new column read with SELECT * breaks the previous image.", scope: "procedure", branch: "refs/heads/guidance-thr_project" });
    expect(lesson).toMatchObject({
      id: expect.stringMatching(/^lsn_/u),
      projectId: "p1",
      bindingId: binding.id,
      escalationId: x.id,
      file: "stewards/linear-tickets.md",
      scope: "procedure",
      status: "pending",
      branch: "refs/heads/guidance-thr_project",
      mergeSha: null,
      createdAt: 1_000,
      resolvedAt: null,
    });
    expect(s.lessons("p1").map((l) => l.id)).toEqual([lesson.id]);
    expect(s.lessons("p2")).toEqual([]);
    expect(s.lessons("p1", true)).toHaveLength(1);

    advance(500);
    s.markLessonMerged(lesson.id, "a".repeat(40), "refs/heads/guidance-thr_project");
    expect(s.lesson(lesson.id)).toMatchObject({ status: "merged", mergeSha: "a".repeat(40), resolvedAt: 1_500 });
    expect(s.lessons("p1")).toEqual([]);
    expect(s.lessons("p1", true)).toHaveLength(1);
    expect(s.lesson(lesson.id)).toMatchObject({ tier: "promoted" });

    // Marking it merged again is idempotent and does not move resolved_at.
    s.markLessonMerged(lesson.id, "b".repeat(40), null);
    expect(s.lesson(lesson.id)).toMatchObject({ status: "merged", mergeSha: "b".repeat(40), resolvedAt: 1_500 });
  });

  it("are dropped with a note, and a dropped one is never pending again", () => {
    const { s, binding } = store();
    const lesson = s.addLesson({ projectId: "p1", bindingId: binding.id, escalationId: null, file: "AGENTS.md", text: "Who may direct a server.", scope: "boundary", branch: null });
    s.setLessonBranch(lesson.id, "refs/heads/guidance-thr_project");
    s.noteLesson(lesson.id, "Refused: changes files other than AGENTS.md.");
    expect(s.lesson(lesson.id)).toMatchObject({ branch: "refs/heads/guidance-thr_project", note: "Refused: changes files other than AGENTS.md." });
    s.markLessonDropped(lesson.id, "Dropped on the Stewards page.");
    expect(s.lesson(lesson.id)).toMatchObject({ status: "dropped", tier: "retired", resolvedAt: expect.any(Number) });
    expect(s.lessons("p1")).toEqual([]);
  });

  it("record which lesson a newer one supersedes", () => {
    const { s, binding } = store();
    const older = s.addLesson({ projectId: "p1", bindingId: binding.id, escalationId: null, file: "AGENTS.md", text: "The old rule.", scope: "procedure", branch: null });
    const newer = s.addLesson({ projectId: "p1", bindingId: binding.id, escalationId: null, file: "AGENTS.md", text: "The new rule.", scope: "procedure", branch: null, supersedes: older.id });
    expect(s.lesson(older.id)).toMatchObject({ supersededBy: newer.id });
    expect(s.lesson(newer.id)).toMatchObject({ supersededBy: null });
  });
});

describe("lesson citation counts (BB-35 step 2)", () => {
  const second = (s: ReturnType<typeof store>["s"]) =>
    s.create({ projectId: "p1", source: "linear", entityId: "uuid-13", entityKey: "ENG-13", url: null, title: "Other", kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });
  const lesson = (s: ReturnType<typeof store>["s"], projectId = "p1") => s.addLesson({ projectId, bindingId: null, escalationId: null, file: "AGENTS.md", text: "A rule.", scope: "procedure", branch: null });

  it("count hits once per distinct binding, refresh lastCitedAt, and ignore unknown ids", () => {
    const { s, binding, advance } = store();
    const l = lesson(s);
    const other = second(s);
    expect(l).toMatchObject({ hits: 0, corrections: 0, lastCitedAt: null, citedBindings: [] });

    const first = s.recordCitations("p1", [l.id], binding.id);
    expect(first.unknown).toEqual([]);
    expect(first.cited).toMatchObject([{ id: l.id, hits: 1, lastCitedAt: 1_000, citedBindings: [binding.id] }]);

    // The same binding again is not a new hit, but it does refresh the time.
    advance(500);
    expect(s.recordCitations("p1", [l.id], binding.id).cited).toMatchObject([{ hits: 1, lastCitedAt: 1_500 }]);

    // A different binding is a second hit.
    advance(500);
    expect(s.recordCitations("p1", [l.id], other.id).cited).toMatchObject([{ hits: 2, citedBindings: [binding.id, other.id] }]);

    // Unknown and other-project ids never count.
    const stranger = lesson(s, "p2");
    const unknown = s.recordCitations("p1", ["lsn_nope", stranger.id], binding.id);
    expect(unknown).toEqual({ cited: [], unknown: ["lsn_nope", stranger.id] });
    expect(s.lesson(stranger.id)).toMatchObject({ hits: 0 });

    // A citation with no binding counts once for the project.
    expect(s.recordCitations("p1", [l.id], null).cited).toMatchObject([{ hits: 3, citedBindings: [binding.id, other.id, "project:p1"] }]);
    expect(s.recordCitations("p1", [l.id], null).cited).toMatchObject([{ hits: 3 }]);
  });

  it("count corrections once each, and keep them on the escalation's citations", () => {
    const { s, binding } = store();
    const l = lesson(s);
    const x = s.escalate({ bindingId: binding.id, kind: "decision", question: "Q", meanwhile: "m", route: "user", recommendation: "Do it." });
    expect(s.escalation(x.id)).toMatchObject({ citedLessons: [], correctionsCounted: false });
    s.setEscalationCitations(x.id, [l.id, l.id]);
    expect(s.escalation(x.id)).toMatchObject({ citedLessons: [l.id] });
    s.recordCorrections([l.id, l.id]);
    expect(s.lesson(l.id)).toMatchObject({ corrections: 1 });
    s.recordCorrections([l.id]);
    expect(s.lesson(l.id)).toMatchObject({ corrections: 2 });
    s.markEscalationCorrected(x.id);
    expect(s.escalation(x.id)).toMatchObject({ correctionsCounted: true });
  });

  it("fails closed: a lesson with no scope or an unknown one reads as boundary", () => {
    expect(lessonScope(null)).toBe("boundary");
    expect(lessonScope(undefined)).toBe("boundary");
    expect(lessonScope("procedure")).toBe("procedure");
    expect(lessonScope("anything-else")).toBe("boundary");
  });

  it("migrates losslessly: an existing lesson keeps its values and gets the counters at zero", () => {
    const db = new Database(":memory:");
    for (const sql of BASE_MIGRATIONS) db.exec(sql);
    for (const sql of CHAIN_MIGRATIONS) db.exec(sql);
    db.exec(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, created_at)
             VALUES ('bnd_1', 'p1', 'linear', 'uuid-12', 'ENG-12', 'ticket', 'linear-tickets', 'v1', 1000)`);
    db.exec(`INSERT INTO lessons (id, project_id, binding_id, escalation_id, file, text, scope, status, branch, merge_sha, note, created_at, updated_at, resolved_at)
             VALUES ('lsn_old', 'p1', 'bnd_1', NULL, 'AGENTS.md', 'An old rule.', 'boundary', 'pending', 'refs/heads/guidance-thr_x', NULL, 'kept', 1000, 1100, NULL)`);
    for (const sql of LESSON_COUNTER_MIGRATIONS) db.exec(sql);
    for (const sql of LESSON_TIER_MIGRATIONS) db.exec(sql);
    for (const sql of WORKER_CHECK_MIGRATIONS) db.exec(sql);
    for (const sql of RATIONALE_MIGRATIONS) db.exec(sql);
    for (const sql of VALIDATION_MIGRATIONS) db.exec(sql);
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    for (const sql of LESSON_PR_MIGRATIONS) db.exec(sql);
    for (const sql of PULL_WATCH_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 2000);
    expect(s.lesson("lsn_old")).toMatchObject({
      id: "lsn_old",
      projectId: "p1",
      bindingId: "bnd_1",
      file: "AGENTS.md",
      text: "An old rule.",
      scope: "boundary",
      status: "pending",
      tier: "trial",
      tierAt: 1_000,
      clusterKey: null,
      supersededBy: null,
      branch: "refs/heads/guidance-thr_x",
      note: "kept",
      createdAt: 1_000,
      updatedAt: 1_100,
      hits: 0,
      corrections: 0,
      lastCitedAt: null,
      citedBindings: [],
    });
    // The old columns are all still there; nothing was dropped or renamed.
    const columns = (db.prepare("PRAGMA table_info(lessons)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["id", "project_id", "binding_id", "escalation_id", "file", "text", "scope", "status", "branch", "merge_sha", "note", "created_at", "updated_at", "resolved_at", "hits", "corrections", "last_cited_at", "cited_bindings", "tier", "tier_at", "cluster_key", "superseded_by", "validated_at", "validation_filed_at"]));
  });
});

describe("the lesson tier migration (BB-35 step 3)", () => {
  const legacy = () => {
    const db = new Database(":memory:");
    for (const sql of [...BASE_MIGRATIONS, ...CHAIN_MIGRATIONS, ...LESSON_COUNTER_MIGRATIONS]) db.exec(sql);
    db.exec(`INSERT INTO lessons (id, project_id, binding_id, escalation_id, file, text, scope, status, branch, merge_sha, note, created_at, updated_at, resolved_at)
             VALUES ('lsn_pending', 'p1', NULL, NULL, 'AGENTS.md', 'A.', 'procedure', 'pending', NULL, NULL, NULL, 1000, 1000, NULL),
                    ('lsn_merged', 'p1', NULL, NULL, 'AGENTS.md', 'B.', 'procedure', 'merged', NULL, 'abc', NULL, 1100, 1100, 1200),
                    ('lsn_dropped', 'p1', NULL, NULL, 'AGENTS.md', 'C.', 'procedure', 'dropped', NULL, NULL, NULL, 1300, 1300, 1400)`);
    for (const sql of LESSON_TIER_MIGRATIONS) db.exec(sql);
    for (const sql of WORKER_CHECK_MIGRATIONS) db.exec(sql);
    for (const sql of RATIONALE_MIGRATIONS) db.exec(sql);
    for (const sql of VALIDATION_MIGRATIONS) db.exec(sql);
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    for (const sql of LESSON_PR_MIGRATIONS) db.exec(sql);
    for (const sql of PULL_WATCH_MIGRATIONS) db.exec(sql);
    return db;
  };

  it("maps pending, merged and dropped onto trial, promoted and retired, keeping every old value", () => {
    const s = createStore(legacy(), () => 5000);
    expect(s.lesson("lsn_pending")).toMatchObject({ tier: "trial", tierAt: 1_000, status: "pending" });
    expect(s.lesson("lsn_merged")).toMatchObject({ tier: "promoted", status: "merged", mergeSha: "abc", resolvedAt: 1_200 });
    expect(s.lesson("lsn_dropped")).toMatchObject({ tier: "retired", status: "dropped", resolvedAt: 1_400 });
  });

  it("is idempotent: re-running the tier remap does not clobber a tier a transition set", () => {
    const db = legacy();
    const s = createStore(db, () => 5000);
    // The nightly pass promotes a lesson whose file state is still pending.
    s.setLessonTier("lsn_pending", "promoted");
    const remap = LESSON_TIER_MIGRATIONS.find((sql) => sql.startsWith("UPDATE lessons SET tier = CASE"))!;
    db.exec(remap);
    expect(s.lesson("lsn_pending")).toMatchObject({ tier: "promoted", status: "pending" });
    expect(s.lesson("lsn_merged")).toMatchObject({ tier: "promoted" });
    expect(s.lesson("lsn_dropped")).toMatchObject({ tier: "retired" });
  });

  it("is appended at the end of MIGRATIONS, so a shipped statement index is never reused", () => {
    // `bb.storage.migrate` records each statement by index and refuses a changed
    // one; a group spliced in mid-array would fail every live database on load.
    // BB-35 step 4 appended the rationale group, step 5 the validation group,
    // step 6 the guidance group, BB-83 the idle group, BB-77 the approval
    // marker group, and BB-97 the actor rename group, after this one. The
    // slices stop at the actor group so this test still checks its own order.
    expect(beforeActorMigrations.slice(-APPROVAL_MARKER_MIGRATIONS.length)).toEqual([...APPROVAL_MARKER_MIGRATIONS]);
    expect(beforeActorMigrations.slice(-(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length), -APPROVAL_MARKER_MIGRATIONS.length)).toEqual([...IDLE_MIGRATIONS]);
    expect(beforeActorMigrations.slice(-(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length + GUIDANCE_MIGRATIONS.length), -(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length))).toEqual([...GUIDANCE_MIGRATIONS]);
    expect(beforeActorMigrations.slice(-(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length + GUIDANCE_MIGRATIONS.length + VALIDATION_MIGRATIONS.length), -(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length + GUIDANCE_MIGRATIONS.length))).toEqual([...VALIDATION_MIGRATIONS]);
    const afterTier = APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length + GUIDANCE_MIGRATIONS.length + VALIDATION_MIGRATIONS.length + RATIONALE_MIGRATIONS.length;
    expect(beforeActorMigrations.slice(-(afterTier + LESSON_TIER_MIGRATIONS.length), -afterTier)).toEqual([...LESSON_TIER_MIGRATIONS]);
  });
});

describe("the actor rename migration (BB-97)", () => {
  // The pre-rename build parsed `status` with this schema through the same
  // `json()` helper (a safeParse inside try/catch, falling back to null). A
  // migrated `user` row must read back as no status there, never throw. It has
  // the old `blockedOn` key and no `waitingOn`, as the pre-BB-109 build did.
  const preRenameStatusSchema = statusRecordSchema.omit({ waitingOn: true }).extend({ actor: z.enum(["me", "steward", "other"]), blockedOn: z.string().nullable() });
  const readAsOldBuild = (raw: string | null) => {
    if (raw === null) return null;
    try {
      const parsed = preRenameStatusSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };

  /** A database as the pre-rename build left it, with the actor migration not yet applied. */
  const legacy = () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS.slice(0, MIGRATIONS.indexOf(ACTOR_MIGRATIONS[0]!))) db.exec(sql);
    // The current store prepares its lesson-PR statement, so the column has to
    // exist; it is not part of what this test exercises.
    for (const sql of LESSON_PR_MIGRATIONS) db.exec(sql);
    for (const sql of PULL_WATCH_MIGRATIONS) db.exec(sql);
    return db;
  };
  const insert = (db: ReturnType<typeof legacy>, id: string, key: string, status: string | null) =>
    db.prepare(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, status, created_at)
                VALUES (?, 'p1', 'linear', ?, ?, 'ticket', 'linear-tickets', 'v1', ?, 1000)`).run(id, `uuid-${id}`, key, status);
  const actor = (s: ReturnType<typeof createStore>, key: string) => s.find(key, "p1")!.status!.actor;

  it("rewrites `me` to `user` in the stored status, leaving the rest of the record alone", () => {
    const db = legacy();
    // A pre-BB-109 record carries `blockedOn`; it reads back as `waitingOn`.
    insert(db, "bnd_1", "ENG-12", JSON.stringify({ phase: "In Review", summary: "Waiting.", nextAction: "On the next deployment wake, re-run the carries check", actor: "me", blockedOn: "a production deployment", requeueAfterMs: null, conditions: ["a condition"], resources: { workers: ["thr_w1"], pullRequests: [], children: [] }, at: 1_000 }));
    for (const sql of ACTOR_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 2_000);
    expect(s.find("ENG-12", "p1")!.status).toEqual({ phase: "In Review", summary: "Waiting.", nextAction: "On the next deployment wake, re-run the carries check", actor: "user", waitingOn: "a production deployment", requeueAfterMs: null, conditions: ["a condition"], resources: { workers: ["thr_w1"], pullRequests: [], children: [] }, roundHeadSha: null, at: 1_000 });
  });

  it("is idempotent, and leaves `steward` and `other` untouched", () => {
    const db = legacy();
    insert(db, "bnd_me", "ENG-12", JSON.stringify({ phase: "x", summary: "y", nextAction: "z", actor: "me", blockedOn: null, requeueAfterMs: null, conditions: [], resources: { workers: [], pullRequests: [], children: [] }, at: 1 }));
    insert(db, "bnd_steward", "ENG-13", JSON.stringify({ phase: "x", summary: "y", nextAction: "z", actor: "steward", blockedOn: null, requeueAfterMs: null, conditions: [], resources: { workers: [], pullRequests: [], children: [] }, at: 2 }));
    insert(db, "bnd_other", "ENG-14", JSON.stringify({ phase: "x", summary: "y", nextAction: "z", actor: "other", blockedOn: null, requeueAfterMs: null, conditions: [], resources: { workers: [], pullRequests: [], children: [] }, at: 3 }));
    for (const sql of ACTOR_MIGRATIONS) db.exec(sql);
    // A second run matches nothing and changes nothing.
    for (const sql of ACTOR_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 2_000);
    expect(actor(s, "ENG-12")).toBe("user");
    expect(actor(s, "ENG-13")).toBe("steward");
    expect(actor(s, "ENG-14")).toBe("other");
  });

  it("a pre-rename build reads a migrated row as no status, never throwing (rollback)", () => {
    const db = legacy();
    insert(db, "bnd_1", "ENG-12", JSON.stringify({ phase: "x", summary: "y", nextAction: "z", actor: "me", blockedOn: null, requeueAfterMs: null, conditions: [], resources: { workers: [], pullRequests: [], children: [] }, at: 1 }));
    for (const sql of ACTOR_MIGRATIONS) db.exec(sql);
    const raw = (db.prepare("SELECT status FROM bindings WHERE id = 'bnd_1'").get() as { status: string }).status;
    expect(JSON.parse(raw).actor).toBe("user");
    expect(() => readAsOldBuild(raw)).not.toThrow();
    expect(readAsOldBuild(raw)).toBeNull();
  });

  it("leaves a malformed status alone rather than making the migration throw", () => {
    const db = legacy();
    insert(db, "bnd_1", "ENG-12", "not json");
    expect(() => {
      for (const sql of ACTOR_MIGRATIONS) db.exec(sql);
    }).not.toThrow();
    expect((db.prepare("SELECT status FROM bindings WHERE id = 'bnd_1'").get() as { status: string }).status).toBe("not json");
  });

  it("is appended at the end of MIGRATIONS, so a shipped statement index is never reused", () => {
    // Newest group first; each sits immediately before the one appended after
    // it. BB-164 appended the pull-watch group after BB-184's server settings,
    // and BB-215's stack group follows it (migrations.test.ts pins the whole
    // list, this only checks the group order).
    // BB-256 appended the merge-hold group after BB-255's wake-retry group,
    // BB-264 appended the retarget-pulls column after that, BB-287 appended the
    // stacked-pull columns after that, BB-293 appended the shadow
    // assessment and divergence-log tables after that, BB-294 appended the
    // ended-read index after that, BB-300 slice 4 appended the stand-up table
    // after that, its rename follows, BB-303 appended the scope column
    // after that, BB-307 appended the delegation log after that, BB-312
    // appended the completed flag after that, BB-314 appended the
    // Alertmanager look column after that, BB-327 appended the delegate-set
    // and reviewer-request tables after that, BB-329 appended the worker park
    // column after that, BB-334 appended the backlog look column after that,
    // and BB-328 appended the check-findings table after that. BB-334's
    // snapshot column followed, BB-333's typed wait column after that, and
    // BB-335's non-action column after that. BB-333 PR 2's wait-divergence
    // table followed, BB-328 Part 2's playbook-refresh table after that, and
    // BB-341's backlog-writes ledger after that, and BB-351's wait-budget
    // columns after that. BB-354's wait-slacked column followed, and BB-358's
    // learned-Slack tables are the newest. BB-406's initiative idle column
    // followed, BB-409's reviewer-round-delivered column after that, and
    // BB-412's composed-resource columns after that. BB-419's triage-occurrence
    // table is now the newest.
    const groups = [TRIAGE_OCCURRENCE_MIGRATIONS, COMPOSED_RESOURCE_MIGRATIONS, REVIEWER_ROUND_DELIVER_MIGRATIONS, INITIATIVE_IDLE_MIGRATIONS, REVIEWER_ROUND_WAKE_MIGRATIONS, REHOME_MARK_MIGRATIONS, HANDOFF_MIGRATIONS, ESCALATION_REWAKE_MIGRATIONS, LOCAL_TICKET_MIGRATIONS, LEARNED_SLACK_MIGRATIONS, WAIT_SLACK_MIGRATIONS, WAIT_BUDGET_MIGRATIONS, BACKLOG_WRITE_MIGRATIONS, PLAYBOOK_REFRESH_MIGRATIONS, WAIT_DIVERGENCE_MIGRATIONS, NON_ACTION_MIGRATIONS, TYPED_WAIT_MIGRATIONS, BACKLOG_SNAPSHOT_MIGRATIONS, CHECK_FINDING_MIGRATIONS, BACKLOG_LOOK_MIGRATIONS, WORKER_PARK_MIGRATIONS, REVIEWER_REQUEST_MIGRATIONS, PULL_REQUESTER_MIGRATIONS, ALERTMANAGER_LOOK_MIGRATIONS, STANDUP_COMPLETED_MIGRATIONS, STANDUP_DELEGATION_MIGRATIONS, STANDUP_BINDING_MIGRATIONS, STANDUP_MIGRATIONS, HUDDLE_MIGRATIONS, ENDED_READ_MIGRATIONS, ASSESSMENT_MIGRATIONS, STACKED_PULLS_MIGRATIONS, RETARGET_PULLS_MIGRATIONS, MERGE_BEHIND_MIGRATIONS, WAKE_RETRY_MIGRATIONS, DATED_WAIT_MIGRATIONS, ASSUMPTION_MIGRATIONS, WORKER_STOP_REASON_MIGRATIONS, DEPS_DECISION_MIGRATIONS, ESCALATION_ROUTE_MIGRATIONS, STACK_MIGRATIONS, PULL_WATCH_MIGRATIONS, SERVER_SETTINGS_MIGRATIONS, WAKE_SOURCE_MIGRATIONS, REVIEWER_MODEL_MIGRATIONS, LESSON_PR_MIGRATIONS, ACTOR_MIGRATIONS, APPROVAL_MARKER_MIGRATIONS];
    let end = MIGRATIONS.length;
    for (const group of groups) {
      expect(MIGRATIONS.slice(end - group.length, end)).toEqual([...group]);
      end -= group.length;
    }
  });
});

describe("the escalation route rename migration (BB-209)", () => {
  // The pre-rename build typed the route as `steward | parent | project | me`
  // and read it with `String(r.route) as EscalationRoute`; nothing validated
  // it, so a migrated `user` row is an unrecognised route there, never a
  // parse error.
  const preRenameRoutes = ["steward", "parent", "project", "me"] as const;
  const readAsOldBuild = (route: string): (typeof preRenameRoutes)[number] | "unknown" =>
    (preRenameRoutes as readonly string[]).includes(route) ? (route as (typeof preRenameRoutes)[number]) : "unknown";

  /** A database as the pre-rename build left it, with the route migration not yet applied. */
  const legacy = () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS.slice(0, MIGRATIONS.indexOf(ESCALATION_ROUTE_MIGRATIONS[0]!))) db.exec(sql);
    db.exec(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, created_at)
             VALUES ('bnd_1', 'p1', 'linear', 'uuid-12', 'ENG-12', 'ticket', 'linear-tickets', 'v1', 1000)`);
    return db;
  };
  const insert = (db: ReturnType<typeof legacy>, id: string, route: string, question = "Q?") =>
    db.prepare(`INSERT INTO escalations (id, binding_id, kind, question, meanwhile, route, status, created_at)
                VALUES (?, 'bnd_1', 'decision', ?, 'Wait.', ?, 'open', 1000)`).run(id, question, route);
  const routeOf = (db: ReturnType<typeof legacy>, id: string) => (db.prepare("SELECT route FROM escalations WHERE id = ?").get(id) as { route: string }).route;

  it("rewrites `me` to `user`, leaves other routes and columns alone, and is idempotent", () => {
    const db = legacy();
    insert(db, "esc_me", "me");
    insert(db, "esc_project", "project", "Keep?");
    for (const sql of ESCALATION_ROUTE_MIGRATIONS) db.exec(sql);
    for (const sql of DEPS_DECISION_MIGRATIONS) db.exec(sql);
    // A second run matches nothing and changes nothing.
    for (const sql of ESCALATION_ROUTE_MIGRATIONS) db.exec(sql);
    expect(routeOf(db, "esc_me")).toBe("user");
    expect(routeOf(db, "esc_project")).toBe("project");
    // No other column moved.
    expect(db.prepare("SELECT * FROM escalations WHERE id = 'esc_me'").get()).toMatchObject({ binding_id: "bnd_1", kind: "decision", question: "Q?", meanwhile: "Wait.", status: "open", created_at: 1000 });
  });

  it("a pre-rename build reads a migrated row as an unrecognised route, never throwing (rollback)", () => {
    const db = legacy();
    insert(db, "esc_me", "me");
    for (const sql of ESCALATION_ROUTE_MIGRATIONS) db.exec(sql);
    for (const sql of DEPS_DECISION_MIGRATIONS) db.exec(sql);
    const route = routeOf(db, "esc_me");
    expect(route).toBe("user");
    expect(() => readAsOldBuild(route)).not.toThrow();
    expect(readAsOldBuild(route)).toBe("unknown");
  });

  it("stores a route a caller still passes as `me` as `user`, logging one line", () => {
    const logs: string[] = [];
    const db = legacy();
    for (const sql of ESCALATION_ROUTE_MIGRATIONS) db.exec(sql);
    for (const sql of DEPS_DECISION_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 2000, { log: (m) => logs.push(m) });
    const x = s.escalate({ bindingId: "bnd_1", kind: "decision", question: "Q?", meanwhile: "Wait.", route: "me", recommendation: null, projectId: "p1" });
    expect(x.route).toBe("user");
    expect(logs.filter((m) => m.includes('route "me" is renamed to "user"'))).toHaveLength(1);
    // The canonical value stores as `user` and logs nothing.
    const y = s.escalate({ bindingId: "bnd_1", kind: "decision", question: "Q2?", meanwhile: "Wait.", route: "user", recommendation: null, projectId: "p1" });
    expect(y.route).toBe("user");
    expect(logs).toHaveLength(1);
  });

  it("reroutes an alias `me` to `user`, logging once", () => {
    const logs: string[] = [];
    const db = legacy();
    for (const sql of ESCALATION_ROUTE_MIGRATIONS) db.exec(sql);
    for (const sql of DEPS_DECISION_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 2000, { log: (m) => logs.push(m) });
    const x = s.escalate({ bindingId: "bnd_1", kind: "decision", question: "Q?", meanwhile: "Wait.", route: "project", recommendation: null, projectId: "p1" });
    expect(s.reroute(x.id, "me", null)).toBe(true);
    expect(s.escalation(x.id)!.route).toBe("user");
    expect(logs.filter((m) => m.includes('route "me" is renamed to "user"'))).toHaveLength(1);
  });

  it("is appended at the end of MIGRATIONS, so a shipped statement index is never reused", () => {
    // The deps-decision group (the adoption-decision table and the fingerprint
    // provenance column) was appended after this one, BB-242's
    // worker-stop-reason column after that, BB-251's assumptions table after
    // that, BB-247's dated-wait columns after that, BB-255's wake-retry
    // columns after that, BB-256's merge-hold column after that, BB-264's
    // retarget-pulls column after that, BB-287's stacked-pull columns after
    // that, BB-293's shadow-assessment tables after that, BB-294's
    // ended-read index after that, BB-300 slice 4's huddle table after that,
    // its rename to the stand-up table after that, BB-303's scope column
    // after that, BB-307's delegation log after that, BB-312's completed
    // flag after that, BB-314's Alertmanager look column after that,
    // BB-327's delegate-set and reviewer-request tables after that, BB-329's
    // worker park column after that, BB-334's backlog look column after that,
    // BB-328's check-findings table after that, BB-334's backlog snapshot
    // column after that, and BB-333's typed wait column after that. BB-335's
    // non-action column is last but for BB-333 PR 2's wait-divergence table.
    const withoutTriageOccurrences = MIGRATIONS.slice(0, -TRIAGE_OCCURRENCE_MIGRATIONS.length);
    expect(MIGRATIONS.slice(-TRIAGE_OCCURRENCE_MIGRATIONS.length)).toEqual([...TRIAGE_OCCURRENCE_MIGRATIONS]);
    const withoutComposedResources = withoutTriageOccurrences.slice(0, -COMPOSED_RESOURCE_MIGRATIONS.length);
    expect(withoutTriageOccurrences.slice(-COMPOSED_RESOURCE_MIGRATIONS.length)).toEqual([...COMPOSED_RESOURCE_MIGRATIONS]);
    const withoutRoundDeliver = withoutComposedResources.slice(0, -REVIEWER_ROUND_DELIVER_MIGRATIONS.length);
    expect(withoutComposedResources.slice(-REVIEWER_ROUND_DELIVER_MIGRATIONS.length)).toEqual([...REVIEWER_ROUND_DELIVER_MIGRATIONS]);
    const withoutInitiativeIdle = withoutRoundDeliver.slice(0, -INITIATIVE_IDLE_MIGRATIONS.length);
    expect(withoutRoundDeliver.slice(-INITIATIVE_IDLE_MIGRATIONS.length)).toEqual([...INITIATIVE_IDLE_MIGRATIONS]);
    const withoutReviewerRoundWake = withoutInitiativeIdle.slice(0, -REVIEWER_ROUND_WAKE_MIGRATIONS.length);
    expect(withoutInitiativeIdle.slice(-REVIEWER_ROUND_WAKE_MIGRATIONS.length)).toEqual([...REVIEWER_ROUND_WAKE_MIGRATIONS]);
    const withoutRehomeMark = withoutReviewerRoundWake.slice(0, -REHOME_MARK_MIGRATIONS.length);
    expect(withoutReviewerRoundWake.slice(-REHOME_MARK_MIGRATIONS.length)).toEqual([...REHOME_MARK_MIGRATIONS]);
    const withoutHandoff = withoutRehomeMark.slice(0, -HANDOFF_MIGRATIONS.length);
    expect(withoutRehomeMark.slice(-HANDOFF_MIGRATIONS.length)).toEqual([...HANDOFF_MIGRATIONS]);
    const withoutEscalationRewake = withoutHandoff.slice(0, -ESCALATION_REWAKE_MIGRATIONS.length);
    expect(withoutHandoff.slice(-ESCALATION_REWAKE_MIGRATIONS.length)).toEqual([...ESCALATION_REWAKE_MIGRATIONS]);
    const withoutLocal = withoutEscalationRewake.slice(0, -LOCAL_TICKET_MIGRATIONS.length);
    const withoutLearnedSlack = withoutLocal.slice(0, -LEARNED_SLACK_MIGRATIONS.length);
    expect(withoutLocal.slice(-LEARNED_SLACK_MIGRATIONS.length)).toEqual([...LEARNED_SLACK_MIGRATIONS]);
    const withoutWaitSlack = withoutLearnedSlack.slice(0, -WAIT_SLACK_MIGRATIONS.length);
    expect(withoutLearnedSlack.slice(-WAIT_SLACK_MIGRATIONS.length)).toEqual([...WAIT_SLACK_MIGRATIONS]);
    const withoutWaitBudget = withoutWaitSlack.slice(0, -WAIT_BUDGET_MIGRATIONS.length);
    expect(withoutWaitSlack.slice(-WAIT_BUDGET_MIGRATIONS.length)).toEqual([...WAIT_BUDGET_MIGRATIONS]);
    const withoutBacklogWrites = withoutWaitBudget.slice(0, -BACKLOG_WRITE_MIGRATIONS.length);
    expect(withoutWaitBudget.slice(-BACKLOG_WRITE_MIGRATIONS.length)).toEqual([...BACKLOG_WRITE_MIGRATIONS]);
    const withoutPlaybookRefresh = withoutBacklogWrites.slice(0, -PLAYBOOK_REFRESH_MIGRATIONS.length);
    expect(withoutBacklogWrites.slice(-PLAYBOOK_REFRESH_MIGRATIONS.length)).toEqual([...PLAYBOOK_REFRESH_MIGRATIONS]);
    const withoutWaitDivergence = withoutPlaybookRefresh.slice(0, -WAIT_DIVERGENCE_MIGRATIONS.length);
    expect(withoutPlaybookRefresh.slice(-WAIT_DIVERGENCE_MIGRATIONS.length)).toEqual([...WAIT_DIVERGENCE_MIGRATIONS]);
    const withoutNonAction = withoutWaitDivergence.slice(0, -NON_ACTION_MIGRATIONS.length);
    expect(withoutWaitDivergence.slice(-NON_ACTION_MIGRATIONS.length)).toEqual([...NON_ACTION_MIGRATIONS]);
    const withoutTypedWait = withoutNonAction.slice(0, -TYPED_WAIT_MIGRATIONS.length);
    expect(withoutNonAction.slice(-TYPED_WAIT_MIGRATIONS.length)).toEqual([...TYPED_WAIT_MIGRATIONS]);
    const withoutBacklogSnapshot = withoutTypedWait.slice(0, -BACKLOG_SNAPSHOT_MIGRATIONS.length);
    expect(withoutTypedWait.slice(-BACKLOG_SNAPSHOT_MIGRATIONS.length)).toEqual([...BACKLOG_SNAPSHOT_MIGRATIONS]);
    const withoutCheckFindings = withoutBacklogSnapshot.slice(0, -CHECK_FINDING_MIGRATIONS.length);
    expect(withoutBacklogSnapshot.slice(-CHECK_FINDING_MIGRATIONS.length)).toEqual([...CHECK_FINDING_MIGRATIONS]);
    const withoutBacklogLook = withoutCheckFindings.slice(0, -BACKLOG_LOOK_MIGRATIONS.length);
    expect(withoutCheckFindings.slice(-BACKLOG_LOOK_MIGRATIONS.length)).toEqual([...BACKLOG_LOOK_MIGRATIONS]);
    const withoutWorkerPark = withoutBacklogLook.slice(0, -WORKER_PARK_MIGRATIONS.length);
    expect(withoutBacklogLook.slice(-WORKER_PARK_MIGRATIONS.length)).toEqual([...WORKER_PARK_MIGRATIONS]);
    const withoutReviewerRequests = withoutWorkerPark.slice(0, -REVIEWER_REQUEST_MIGRATIONS.length);
    expect(withoutWorkerPark.slice(-REVIEWER_REQUEST_MIGRATIONS.length)).toEqual([...REVIEWER_REQUEST_MIGRATIONS]);
    const withoutPullRequesters = withoutReviewerRequests.slice(0, -PULL_REQUESTER_MIGRATIONS.length);
    expect(withoutReviewerRequests.slice(-PULL_REQUESTER_MIGRATIONS.length)).toEqual([...PULL_REQUESTER_MIGRATIONS]);
    const withoutAlertmanagerLook = withoutPullRequesters.slice(0, -ALERTMANAGER_LOOK_MIGRATIONS.length);
    expect(withoutPullRequesters.slice(-ALERTMANAGER_LOOK_MIGRATIONS.length)).toEqual([...ALERTMANAGER_LOOK_MIGRATIONS]);
    const withoutCompleted = withoutAlertmanagerLook.slice(0, -STANDUP_COMPLETED_MIGRATIONS.length);
    expect(withoutAlertmanagerLook.slice(-STANDUP_COMPLETED_MIGRATIONS.length)).toEqual([...STANDUP_COMPLETED_MIGRATIONS]);
    const withoutDelegations = withoutCompleted.slice(0, -STANDUP_DELEGATION_MIGRATIONS.length);
    expect(withoutCompleted.slice(-STANDUP_DELEGATION_MIGRATIONS.length)).toEqual([...STANDUP_DELEGATION_MIGRATIONS]);
    const withoutBinding = withoutDelegations.slice(0, -STANDUP_BINDING_MIGRATIONS.length);
    expect(withoutDelegations.slice(-STANDUP_BINDING_MIGRATIONS.length)).toEqual([...STANDUP_BINDING_MIGRATIONS]);
    const withHuddle = withoutBinding.slice(0, -STANDUP_MIGRATIONS.length);
    expect(withoutBinding.slice(-STANDUP_MIGRATIONS.length)).toEqual([...STANDUP_MIGRATIONS]);
    const withStandup = withHuddle.slice(0, -HUDDLE_MIGRATIONS.length);
    expect(withHuddle.slice(-HUDDLE_MIGRATIONS.length)).toEqual([...HUDDLE_MIGRATIONS]);
    const withEnded = withStandup.slice(0, -ENDED_READ_MIGRATIONS.length);
    expect(withStandup.slice(-ENDED_READ_MIGRATIONS.length)).toEqual([...ENDED_READ_MIGRATIONS]);
    const withAssessment = withEnded.slice(0, -ASSESSMENT_MIGRATIONS.length);
    expect(withEnded.slice(-ASSESSMENT_MIGRATIONS.length)).toEqual([...ASSESSMENT_MIGRATIONS]);
    const withStacked = withAssessment.slice(0, -STACKED_PULLS_MIGRATIONS.length);
    expect(withAssessment.slice(-STACKED_PULLS_MIGRATIONS.length)).toEqual([...STACKED_PULLS_MIGRATIONS]);
    const withRetarget = withStacked.slice(0, -RETARGET_PULLS_MIGRATIONS.length);
    expect(withStacked.slice(-RETARGET_PULLS_MIGRATIONS.length)).toEqual([...RETARGET_PULLS_MIGRATIONS]);
    const withMergeBehind = withRetarget.slice(0, -MERGE_BEHIND_MIGRATIONS.length);
    expect(withRetarget.slice(-MERGE_BEHIND_MIGRATIONS.length)).toEqual([...MERGE_BEHIND_MIGRATIONS]);
    const withWakeRetry = withMergeBehind.slice(0, -WAKE_RETRY_MIGRATIONS.length);
    expect(withMergeBehind.slice(-WAKE_RETRY_MIGRATIONS.length)).toEqual([...WAKE_RETRY_MIGRATIONS]);
    const withDated = withWakeRetry.slice(0, -DATED_WAIT_MIGRATIONS.length);
    expect(withWakeRetry.slice(-DATED_WAIT_MIGRATIONS.length)).toEqual([...DATED_WAIT_MIGRATIONS]);
    const withAssumptions = withDated.slice(0, -ASSUMPTION_MIGRATIONS.length);
    expect(withDated.slice(-ASSUMPTION_MIGRATIONS.length)).toEqual([...ASSUMPTION_MIGRATIONS]);
    const tail = withAssumptions.slice(0, -WORKER_STOP_REASON_MIGRATIONS.length);
    expect(withAssumptions.slice(-WORKER_STOP_REASON_MIGRATIONS.length)).toEqual([...WORKER_STOP_REASON_MIGRATIONS]);
    const depsTail = tail.slice(0, -DEPS_DECISION_MIGRATIONS.length);
    expect(tail.slice(-DEPS_DECISION_MIGRATIONS.length)).toEqual([...DEPS_DECISION_MIGRATIONS]);
    expect(depsTail.slice(-ESCALATION_ROUTE_MIGRATIONS.length)).toEqual([...ESCALATION_ROUTE_MIGRATIONS]);
    expect(depsTail.slice(-(ESCALATION_ROUTE_MIGRATIONS.length + STACK_MIGRATIONS.length), -ESCALATION_ROUTE_MIGRATIONS.length)).toEqual([...STACK_MIGRATIONS]);
  });
});

describe("the rationale migration (BB-35 step 4)", () => {
  const legacy = () => {
    const db = new Database(":memory:");
    // Everything before this step, then the new group: the state of a live
    // database the migration is applied to.
    for (const sql of MIGRATIONS.slice(0, MIGRATIONS.indexOf(RATIONALE_MIGRATIONS[0]!))) db.exec(sql);
    db.exec(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, created_at)
             VALUES ('bnd_1', 'p1', 'linear', 'uuid-12', 'ENG-12', 'ticket', 'linear-tickets', 'v1', 1000)`);
    db.exec(`INSERT INTO escalations (id, binding_id, kind, question, meanwhile, route, status, created_at)
             VALUES ('esc_1', 'bnd_1', 'decision', 'Include SSO?', 'Wait.', 'me', 'open', 1000)`);
    for (const sql of RATIONALE_MIGRATIONS) db.exec(sql);
    for (const sql of VALIDATION_MIGRATIONS) db.exec(sql);
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    for (const sql of LESSON_PR_MIGRATIONS) db.exec(sql);
    for (const sql of PULL_WATCH_MIGRATIONS) db.exec(sql);
    for (const sql of ESCALATION_ROUTE_MIGRATIONS) db.exec(sql);
    for (const sql of DEPS_DECISION_MIGRATIONS) db.exec(sql);
    return db;
  };

  it("is additive and lossless: an existing escalation keeps its values and reads as not asked", () => {
    const s = createStore(legacy(), () => 2000);
    expect(s.escalation("esc_1")).toMatchObject({ id: "esc_1", question: "Include SSO?", route: "user", status: "open", rationaleWanted: null, rationaleAsked: false, rationaleGiven: false, clusterKey: null });
  });

  it("keeps every escalation column, dropping nothing", () => {
    const db = legacy();
    const columns = (db.prepare("PRAGMA table_info(escalations)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["id", "binding_id", "kind", "question", "meanwhile", "route", "recommendation", "choices", "status", "resolution", "created_at", "resolved_at", "cited_lessons", "corrections_counted", "rationale_wanted", "rationale_asked", "rationale_given", "cluster_key"]));
  });

  it("sets, clears and records the ask and the supplied rationale without disturbing the other columns", () => {
    const s = createStore(legacy(), () => 2000);
    s.setEscalationRationale("esc_1", "why");
    s.setEscalationCluster("esc_1", "cluster");
    expect(s.escalation("esc_1")).toMatchObject({ rationaleWanted: "why", rationaleAsked: false, rationaleGiven: false, clusterKey: "cluster", question: "Include SSO?" });
    s.markEscalationRationaleAsked("esc_1");
    expect(s.escalation("esc_1")).toMatchObject({ rationaleAsked: true, rationaleGiven: false });
    // Supplying reasoning also marks it asked, so the two can never disagree.
    s.markEscalationRationaleGiven("esc_1");
    expect(s.escalation("esc_1")).toMatchObject({ rationaleAsked: true, rationaleGiven: true });
    s.setEscalationRationale("esc_1", null);
    expect(s.escalation("esc_1")).toMatchObject({ rationaleWanted: null, rationaleAsked: true, rationaleGiven: true, clusterKey: "cluster" });
    // A second set is stable, so the migration's values never drift on a re-run.
    s.markEscalationRationaleAsked("esc_1");
    s.markEscalationRationaleGiven("esc_1");
    expect(s.escalation("esc_1")).toMatchObject({ rationaleAsked: true, rationaleGiven: true });
  });
});

describe("the validation migration (BB-35 step 5)", () => {
  const legacy = () => {
    const db = new Database(":memory:");
    // Everything before this step, then the new group: the state of a live
    // database the migration is applied to.
    for (const sql of MIGRATIONS.slice(0, MIGRATIONS.indexOf(VALIDATION_MIGRATIONS[0]!))) db.exec(sql);
    db.exec(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, created_at)
             VALUES ('bnd_1', 'p1', 'linear', 'uuid-12', 'ENG-12', 'ticket', 'linear-tickets', 'v1', 1000)`);
    db.exec(`INSERT INTO lessons (id, project_id, binding_id, escalation_id, file, text, scope, status, tier, tier_at, hits, corrections, created_at, updated_at)
             VALUES ('lsn_1', 'p1', 'bnd_1', NULL, 'AGENTS.md', 'A rule.', 'procedure', 'pending', 'trial', 1000, 2, 1, 1000, 1000)`);
    for (const sql of VALIDATION_MIGRATIONS) db.exec(sql);
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    for (const sql of LESSON_PR_MIGRATIONS) db.exec(sql);
    for (const sql of PULL_WATCH_MIGRATIONS) db.exec(sql);
    return db;
  };

  it("is additive and lossless: an existing lesson keeps its values and reads as not validated", () => {
    const s = createStore(legacy(), () => 2000);
    expect(s.lesson("lsn_1")).toMatchObject({ id: "lsn_1", text: "A rule.", tier: "trial", status: "pending", hits: 2, corrections: 1, validatedAt: null, validationFiledAt: null });
    // The old columns are all still there; nothing was dropped or renamed.
    const columns = (legacy().prepare("PRAGMA table_info(lessons)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(["id", "project_id", "binding_id", "file", "text", "scope", "status", "tier", "hits", "corrections", "validated_at", "validation_filed_at"]));
  });

  it("records a Keep and a filed question, and counts the week's filings", () => {
    const db = legacy();
    let now = 2000;
    const s = createStore(db, () => now);
    s.fileNeed({ bindingId: "bnd_1", kind: "decide", url: "lsn_1", what: "Keep or retire?", how: null, data: { lessonId: "lsn_1", choices: ["Keep", "Retire"], validation: "mixed-evidence" } });
    expect(s.openLessonValidationNeed("lsn_1")).toMatchObject({ url: "lsn_1", data: { validation: "mixed-evidence" } });
    expect(s.validationsFiledSince("p1", 0)).toBe(1);
    s.markLessonValidationFiled("lsn_1", now);
    expect(s.lesson("lsn_1")).toMatchObject({ validationFiledAt: 2000, validatedAt: null });
    // A Keep is remembered, so the question is never asked again.
    s.markLessonValidated("lsn_1");
    now = 3000;
    s.markLessonValidated("lsn_1");
    expect(s.lesson("lsn_1")).toMatchObject({ validatedAt: 3000 });
    // Only a validation item counts toward the weekly cap; an ordinary need does not.
    s.fileNeed({ bindingId: "bnd_1", kind: "decide", url: "x", what: "Other.", how: null });
    expect(s.validationsFiledSince("p1", 0)).toBe(1);
    expect(s.validationsFiledSince("p1", 2500)).toBe(0);
  });

  it("scopes the rolling weekly count to the project", () => {
    const db = legacy();
    const s = createStore(db, () => 2000);
    // A second project on the same server has its own binding and budget.
    const other = s.create({ projectId: "p2", source: "linear", entityId: "uuid-99", entityKey: "ENG-99", url: null, title: null, kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });
    s.fileNeed({ bindingId: "bnd_1", kind: "decide", url: "lsn_1", what: "Keep or retire?", how: null, data: { lessonId: "lsn_1", choices: ["Keep", "Retire"], validation: "mixed-evidence" } });
    expect(s.validationsFiledSince("p1", 0)).toBe(1);
    expect(s.validationsFiledSince("p2", 0)).toBe(0);
    s.fileNeed({ bindingId: other.id, kind: "decide", url: "lsn_2", what: "Keep or retire?", how: null, data: { lessonId: "lsn_2", choices: ["Keep", "Retire"], validation: "mixed-evidence" } });
    expect(s.validationsFiledSince("p2", 0)).toBe(1);
  });
});

describe("the guidance-citation migration (BB-35 step 6)", () => {
  const legacy = () => {
    const db = new Database(":memory:");
    // Everything before this step: the state of a live database the migration
    // is applied to.
    for (const sql of MIGRATIONS.slice(0, MIGRATIONS.indexOf(GUIDANCE_MIGRATIONS[0]!))) db.exec(sql);
    // The current store prepares its lesson-PR statement, so the column has to
    // exist; it is not part of what this test exercises.
    for (const sql of LESSON_PR_MIGRATIONS) db.exec(sql);
    for (const sql of PULL_WATCH_MIGRATIONS) db.exec(sql);
    db.exec(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, created_at)
             VALUES ('bnd_1', 'p1', 'linear', 'uuid-12', 'ENG-12', 'ticket', 'linear-tickets', 'v1', 1000)`);
    return db;
  };

  it("is additive and lossless: a live database gains an empty table and keeps its rows", () => {
    const db = legacy();
    // A binding and an escalation from before this step keep every value.
    db.exec(`INSERT INTO escalations (id, binding_id, kind, question, meanwhile, route, status, created_at, project_id)
             VALUES ('esc_1', 'bnd_1', 'decision', 'Include SSO?', 'Wait.', 'me', 'open', 1000, 'p1')`);
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 2000);
    expect(s.escalation("esc_1")).toMatchObject({ id: "esc_1", question: "Include SSO?", projectId: "p1" });
    expect(s.guidanceCitations("p1")).toEqual([]);
    // Re-running the migration is stable: `CREATE TABLE IF NOT EXISTS`.
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    expect(s.guidanceCitations("p1")).toEqual([]);
  });

  it("counts a guidance unit once per distinct binding, refreshing last cited on a repeat", () => {
    const db = legacy();
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    let now = 2000;
    const s = createStore(db, () => now);
    const unit = { id: "gu_aaaaaaaaaaaaaaaa", file: "AGENTS.md", text: "A rule." };
    expect(s.recordGuidanceCitations("p1", [unit], "bnd_1")).toBe(1);
    expect(s.guidanceCitations("p1")).toEqual([{ unitId: "gu_aaaaaaaaaaaaaaaa", lastCitedAt: 2000 }]);
    // The same binding again refreshes the time, not the count.
    now = 3000;
    s.recordGuidanceCitations("p1", [unit], "bnd_1");
    expect(s.guidanceCitations("p1")).toEqual([{ unitId: "gu_aaaaaaaaaaaaaaaa", lastCitedAt: 3000 }]);
    // A second binding adds a hit, and a null binding counts once for the project.
    now = 4000;
    s.recordGuidanceCitations("p1", [unit], "bnd_2");
    s.recordGuidanceCitations("p1", [unit], null);
    s.recordGuidanceCitations("p1", [unit], null);
    expect(s.guidanceCitations("p1").filter((c) => c.unitId === unit.id)).toHaveLength(3);
  });

  it("settles a cluster for good and links the lesson that answers it", () => {
    const db = legacy();
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 2000);
    db.exec(`INSERT INTO escalations (id, binding_id, kind, question, meanwhile, route, status, created_at, project_id, cluster_key)
             VALUES ('esc_1', 'bnd_1', 'decision', 'Include SSO?', 'Wait.', 'me', 'open', 1000, 'p1', 'k1'),
                    ('esc_2', 'bnd_1', 'decision', 'Include SSO again?', 'Wait.', 'me', 'open', 1100, 'p1', 'k1')`);
    s.settleClusterRationale("p1", "k1");
    expect(s.escalationsByCluster("p1", "k1")).toMatchObject([{ rationaleGiven: true, rationaleAsked: true }, { rationaleGiven: true, rationaleAsked: true }]);
    const lesson = s.addLesson({ projectId: "p1", bindingId: "bnd_1", escalationId: "esc_1", file: "AGENTS.md", text: "A rule.", scope: "procedure", branch: null, clusterKey: "k1" });
    expect(s.lessonsByCluster("p1", "k1")).toMatchObject([{ id: lesson.id, clusterKey: "k1" }]);
    s.setLessonTier(lesson.id, "retired");
    expect(s.lessonsByCluster("p1", "k1")).toEqual([]);
  });

  it("reads a binding's unanswered after-the-fact asks, newest first", () => {
    const db = legacy();
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 2000);
    db.exec(`INSERT INTO escalations (id, binding_id, kind, question, meanwhile, route, status, created_at, project_id, rationale_asked, rationale_given)
             VALUES ('esc_old', 'bnd_1', 'decision', 'Old?', 'Wait.', 'me', 'open', 1000, 'p1', 1, 0),
                    ('esc_new', 'bnd_1', 'decision', 'New?', 'Wait.', 'me', 'open', 1100, 'p1', 1, 0),
                    ('esc_given', 'bnd_1', 'decision', 'Answered?', 'Wait.', 'me', 'open', 1200, 'p1', 1, 1),
                    ('esc_open', 'bnd_1', 'decision', 'Not asked?', 'Wait.', 'me', 'open', 1300, 'p1', 0, 0)`);
    expect(s.escalationsAskedNotGiven("bnd_1").map((x) => x.id)).toEqual(["esc_new", "esc_old"]);
    expect(s.escalationsForProject("p1").map((x) => x.id)).toEqual(["esc_old", "esc_new", "esc_given", "esc_open"]);
  });

  it("is appended at the end of MIGRATIONS, so a shipped statement index is never reused", () => {
    expect(beforeActorMigrations.slice(-APPROVAL_MARKER_MIGRATIONS.length)).toEqual([...APPROVAL_MARKER_MIGRATIONS]);
    expect(beforeActorMigrations.slice(-(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length), -APPROVAL_MARKER_MIGRATIONS.length)).toEqual([...IDLE_MIGRATIONS]);
    expect(beforeActorMigrations.slice(-(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length + GUIDANCE_MIGRATIONS.length), -(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length))).toEqual([...GUIDANCE_MIGRATIONS]);
    expect(beforeActorMigrations.slice(-(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length + GUIDANCE_MIGRATIONS.length + VALIDATION_MIGRATIONS.length), -(APPROVAL_MARKER_MIGRATIONS.length + IDLE_MIGRATIONS.length + GUIDANCE_MIGRATIONS.length))).toEqual([...VALIDATION_MIGRATIONS]);
  });
});

describe("a worker's pending model check", () => {
  it("is kept on the row, so a store reopened after a restart still sees it", () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS) db.exec(sql);
    const first = createStore(db, () => 1000);
    const b = first.create({ projectId: "p1", source: "linear", entityId: "uuid-12", entityKey: "ENG-12", url: null, title: "Fix login", kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });
    first.addWorker("thr_w1", b.id, "ENG-12: Implement");
    expect(first.worker("thr_w1")!.modelCheckPending).toBe(false);
    first.setWorkerModelCheckPending("thr_w1", true);

    const reopened = createStore(db, () => 2000);
    expect(reopened.worker("thr_w1")!.modelCheckPending).toBe(true);
    reopened.setWorkerModelCheckPending("thr_w1", false);
    expect(reopened.worker("thr_w1")!.modelCheckPending).toBe(false);
  });

  it("reads workers from before the column existed as not pending", () => {
    const db = new Database(":memory:");
    for (const sql of [...BASE_MIGRATIONS, ...CHAIN_MIGRATIONS, ...LESSON_COUNTER_MIGRATIONS, ...LESSON_TIER_MIGRATIONS, ...RATIONALE_MIGRATIONS, ...VALIDATION_MIGRATIONS, ...GUIDANCE_MIGRATIONS, ...APPROVAL_MARKER_MIGRATIONS, ...LESSON_PR_MIGRATIONS, ...PULL_WATCH_MIGRATIONS]) db.exec(sql);
    db.exec(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, created_at)
             VALUES ('bnd_1', 'p1', 'linear', 'uuid-12', 'ENG-12', 'ticket', 'linear-tickets', 'v1', 1000)`);
    db.exec(`INSERT INTO workers (thread_id, binding_id, title, status, started_at) VALUES ('thr_old', 'bnd_1', 'ENG-12: Implement', 'running', 1000)`);
    for (const sql of WORKER_CHECK_MIGRATIONS) db.exec(sql);
    expect(createStore(db, () => 2000).worker("thr_old")!.modelCheckPending).toBe(false);
  });
});

describe("the status ring (BB-152, BB-205)", () => {
  const status = (over: { waitingOn?: string | null; summary?: string; nextAction?: string } = {}) => ({
    phase: "In Progress",
    summary: over.summary ?? "Waiting.",
    nextAction: over.nextAction ?? "Wait",
    actor: "other" as const,
    waitingOn: over.waitingOn ?? null,
    requeueAfterMs: null,
    conditions: [],
    resources: { workers: [], pullRequests: [], children: [] },
    at: 1_000,
  });

  function ring() {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS) db.exec(sql);
    const columns: string[] = [];
    const s = createStore(db, () => 1_000, { onProjectChange: (_projectId, cols) => columns.push(...cols) });
    const b = s.create({ projectId: "p1", source: "linear", entityId: "uuid-12", entityKey: "ENG-12", url: null, title: "Fix login", kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "In Progress", stage: "build" });
    return { s, b, columns };
  }

  it("rings on a status write that changes only summary, nextAction or waitingOn (BB-205)", () => {
    const { s, b, columns } = ring();
    s.patch(b.id, { status: status() });
    for (const [field, value] of [["summary", "Building."], ["nextAction", "Watch CI"], ["waitingOn", "the reviewer"]] as const) {
      columns.length = 0;
      s.patch(b.id, { status: status({ [field]: value }) });
      expect(columns, field).toContain("status");
    }
  });

  it("rings when a status write makes waitingOn name a finished worker (BB-152)", () => {
    const { s, b, columns } = ring();
    s.addWorker("thr_w1", b.id, "ENG-12: Implement");
    s.setWorker("thr_w1", "finished", "Merged acme/web#7.");
    // A report waiting on the reviewer rings, and then the channel is quiet
    // until the next status write.
    s.patch(b.id, { status: status({ waitingOn: "the reviewer" }) });
    columns.length = 0;
    // Naming the finished worker is the lost hand-off, so the write rings too.
    s.patch(b.id, { status: status({ waitingOn: "worker thr_w1 (merge)" }) });
    expect(columns).toContain("status");
  });

  it("stays silent when a status write sets the value it already had", () => {
    const { s, b, columns } = ring();
    s.patch(b.id, { status: status() });
    columns.length = 0;
    s.patch(b.id, { status: status() });
    expect(columns).toEqual([]);
  });
});

describe("the escalation-chain migration (BB-30)", () => {
  function legacy() {
    const db = new Database(":memory:");
    for (const sql of BASE_MIGRATIONS) db.exec(sql);
    db.exec(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, created_at)
             VALUES ('bnd_1', 'p1', 'linear', 'uuid-12', 'ENG-12', 'ticket', 'linear-tickets', 'v1', 1000)`);
    // A question with no linked escalation, answered, with choices.
    db.exec(`INSERT INTO questions (id, project_id, binding_id, escalation_id, question, context, status, answer, answered_by, created_at, resolved_at, choices)
             VALUES ('qst_open', 'p1', 'bnd_1', NULL, 'Ship on Friday?', 'A context.', 'open', NULL, NULL, 1000, NULL, NULL)`);
    db.exec(`INSERT INTO questions (id, project_id, binding_id, escalation_id, question, context, status, answer, answered_by, created_at, resolved_at, choices)
             VALUES ('qst_answered', 'p1', NULL, NULL, 'File an a11y ticket?', NULL, 'answered', 'Yes, file it.', 'user', 1100, 1200, '["Yes","No"]')`);
    // A question forwarded from an escalation, answered; the escalation is open.
    db.exec(`INSERT INTO escalations (id, binding_id, kind, question, meanwhile, route, status, created_at)
             VALUES ('esc_1', 'bnd_1', 'decision', 'Include SSO?', 'Wait.', 'me', 'open', 1300)`);
    db.exec(`INSERT INTO questions (id, project_id, binding_id, escalation_id, question, context, status, answer, answered_by, created_at, resolved_at, choices)
             VALUES ('qst_forwarded', 'p1', 'bnd_1', 'esc_1', 'Include SSO?', NULL, 'answered', 'Yes, include SSO.', 'user', 1300, 1400, NULL)`);
    // Steward-filed needs of each kind, open and answered.
    db.exec(`INSERT INTO needs (id, binding_id, kind, url, what, how, data, filed_by, status, resolution, created_at, resolved_at)
             VALUES ('need_decide', 'bnd_1', 'decide', 'https://x/1', 'Merge or close?', NULL, '{"choices":["Merge","Close"]}', 'steward', 'open', NULL, 1500, NULL)`);
    db.exec(`INSERT INTO needs (id, binding_id, kind, url, what, how, data, filed_by, status, resolution, created_at, resolved_at)
             VALUES ('need_config', 'bnd_1', 'configure', '', 'Enable SSO on the page.', 'Steps.', '{"page":"https://x/page"}', 'steward', 'done', 'Done.', 1600, 1700)`);
    db.exec(`INSERT INTO needs (id, binding_id, kind, url, what, how, data, filed_by, status, resolution, created_at, resolved_at)
             VALUES ('need_secret', 'bnd_1', 'provide-secret', 'https://x/thread', 'Provide API_TOKEN.', NULL, '{"variable":"API_TOKEN","purpose":"deploys","setting":"githubToken"}', 'steward', 'open', NULL, 1800, NULL)`);
    // A plugin-filed gate item stays in needs.
    db.exec(`INSERT INTO needs (id, binding_id, kind, url, what, how, data, filed_by, status, resolution, created_at, resolved_at)
             VALUES ('need_approve', 'bnd_1', 'approve-pr', 'https://github.com/acme/web/pull/7', 'Approve the PR.', NULL, '{}', 'plugin', 'open', NULL, 1900, NULL)`);
    for (const sql of CHAIN_MIGRATIONS) db.exec(sql);
    for (const sql of LESSON_COUNTER_MIGRATIONS) db.exec(sql);
    for (const sql of LESSON_TIER_MIGRATIONS) db.exec(sql);
    for (const sql of WORKER_CHECK_MIGRATIONS) db.exec(sql);
    for (const sql of RATIONALE_MIGRATIONS) db.exec(sql);
    for (const sql of VALIDATION_MIGRATIONS) db.exec(sql);
    for (const sql of GUIDANCE_MIGRATIONS) db.exec(sql);
    for (const sql of APPROVAL_MARKER_MIGRATIONS) db.exec(sql);
    for (const sql of LESSON_PR_MIGRATIONS) db.exec(sql);
    for (const sql of PULL_WATCH_MIGRATIONS) db.exec(sql);
    for (const sql of ESCALATION_ROUTE_MIGRATIONS) db.exec(sql);
    for (const sql of DEPS_DECISION_MIGRATIONS) db.exec(sql);
    let now = 2000;
    return { db, s: createStore(db, () => now) };
  }

  it("carries every question into escalations with its answer, and renames the old table", () => {
    const { db, s } = legacy();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='questions_legacy'").get()).toBeDefined();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='questions'").get()).toBeUndefined();

    expect(s.question("qst_open")).toMatchObject({ status: "open", answer: null, question: "Ship on Friday?", context: "A context." });
    expect(s.question("qst_answered")).toMatchObject({ status: "answered", answer: "Yes, file it.", answeredBy: "user", choices: ["Yes", "No"] });
    expect(s.question("qst_forwarded")).toMatchObject({ status: "answered", answer: "Yes, include SSO.", escalationId: "esc_1" });
    // The escalation a forwarded question answered is resolved with that answer.
    expect(s.escalation("esc_1")).toMatchObject({ status: "resolved", resolution: "Yes, include SSO." });
    expect(s.openQuestions("p1").map((q) => q.id)).toEqual(["qst_open"]);
  });

  it("carries every steward-filed need into escalations with its answer, and keeps the plugin gate item in needs", () => {
    const { db, s } = legacy();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='needs_legacy'").get()).toBeDefined();

    expect(s.need("need_decide")).toMatchObject({ kind: "decide", status: "open", what: "Merge or close?", data: { choices: ["Merge", "Close"] } });
    expect(s.need("need_config")).toMatchObject({ kind: "configure", status: "done", resolution: "Done." });
    expect(s.need("need_secret")).toMatchObject({ kind: "provide-secret", status: "open", data: { variable: "API_TOKEN", setting: "githubToken" } });

    const migrated = s.escalation("need_decide")!;
    expect(migrated).toMatchObject({ resolutionKind: "choice", projectId: "p1", route: "user" });
    expect(s.escalation("need_secret")).toMatchObject({ resolutionKind: "secret", url: "https://x/thread" });
    // The gate item is still a need and not an escalation.
    expect(s.need("need_approve")).toMatchObject({ kind: "approve-pr", status: "open" });
    expect(s.escalation("need_approve")).toBeNull();
  });

  it("keeps a fresh database's needs table for gate items", () => {
    const { s, binding } = store();
    const need = s.fileNeed({ bindingId: binding.id, kind: "approve-pr", url: "https://github.com/acme/web/pull/7", what: "Approve.", how: null, data: {} });
    expect(s.need(need.id)).toMatchObject({ kind: "approve-pr" });
  });
});

describe("answers go straight to the originator (BB-30)", () => {
  it("records the answer verbatim as guidance on the originating binding, with who decided", () => {
    const { s, binding } = store();
    const other = s.create({ projectId: "p1", source: "linear", entityId: "uuid-13", entityKey: "ENG-13", url: null, title: "Other", kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "Todo", stage: "spec" });
    const x = s.escalate({
      bindingId: binding.id,
      kind: "decision",
      question: "Include SSO?",
      meanwhile: "Wait.",
      route: "user",
      recommendation: null,
      origin: { threadId: "thr_worker", bindingId: binding.id, chain: [{ threadId: "thr_mid", bindingId: other.id, rewording: "Still include SSO?" }] },
    });
    expect(s.resolve(x.id, "Yes, include SSO.", "user")).toBe(true);
    // Verbatim, with who decided as the author.
    expect(s.binding(binding.id)!.guidance).toMatchObject([{ text: "Yes, include SSO.", by: "user" }]);
    // The binding between gets a quiet note only.
    expect(s.binding(other.id)!.pending).toMatchObject([{ text: expect.stringContaining("Yes, include SSO."), quiet: true }]);
    // One delivery is queued for the originating thread.
    expect(s.pendingDeliveries()).toMatchObject([{ originThreadId: "thr_worker", originBindingId: binding.id, text: "Yes, include SSO.", decidedBy: "user" }]);
    s.markDeliveryDone(s.pendingDeliveries()[0]!.id);
    expect(s.pendingDeliveries()).toEqual([]);
  });

  it("does not queue a delivery when the origin has no thread", () => {
    const { s, binding } = store();
    const x = s.escalate({ bindingId: binding.id, kind: "decision", question: "Q", meanwhile: "Wait.", route: "user", recommendation: null, origin: { threadId: null, bindingId: binding.id, chain: [] } });
    s.resolve(x.id, "Answer.", "project");
    expect(s.binding(binding.id)!.guidance).toMatchObject([{ text: "Answer.", by: "project" }]);
    expect(s.pendingDeliveries()).toEqual([]);
  });
});

// BB-184: the footer toggle remembers the navigation provider it replaced in
// one string setting per server, so turning the stewards list off restores it.
describe("the server settings", () => {
  it("keep one value per key and replace it on write", () => {
    const { s } = store();
    expect(s.serverSetting("sidebar.navigationRestore")).toBeNull();
    s.setServerSetting("sidebar.navigationRestore", "navigation/top-list");
    expect(s.serverSetting("sidebar.navigationRestore")).toBe("navigation/top-list");
    s.setServerSetting("sidebar.navigationRestore", "navigation/rail");
    expect(s.serverSetting("sidebar.navigationRestore")).toBe("navigation/rail");
    expect(s.serverSetting("another-key")).toBeNull();
  });
});

describe("adoption decisions (keyed by ticket, not by binding)", () => {
  it("raises a decision once per ticket, keeps it across bindings, snoozes it, and resolves it once", () => {
    const { s, advance } = store();
    const first = s.raiseDepsDecision({ projectId: "p1", ticketKey: "sc-111", entityId: "dependabot/acme/web", fingerprints: ["acme/web#23", "acme/web#24"], severity: "medium", raisedBy: "thr_filed", needId: "need_1" });
    expect(first.raised).toBe(true);
    expect(first.decision).toMatchObject({ ticketKey: "SC-111", entityId: "dependabot/acme/web", fingerprints: ["acme/web#23", "acme/web#24"], severity: "medium", raisedBy: "thr_filed", needId: "need_1", status: "pending", resolution: null, reminded: [], snoozedUntil: null });
    // Raised again from a recreated binding: the same row, not a second question.
    advance(86_400_000);
    const again = s.raiseDepsDecision({ projectId: "p1", ticketKey: "SC-111", entityId: "dependabot/acme/web", fingerprints: ["acme/web#23"], severity: "medium", raisedBy: "thr_new", needId: null });
    expect(again.raised).toBe(false);
    expect(again.decision.raisedAt).toBe(first.decision.raisedAt);
    expect(s.depsDecision("p1", "SC-111")).toMatchObject({ raisedBy: "thr_filed", needId: "need_1" });
    expect(s.patchDepsDecision("p1", "SC-111", { needId: "need_2", reminded: ["overdue"], snoozedUntil: 9_000 })).toMatchObject({ needId: "need_2", reminded: ["overdue"], snoozedUntil: 9_000 });
    expect(s.pendingDepsDecisions("p1").map((d) => d.ticketKey)).toEqual(["SC-111"]);
    expect(s.depsDecisions("p1", "dependabot/acme/web").map((d) => d.ticketKey)).toEqual(["SC-111"]);
    expect(s.depsDecisions("p1", "dependabot/acme/other")).toEqual([]);
    expect(s.resolveDepsDecision("p1", "sc-111", "Chose: Adopt")).toBe(true);
    expect(s.resolveDepsDecision("p1", "SC-111", "again")).toBe(false);
    expect(s.depsDecision("p1", "SC-111")).toMatchObject({ status: "resolved", resolution: "Chose: Adopt", resolvedAt: 1_000 + 86_400_000 });
    expect(s.pendingDepsDecisions("p1")).toEqual([]);
    expect(s.patchDepsDecision("p1", "SC-999", { needId: "x" })).toBeNull();
  });

  it("records the filing thread on the fingerprint row as provenance", () => {
    const { s } = store();
    s.sight("p1", "bnd_1", [{ fingerprint: "acme/web#23", summary: "medium lodash", severity: "medium", ecosystem: "npm" }]);
    expect(s.recordTicket("p1", "acme/web#23", "sc-111", "filed", "thr_filed")).toBe(true);
    expect(s.fingerprint("p1", "acme/web#23")).toMatchObject({ ticketKey: "SC-111", filedByThread: "thr_filed" });
    // A comment is not a filing: it leaves the filing thread in place.
    s.recordTicket("p1", "acme/web#23", "sc-111", "commented", "thr_other");
    expect(s.fingerprint("p1", "acme/web#23")).toMatchObject({ filedByThread: "thr_filed", lastCommentedAt: expect.any(Number) });
  });
});

describe("recorded assumptions (BB-251)", () => {
  it("records, confirms, corrects and counts open ones, and confirms exactly the approve-spec list", () => {
    const { s, binding, advance } = store();
    const a = s.addAssumption({ projectId: "p1", bindingId: binding.id, text: "SSO is out of scope", context: "the spec does not name it", recordedBy: "thr_s" });
    expect(a).toMatchObject({ id: expect.stringMatching(/^asm_/u), projectId: "p1", bindingId: binding.id, state: "open", answer: null, recordedBy: "thr_s", recordedAt: 1_000 });
    const b = s.addAssumption({ projectId: "p1", bindingId: binding.id, text: "the API is stable", context: null, recordedBy: "thr_s" });
    expect(s.openAssumptions(binding.id).map((x) => x.id)).toEqual([a.id, b.id]);
    expect(s.countOpenAssumptions(binding.id)).toBe(2);
    expect(s.openAssumptionsForProject("p1").map((x) => x.id)).toEqual([a.id, b.id]);

    advance(100);
    expect(s.resolveAssumption(a.id, "confirmed", null, "thr_s")).toBe(true);
    // A retry of the same resolve changes nothing.
    expect(s.resolveAssumption(a.id, "confirmed", null, "thr_s")).toBe(false);
    expect(s.assumption(a.id)).toMatchObject({ state: "confirmed", resolvedBy: "thr_s", resolvedAt: 1_100 });
    expect(s.countOpenAssumptions(binding.id)).toBe(1);

    // The approval confirms exactly the ids the request listed, and only while open.
    s.fileNeed({ bindingId: binding.id, kind: "approve-spec", url: "", what: "Approve", how: null, data: { assumptionIds: [b.id, a.id] }, filedBy: "plugin" });
    expect(s.confirmApprovalAssumptions(binding.id, "thr_p")).toEqual([b.id]);
    expect(s.assumption(b.id)).toMatchObject({ state: "confirmed-by-approval", resolvedBy: "thr_p" });

    const c = s.addAssumption({ projectId: "p1", bindingId: binding.id, text: "third", context: null, recordedBy: "thr_s" });
    expect(s.resolveAssumption(c.id, "corrected", "it is not", "user")).toBe(true);
    expect(s.assumption(c.id)).toMatchObject({ state: "corrected", answer: "it is not", resolvedBy: "user" });

    // A project-level assumption lives with no binding.
    const p = s.addAssumption({ projectId: "p1", bindingId: null, text: "freeze on Friday", context: null, recordedBy: "thr_p" });
    expect(p.bindingId).toBeNull();
    expect(s.openAssumptionsForProject("p1").map((x) => x.id)).toEqual([p.id]);
    expect(s.openAssumptions(binding.id)).toEqual([]);
  });

  it("confirms the ids recorded on an open approval escalation when there is no approve-spec need", () => {
    const { s, binding } = store();
    const a = s.addAssumption({ projectId: "p1", bindingId: binding.id, text: "x", context: null, recordedBy: "thr_s" });
    s.escalate({ bindingId: binding.id, kind: "approval", question: "Approve?", meanwhile: "Wait.", route: "project", recommendation: null, data: { assumptionIds: [a.id] } });
    expect(s.confirmApprovalAssumptions(binding.id, "thr_p")).toEqual([a.id]);
    expect(s.assumption(a.id)).toMatchObject({ state: "confirmed-by-approval", resolvedBy: "thr_p" });
  });

  it("does not return an ended binding's open assumptions from openAssumptionsForProject", () => {
    const { s, binding } = store();
    s.addAssumption({ projectId: "p1", bindingId: binding.id, text: "on the binding", context: null, recordedBy: "thr_s" });
    s.addAssumption({ projectId: "p1", bindingId: null, text: "project-wide", context: null, recordedBy: "thr_p" });
    expect(s.openAssumptionsForProject("p1").map((a) => a.text)).toEqual(["on the binding", "project-wide"]);
    s.patch(binding.id, { endedAt: 2_000 });
    expect(s.openAssumptionsForProject("p1").map((a) => a.text)).toEqual(["project-wide"]);
  });
});

describe("the stand-up rename (after BB-300)", () => {
  it("carries a huddle record and the last-huddle key from a store built before the rename", () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS.slice(0, MIGRATIONS.indexOf(STANDUP_MIGRATIONS[0]!))) db.exec(sql);
    db.prepare("INSERT INTO huddles (id, project_id, started_at, ended_at, connected, transcript, notes, confirmed) VALUES (?, ?, ?, ?, 1, '[]', ?, '[]')").run("hud_1", "p1", 100, 150, JSON.stringify([{ id: "note_1", type: "free", text: "Ship it", binding: null, escalation: null, action: null, createdAt: 120 }]));
    db.prepare("INSERT INTO server_settings (key, value) VALUES (?, ?)").run("stewards:last-huddle:p1", "150");
    db.prepare("INSERT INTO server_settings (key, value) VALUES (?, ?)").run("stewards:other", "kept");
    for (const sql of STANDUP_MIGRATIONS) db.exec(sql);
    for (const sql of STANDUP_BINDING_MIGRATIONS) db.exec(sql);
    for (const sql of STANDUP_DELEGATION_MIGRATIONS) db.exec(sql);
    for (const sql of STANDUP_COMPLETED_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 200);
    expect(s.standup("hud_1")?.notes.map((n) => n.text)).toEqual(["Ship it"]);
    expect(s.latestStandup("p1")?.endedAt).toBe(150);
    expect(s.lastStandup("p1")).toBe(150);
    expect(db.prepare("SELECT value FROM server_settings WHERE key = ?").get("stewards:other")).toEqual({ value: "kept" });
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('huddles', 'standups')").all()).toEqual([{ name: "standups" }]);
    const fresh = s.createStandup({ id: "sup_2", projectId: "p1", startedAt: 200 });
    expect(s.latestStandup("p1")?.id).toBe(fresh.id);
  });
});

describe("the stand-up scope migration (BB-303)", () => {
  it("adds a nullable binding column, and a row written before it reads back as a project stand-up", () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS.slice(0, MIGRATIONS.indexOf(STANDUP_BINDING_MIGRATIONS[0]!))) db.exec(sql);
    // A row the pre-BB-303 build wrote: no binding column at all.
    db.prepare("INSERT INTO standups (id, project_id, started_at, ended_at, connected, transcript, notes, confirmed) VALUES (?, ?, ?, ?, 0, '[]', '[]', '[]')").run("sup_old", "p1", 100, null);
    for (const sql of STANDUP_BINDING_MIGRATIONS) db.exec(sql);
    for (const sql of STANDUP_DELEGATION_MIGRATIONS) db.exec(sql);
    for (const sql of STANDUP_COMPLETED_MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 200);
    expect(s.standup("sup_old")?.binding).toBeNull();
    // A scoped row stores its key; a project row stays null.
    expect(s.createStandup({ id: "sup_scoped", projectId: "p1", startedAt: 200, binding: "ENG-12" }).binding).toBe("ENG-12");
    expect(s.standup("sup_scoped")?.binding).toBe("ENG-12");
    expect(s.createStandup({ id: "sup_project", projectId: "p1", startedAt: 300 }).binding).toBeNull();
  });
});

describe("the stand-up completion marker (BB-312)", () => {
  it("moves only when a stand-up is marked completed, so an interrupted one leaves it", () => {
    const { s } = store();
    const first = s.createStandup({ id: "sup_1", projectId: "p1", startedAt: 100 });
    expect(s.lastCompletedStandup("p1")).toBeNull();
    // An interrupted stand-up (ended without the completed flag) does not move it.
    s.saveStandup(first.id, { endedAt: 150 });
    expect(s.lastCompletedStandup("p1")).toBeNull();
    // A completed one does.
    s.saveStandup(first.id, { completed: true });
    expect(s.lastCompletedStandup("p1")).toBe(100);
    // A later completed stand-up wins; an interrupted later one does not.
    const second = s.createStandup({ id: "sup_2", projectId: "p1", startedAt: 200 });
    s.saveStandup(second.id, { endedAt: 250 });
    expect(s.lastCompletedStandup("p1")).toBe(100);
    s.saveStandup(second.id, { completed: true });
    expect(s.lastCompletedStandup("p1")).toBe(200);
    // A scoped stand-up (BB-303) completes but does not move the project clamp.
    const scoped = s.createStandup({ id: "sup_3", projectId: "p1", startedAt: 300, binding: "ENG-12" });
    s.saveStandup(scoped.id, { endedAt: 350, completed: true });
    expect(s.lastCompletedStandup("p1")).toBe(200);
  });
});

describe("the backlog triage ledger (BB-341)", () => {
  it("survives a restart, and is read back by team, issue and window", () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS) db.exec(sql);
    const first = createStore(db, () => 1_000);
    first.addBacklogWrite({ id: "btw_1", projectId: "p1", team: "BB", issueId: "i1", issueKey: "BB-1", at: 900, outcome: "accepted", kind: "comment", detail: { kind: "question" }, reason: null });
    first.addBacklogWrite({ id: "btw_2", projectId: "p1", team: "BB", issueId: "i2", issueKey: "BB-2", at: 1_100, outcome: "refused", kind: "triage", detail: { attempted: ["priority"] }, reason: "hand-set" });

    // A second store on the same database is a restart: the rows are still there.
    const second = createStore(db, () => 2_000);
    expect(second.backlogWrites("p1", { team: "BB" })).toEqual([
      { id: "btw_1", projectId: "p1", team: "BB", issueId: "i1", issueKey: "BB-1", at: 900, outcome: "accepted", kind: "comment", detail: { kind: "question" }, reason: null },
      { id: "btw_2", projectId: "p1", team: "BB", issueId: "i2", issueKey: "BB-2", at: 1_100, outcome: "refused", kind: "triage", detail: { attempted: ["priority"] }, reason: "hand-set" },
    ]);
    expect(second.backlogWrites("p1", { team: "BB", issueId: "i1" })).toHaveLength(1);
    expect(second.backlogWrites("p1", { team: "BB", issueId: "i1", since: 950 })).toEqual([]);
    expect(second.backlogWrites("p1", { team: "BB", issueId: "i1", since: 900 })).toHaveLength(1);
    expect(second.backlogWrites("p1", { team: "OPS" })).toEqual([]);
  });
});

describe("the initiative idle clock (BB-406)", () => {
  const world = () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS) db.exec(sql);
    const s = createStore(db, () => 1_000);
    const b = s.create({ projectId: "p1", source: "linear", entityId: "uuid-12", entityKey: "ENG-12", url: null, title: null, kind: "ticket", playbook: "initiative", playbookVersion: "v1", parentBindingId: null, phase: "In Progress", stage: "build" });
    return { s, b };
  };

  it("defaults to null and round-trips a set and a cleared clock", () => {
    const { s, b } = world();
    expect(s.binding(b.id)!.idleInitiativeSince).toBeNull();
    s.patch(b.id, { idleInitiativeSince: 500 });
    expect(s.binding(b.id)!.idleInitiativeSince).toBe(500);
    s.patch(b.id, { idleInitiativeSince: null });
    expect(s.binding(b.id)!.idleInitiativeSince).toBeNull();
  });

  it("reads a row with no idle_initiative_since as not idle", () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS) db.exec(sql);
    db.prepare(`INSERT INTO bindings (id, project_id, source, entity_id, entity_key, kind, playbook, playbook_version, created_at) VALUES ('bnd_old', 'p1', 'linear', 'uuid-12', 'ENG-12', 'ticket', 'initiative', 'v1', 1000)`).run();
    const s = createStore(db, () => 1_000);
    expect(s.binding("bnd_old")!.idleInitiativeSince).toBeNull();
  });
});

// BB-412 (C6): the composed resources and holds on the assessment row.
describe("the composed resources and holds columns (BB-412)", () => {
  it("round-trips the resources and holds with the assessment, defaulting to empty", () => {
    const { s, binding } = store();
    s.recordAssessment({ bindingId: binding.id, at: 1_000, gate: { met: true }, worker: { state: "none" }, liveness: { idle: true } });
    expect(s.assessment(binding.id)).toMatchObject({ resources: [], holds: [] });
    const resources = [{ source: "github", id: "open-pull:acme/web#7", active: true, subject: { kind: "pull", id: "acme/web#7" } }];
    const holds = [{ source: "linear", id: "ready-gate", held: true, behind: [] }];
    s.recordAssessment({ bindingId: binding.id, at: 2_000, gate: { met: true }, worker: { state: "none" }, liveness: { idle: false }, resources, holds });
    expect(s.assessment(binding.id)).toMatchObject({ at: 2_000, resources, holds });
  });

  it("reads an assessment row written before the group as no resources and no holds", () => {
    const db = new Database(":memory:");
    for (const sql of MIGRATIONS.slice(0, MIGRATIONS.indexOf(COMPOSED_RESOURCE_MIGRATIONS[0]!))) db.exec(sql);
    db.prepare("INSERT INTO assessments (binding_id, at, gate, worker, liveness) VALUES ('bnd_1', 1000, '{}', '{}', '{}')").run();
    const s = createStore(db, () => 1_000);
    expect(s.assessment("bnd_1")).toMatchObject({ resources: [], holds: [] });
  });
});
