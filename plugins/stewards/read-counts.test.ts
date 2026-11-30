// BB-297: the read counts. One describe pins the counting mechanism (it adds
// no reads of its own), the other runs one reconcile pass over a fixed binding
// set and pins the exact number of store reads and GitHub/Linear source calls
// that pass performs. The second is a baseline fixture: update its numbers only
// in a child that explains the change in its pull request body, and never
// loosen it to an inequality.
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { playbookPath, PROJECT_FILE } from "./config.js";
import { comment, issue, pull } from "./fixtures.js";
import type { KubectlResult } from "./kubectl.js";
import { countingDatabase, createReadCounts } from "./read-counts.js";
import { SOURCE_PLUGIN_IDS } from "./source-contract.js";
import type { Observed } from "./store.js";
import { LINEAR_TICKETS, OPS_WATCH } from "./templates.js";
import { setup } from "./test-world.js";

describe("the read counters (BB-297)", () => {
  it("counts store reads and source calls, and adds no reads of its own", async () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE t (n INTEGER)");
    db.prepare("INSERT INTO t (n) VALUES (1), (2)").run();
    const counts = createReadCounts();
    // The spy counts every row read the database serves, through its own
    // wrapper and callback, so it is independent of the counter under test.
    // Counting on, the counter must report the same number of reads.
    let rawReads = 0;
    const spy = countingDatabase(db, () => {
      rawReads += 1;
    });
    const counted = countingDatabase(spy, () => counts.storeRead());
    await counts.runReconcile(async () => {
      const statement = counted.prepare("SELECT n FROM t");
      expect(statement.get()).toEqual({ n: 1 });
      expect(statement.all()).toHaveLength(2);
      counts.sourceCall();
      counts.sourceCall();
    });
    const on = counts.snapshot().reconcile;
    expect(on.storeReads).toBe(2);
    expect(on.storeReads).toBe(rawReads);
    expect(on.sourceCalls).toBe(2);
    expect(on.reconciles).toBe(1);
    // Counting off (the spy only), the same reads happen: the wrapper added
    // none, so a measured reconcile reads exactly as much as an unmeasured one.
    const before = rawReads;
    await counts.runReconcile(async () => {
      const statement = spy.prepare("SELECT n FROM t");
      statement.get();
      statement.all();
    });
    expect(rawReads - before).toBe(on.storeReads);
  });

  it("keeps a wake's counts apart from the reconcile that triggered it", async () => {
    const counts = createReadCounts();
    counts.beginReconcilePass(3);
    await counts.runReconcile(async () => {
      counts.storeRead();
      counts.sourceCall();
      await counts.runWake(async () => {
        counts.storeRead();
        counts.sourceCall();
        counts.sourceCall();
      });
      counts.storeRead();
    });
    const snapshot = counts.snapshot();
    // The reconcile sees the wake's reads too: the wake happens inside it.
    expect(snapshot.reconcile).toEqual({ storeReads: 3, sourceCalls: 3, reconciles: 1, bindings: 3 });
    // The wake counts only its own.
    expect(snapshot.wake).toEqual({ storeReads: 1, sourceCalls: 2, wakes: 1 });
  });
});

describe("a reconcile pass over a fixed binding set (BB-297)", () => {
  /** The default playbook plus one deployment target, so a merged own pull request opens a watch. */
  const deploymentPlaybook = LINEAR_TICKETS.replace(
    "requeue-default: 2d",
    'requeue-default: 2d\ndeployment:\n  source: github\n  repo: acme/web\n  environment: production\n  carries: "The pin contains the merge."\n  timeout: 1h',
  );

  it("performs the pinned number of store reads and source calls", async () => {
    const t = await setup();
    t.files[playbookPath("linear-tickets")] = deploymentPlaybook;
    t.hooks.forgetConfigs();
    // Warm the config so the pass measures steady-state reconcile load, not a
    // cold config load (which reads Linear/GitHub logins through sourceValidate).
    await t.hooks.loadConfig("p1");
    // A steward thread the looks already point at, so no binding is adopted
    // mid-pass and no wake spawns a thread.
    t.threads.set("thr_steward", { status: "idle", archivedAt: null });

    // Count the GitHub writer's calls independently of the plugin's counter, so
    // the fixture's source-call assertion cannot be circular (BB-297 review 1).
    const githubCalls: string[] = [];
    for (const [name, fn] of Object.entries(t.github)) {
      if (typeof fn !== "function") continue;
      (t.github as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
        githubCalls.push(name);
        return (fn as (...a: unknown[]) => unknown).apply(t.github, args);
      };
    }
    const sourceRpcCalls = () => t.rpcCalls.filter((c) => c.pluginId === SOURCE_PLUGIN_IDS.linear || c.pluginId === SOURCE_PLUGIN_IDS.github).length;

    const bind = (key: string, entityId: string) => {
      const b = t.hooks.store.create({
        projectId: "p1",
        source: "linear",
        entityId,
        entityKey: key,
        url: null,
        title: key,
        kind: "ticket",
        playbook: "linear-tickets",
        playbookVersion: "v1",
        parentBindingId: null,
        phase: "In Progress",
        stage: "build",
      });
      return t.hooks.store.patch(b.id, { threadId: "thr_steward" });
    };

    // Binding 1: the gate-met shape — a parked worker and two open own pull
    // requests (the second is not gate-met). The worker's result names both, so
    // both are its own.
    const b1 = bind("ENG-12", "uuid-12");
    t.entities.set("uuid-12", issue({ id: "uuid-12", key: "ENG-12", state: "In Progress", stateType: "started", linkedPulls: [{ key: "acme/web#7", url: "https://github.com/acme/web/pull/7" }, { key: "acme/web#8", url: "https://github.com/acme/web/pull/8" }] }));
    t.entities.set("acme/web#7", pull({ id: "acme/web#7", key: "acme/web#7", url: "https://github.com/acme/web/pull/7", state: "open" }, { head: "bb/eng-12-retry" }));
    t.entities.set("acme/web#8", pull({ id: "acme/web#8", key: "acme/web#8", url: "https://github.com/acme/web/pull/8", state: "open" }, { head: "bb/eng-12-retry" }));
    t.hooks.store.addWorker("thr_w1", b1.id, "ENG-12: implement");
    t.hooks.store.setWorker("thr_w1", "finished", "Watching acme/web#7 and acme/web#8 for the review.");
    // BB-329: the parked worker is explicit (its own `worker_park` call), so
    // the merge gate treats it as owning the landing order.
    t.hooks.store.parkWorker("thr_w1", "the review");

    // Binding 2: a deployment watch. The merged own pull request opens the
    // watch and the look reads GitHub for its deployment.
    const b2 = bind("ENG-13", "uuid-13");
    t.entities.set("uuid-13", issue({ id: "uuid-13", key: "ENG-13", state: "In Progress", stateType: "started", linkedPulls: [{ key: "acme/web#9", url: "https://github.com/acme/web/pull/9" }] }));
    t.entities.set("acme/web#9", pull({ id: "acme/web#9", key: "acme/web#9", url: "https://github.com/acme/web/pull/9", state: "merged" }, { merged: true, mergeCommit: "a".repeat(40), head: "bb/eng-13-merge" }));
    t.hooks.store.addWorker("thr_w2", b2.id, "ENG-13: implement");
    t.hooks.store.setWorker("thr_w2", "finished", "Merged acme/web#9.");

    // Binding 3: a typed wait — a dated requeue.
    const b3 = bind("ENG-14", "uuid-14");
    t.entities.set("uuid-14", issue({ id: "uuid-14", key: "ENG-14", state: "In Progress", stateType: "started" }));
    t.hooks.store.patch(b3.id, { requeueUntil: t.now() + 100_000 });

    // Binding 4: a free-text wait.
    const b4 = bind("ENG-15", "uuid-15");
    t.entities.set("uuid-15", issue({ id: "uuid-15", key: "ENG-15", state: "In Progress", stateType: "started" }));
    t.hooks.store.patch(b4.id, {
      status: { phase: "In Progress", summary: "Waiting on the vendor.", nextAction: "Wait for the vendor.", actor: "other", waitingOn: "the vendor", requeueAfterMs: null, conditions: [], resources: { workers: [], pullRequests: [], children: [] }, at: t.now() },
    });

    // One reconcile pass over the fixed set, measured as the sweep measures one.
    const beforeSourceRpc = sourceRpcCalls();
    githubCalls.length = 0;
    await t.hooks.reconcilePass("p1");
    const { reconcile, wake } = t.hooks.readCounts.snapshot();
    // The source count is checked against the world's own call log: the source
    // plugin RPCs plus the GitHub writer calls the pass actually made. This is
    // what caught the uncounted writer (BB-297 review 1).
    expect(reconcile.sourceCalls).toBe(sourceRpcCalls() - beforeSourceRpc + githubCalls.length);
    // The pinned baseline. Update these numbers only in a child that explains
    // the change in its pull request body; never loosen them to inequalities.
    // BB-322 lowered the reconcile reads 190 → 183: `syncPullApproval` no
    // longer re-reads the recorded project approvals (and no longer computes a
    // second gate) because the reconcile hands it the one assessment it just
    // built. The wake fell 16 → 15 for the same reason: `wakeInner` reads the
    // assessment the reconcile passed in, not `projectApprovals` again.
    // BB-323 raised the reconcile reads 183 → 185: `archiveWorkers` asks
    // `reviewersOf` for a finished worker's live reviewers as well as its
    // descendants, so a parentless reviewer keeps the worker unarchived. That
    // is the worker row and its binding, two store reads.
    // BB-327 raised them 185 → 194: `assessBinding` reads the remembered
    // delegate set and the reviewer-request record for each of the three own
    // pull requests (web#7, web#8, web#9), two store reads each, and
    // `syncPullApproval` reads the remembered set once per pull to forget a
    // requester the owner withdrew without a review.
    // BB-329 lowered them 194 → 193: the merge gate's `parkedWorkerOwnsAnother`
    // now reads the parked state from the one assessment the reconcile already
    // built, instead of calling `store.workers(b.id)` a second time.
    // BB-386 raised them 193 → 197: `pullBelongsToTicket` reads the pull
    // request's handoff row (cached after the first read) so a moved pull
    // request belongs to its new binding — three own pull requests — and
    // `reconcileOnce` reads the handed-off pull list once for the pass.
    // BB-400 lowered them 197 → 185: the reconcile's idle wake reads the
    // assessment it already built (`assessment.liveness.idleBase`) instead of
    // calling `assessIdle` with fresh `store.openNeeds`/`store.openEscalations`
    // rows, which `buildAssessmentInput` had already read. That is three store
    // reads per binding (openNeeds is two statements, openEscalations one),
    // twelve over the four bindings.
    // BB-413 (C7) lowered them 185 → 169: `assess()` no longer reads
    // `AssessmentInput.sources`, so `buildAssessmentInput` no longer calls
    // the wake-sources helper, whose `store.workers`, `store.openEscalations` and
    // `store.openNeeds` (two statements) duplicated rows the look already held.
    // That is four store reads per binding, sixteen over the four bindings. No
    // read is added.
    // BB-423 lowered them 169 → 157: `userWaiting` reuses the assessment
    // input's `needs`/`escalations` (`buildAssessmentInput` already read them)
    // instead of re-reading `store.openNeeds` (two statements) and
    // `store.openEscalations` (one), three reads per binding, twelve over the
    // four bindings. The stored assessment row is read at most once per
    // reconcile: the `signalNeedActionability` before/after views share one
    // read, and the typed-wait prior fingerprint comes from the joined
    // `assessedLiveness` rather than a second `store.assessment` read.
    expect(reconcile).toEqual({ storeReads: 157, sourceCalls: 12, reconciles: 4, bindings: 4 });
    expect(wake).toEqual({ storeReads: 15, sourceCalls: 0, wakes: 1 });
  });

  it("reports the pass in bb stewards stats, text and JSON (BB-297)", async () => {
    const t = await setup();
    t.files[playbookPath("linear-tickets")] = deploymentPlaybook;
    t.hooks.forgetConfigs();
    t.threads.set("thr_steward", { status: "idle", archivedAt: null });
    t.entities.set("uuid-12", issue({ id: "uuid-12", key: "ENG-12", state: "In Progress", stateType: "started" }));
    t.hooks.store.patch(t.hooks.store.create({ projectId: "p1", source: "linear", entityId: "uuid-12", entityKey: "ENG-12", url: null, title: "ENG-12", kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "In Progress", stage: "build" }).id, { threadId: "thr_steward" });
    await t.hooks.reconcilePass("p1");
    const json = JSON.parse((await t.harness.behavior.runCli(["stats", "--json"])).stdout) as { reads: { reconcile: { storeReads: number; sourceCalls: number; reconciles: number; bindings: number }; wake: { storeReads: number; sourceCalls: number; wakes: number } } };
    expect(json.reads.reconcile).toEqual(t.hooks.readCounts.snapshot().reconcile);
    expect(json.reads.reconcile.bindings).toBe(1);
    expect(json.reads.wake).toEqual(t.hooks.readCounts.snapshot().wake);
    const text = (await t.harness.behavior.runCli(["stats"])).stdout;
    expect(text).toMatch(/Reads and source calls \(BB-297\):/u);
    expect(text).toMatch(/reconcile pass: \d+ store reads, \d+ source calls over \d+ reconciles? at 1 binding \(\d+\.\d reads, \d+\.\d calls per reconcile\)/u);
    expect(text).toMatch(/wake: \d+ store reads, \d+ source calls over \d+ wakes? \(\d+\.\d reads, \d+\.\d calls per wake\)/u);
  });
});

// BB-423: the stored assessment row is read at most once per reconcile and the
// value reused. `signalNeedActionability` computes a before and an after view
// of every open gate item and used to read `store.assessment` (and the
// project approvals, remembered requesters and re-requested delegates) once per
// view; it now reads the row once and hands it to both. The typed-wait prior
// fingerprint reads the joined `assessedLiveness.waited` instead of a second
// `store.assessment`. A ticket binding with an open gate item exercises the
// first path; an ops binding has no assessment to compose and exercises the
// second. The counts are pinned, not loosened to an inequality.
describe("the stored assessment is read at most once per reconcile (BB-423)", () => {
  /** Count `store.assessment` calls; the counter adds no store read of its own. */
  const countAssessmentReads = (t: Awaited<ReturnType<typeof setup>>): (() => number) => {
    let calls = 0;
    const store = t.hooks.store as unknown as Record<string, unknown>;
    const original = (store.assessment as (...a: unknown[]) => unknown).bind(store);
    store.assessment = (...args: unknown[]) => {
      calls += 1;
      return original(...args);
    };
    return () => calls;
  };

  it("a ticket binding with an open merge item reads it once", async () => {
    const t = await setup();
    t.entities.set("uuid-12", issue({ id: "uuid-12", key: "ENG-12", state: "In Progress", stateType: "started", linkedPulls: [{ key: "acme/web#7", url: "https://github.com/acme/web/pull/7" }] }));
    t.entities.set("acme/web#7", pull({ id: "acme/web#7", key: "acme/web#7", url: "https://github.com/acme/web/pull/7", state: "open", comments: [comment({ id: "r1", author: "jane", body: "<!-- bb-review round=1 sha=aaaaaaa1 verdict=approved lane=no-review -->", signedBy: "thr_reviewer", createdAt: "2026-10-14T16:00:00Z" })] }, { head: "bb/eng-12-retry", checks: { state: "success", failing: [] } }));
    const b = t.hooks.store.create({ projectId: "p1", source: "linear", entityId: "uuid-12", entityKey: "ENG-12", url: null, title: "ENG-12", kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "In Progress", stage: "build" });
    t.hooks.store.patch(b.id, { threadId: "thr_steward" });
    t.hooks.store.addWorker("thr_w1", b.id, "ENG-12: implement");
    t.hooks.store.setWorker("thr_w1", "finished", "Watching acme/web#7 for the review.");
    t.hooks.store.fileNeed({ bindingId: b.id, kind: "merge", url: "https://github.com/acme/web/pull/7", what: "Merge acme/web#7", how: null, filedBy: "steward" });
    t.threads.set("thr_steward", { status: "idle", archivedAt: null });
    await t.hooks.loadConfig("p1");
    // The first look writes the snapshot the second look's gate item reads.
    await t.hooks.reconcilePass("p1");
    const assessmentReads = countAssessmentReads(t);
    await t.hooks.reconcilePass("p1");
    expect(assessmentReads()).toBe(1);
  });

  it("an ops binding reads it zero times", async () => {
    const kubectl = async (args: string[]): Promise<KubectlResult> => (args[0] === "get" ? { exitCode: 0, stdout: args.includes("json") ? JSON.stringify({ items: [] }) : "", stderr: "" } : { exitCode: 0, stdout: "yes\n", stderr: "" });
    const t = await setup({ kubectl });
    t.files[PROJECT_FILE] = JSON.stringify({ version: 1, linear: { teams: ["ENG"] }, ops: { targets: [{ kind: "k8s-namespace", name: "web-production" }] } });
    t.files[playbookPath("ops-watch")] = OPS_WATCH;
    t.hooks.forgetConfigs();
    const target = "k8s-namespace/web-production";
    const b = t.hooks.store.create({ projectId: "p1", source: "ops", entityId: target, entityKey: target, url: null, title: "Ops watch: web-production", kind: "ops", playbook: "ops-watch", playbookVersion: "v1", parentBindingId: null, phase: "watching", stage: "watch" });
    t.hooks.store.patch(b.id, { threadId: "thr_ops" });
    t.threads.set("thr_ops", { status: "idle", archivedAt: null });
    await t.hooks.loadConfig("p1");
    const assessmentReads = countAssessmentReads(t);
    await t.hooks.reconcilePass("p1");
    expect(assessmentReads()).toBe(0);
  });

  // BB-423 review round 1: `assessedGate` is a read-modify-write. With the row
  // cached, the second view's rebuild must start from the row the first view
  // stored, not the pre-write row, or the first pull's entry is dropped. The
  // two gate items on two pulls must both survive. The outside-look case reads
  // the store fresh per view; the inside-look case exercises `lookGateStore`'s
  // cache refresh (BB-423 review round 2), and fails when that refresh is
  // disabled.
  const twoPullSignal = async () => {
    const t = await setup();
    const web = pull({ id: "acme/web#7", key: "acme/web#7", url: "https://github.com/acme/web/pull/7", state: "open" });
    const api = pull({ id: "acme/api#8", key: "acme/api#8", url: "https://github.com/acme/api/pull/8", state: "open" });
    const entity = issue({ id: "uuid-12", key: "ENG-12", state: "In Progress", stateType: "started", linkedPulls: [{ key: "acme/web#7", url: "https://github.com/acme/web/pull/7" }, { key: "acme/api#8", url: "https://github.com/acme/api/pull/8" }] });
    const b = t.hooks.store.create({ projectId: "p1", source: "linear", entityId: "uuid-12", entityKey: "ENG-12", url: null, title: "ENG-12", kind: "ticket", playbook: "linear-tickets", playbookVersion: "v1", parentBindingId: null, phase: "In Progress", stage: "build" });
    t.hooks.store.patch(b.id, { threadId: "thr_steward" });
    t.hooks.store.fileNeed({ bindingId: b.id, kind: "merge", url: "https://github.com/acme/web/pull/7", what: "Merge acme/web#7", how: null, filedBy: "steward" });
    t.hooks.store.fileNeed({ bindingId: b.id, kind: "merge", url: "https://github.com/acme/api/pull/8", what: "Merge acme/api#8", how: null, filedBy: "steward" });
    const snap: Observed = { entity, pulls: [web, api], at: t.now() };
    t.hooks.store.patch(b.id, { lastSnapshot: snap });
    // An assessment with no gate entries, so each view's `assessedGate` misses
    // its key and rebuilds the pull list from the row it holds.
    t.hooks.store.recordAssessment({ bindingId: b.id, at: t.now(), gate: { pulls: [] }, worker: {}, liveness: {} });
    return { t, b, snap };
  };
  const storedPulls = (t: Awaited<ReturnType<typeof setup>>, bindingId: string) => ((t.hooks.store.assessment(bindingId)?.gate as { pulls?: Array<{ pull: string }> }).pulls ?? []).map((p) => p.pull).sort();

  it("keeps both gate entries when two gate items write outside a look", async () => {
    const { t, b, snap } = await twoPullSignal();
    t.hooks.signalNeedActionability(b.id, snap);
    expect(storedPulls(t, b.id)).toEqual(["acme/api#8", "acme/web#7"]);
  });

  it("keeps both gate entries when two gate items write inside a look", async () => {
    const { t, b, snap } = await twoPullSignal();
    // Inside a look the row is cached; the write must refresh the cache, or the
    // second pull's rebuild drops the first pull's entry.
    t.hooks.signalNeedActionabilityInLook(b.id, snap);
    expect(storedPulls(t, b.id)).toEqual(["acme/api#8", "acme/web#7"]);
  });
});
