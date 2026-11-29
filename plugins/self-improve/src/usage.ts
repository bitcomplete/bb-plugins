import { randomUUID } from "node:crypto";
import { z } from "zod";
import { stableJson } from "./domain/shared.js";
import type { Store } from "./store.js";
import type { NativeTaskHooks, NativeTaskIdentity, NativeTaskSettlement } from "./native-tasks.js";
import { NativeUsageLedger, type NativeUsageRead, type NativeUsageSdk } from "./native-usage.js";
import { resolveSolutionHistory } from "./solution-history.js";

const id = z.string().min(1).max(500).refine(value => value.trim() === value && value.trim().length > 0);
const time = z.number().int().nonnegative().max(8_640_000_000_000_000);
const identitySchema = z.object({ taskId: id, stage: id, runId: id.optional(), solutionId: id.optional(), providerId: id, model: id, startedAtMs: time }).strict();
const settlementSchema = identitySchema.extend({
  threadId: id.nullable(), status: z.enum(["completed", "failed", "cancelled", "uncertain"]), endedAtMs: time,
  error: z.string().nullable(), dispatched: z.boolean(), cleanupPending: z.boolean(),
}).strict();
const recordSchema = z.object({ identity: identitySchema, admittedAtMs: time, settlement: settlementSchema.nullable(), collectionIssue: z.string().nullable() }).strict();
type TaskRecord = z.infer<typeof recordSchema>;
const NS = "native-accounting-tasks";
const binding = (record: TaskRecord) => ({ taskId: record.identity.taskId, threadId: record.settlement!.threadId!, providerId: record.identity.providerId, requestedModel: record.identity.model });
/** A task holds a concurrency slot until it has settled and its thread is known and cleaned up. */
const occupying = (record: TaskRecord) => !record.settlement || record.settlement.cleanupPending || (record.settlement.dispatched && record.settlement.threadId === null);
const same = (a: NativeTaskIdentity, b: NativeTaskIdentity) => stableJson(identitySchema.parse(a)) === stableJson(identitySchema.parse(b));
const identityOf = (task: NativeTaskSettlement): NativeTaskIdentity => ({ taskId: task.taskId, stage: task.stage, providerId: task.providerId, model: task.model, startedAtMs: task.startedAtMs,
  ...(task.runId === undefined ? {} : { runId: task.runId }), ...(task.solutionId === undefined ? {} : { solutionId: task.solutionId }) });

/** What one view of agent work used. Each provider session is counted once, with its latest report. */
export interface UsageView {
  agentSessions: number; chats: number;
  /** Tokens BB reported. */
  tokens: number;
  /** Cost the provider reported, per currency. Subscription providers usually report none. */
  costs: Array<{ currency: string; micros: number }>;
  /** Sessions with no token report yet; reports usually arrive within a minute or two. */
  unreported: number;
}
/** One run of agent work (a mining pass, a build…) and what it used. */
export interface AgentRunUsage { runId: string; stage: string; solutionId: string | null; tasks: number; startedAtMs: number; tokens: number; costs: UsageView["costs"] }
/** One unit of measured work: an agent task or an editing chat. */
export interface MeasuredWork { kind: "task" | "chat"; stage: string; runId?: string; solutionId?: string; startedAtMs: number; usage: NativeUsageRead | null }
export interface UsageOptions {
  store: Store; sdk: NativeUsageSdk; maxConcurrent: () => number; now?: () => number;
  /** Editing chats, measured alongside agent tasks. */
  chats?: () => ReadonlyArray<{ solutionId?: string; createdAtMs: number; usage: NativeUsageRead }>;
  usage?: NativeUsageLedger; collectionTimeoutMs?: number;
}

function rollup(work: readonly MeasuredWork[]): UsageView {
  const sessions = new Map<string, { tokens: number; cost: { amount: number; currency: string } | null }>();
  let unreported = 0;
  for (const item of work) {
    if (!item.usage?.sessions.some(s => s.tokens)) unreported++;
    for (const session of item.usage?.sessions ?? []) {
      const key = `${item.usage!.providerId}:${session.providerSessionId}`, previous = sessions.get(key);
      sessions.set(key, { tokens: Math.max(previous?.tokens ?? 0, session.tokens?.totalTokens ?? 0), cost: session.cost ?? previous?.cost ?? null });
    }
  }
  const costs = new Map<string, number>();
  for (const { cost } of sessions.values()) if (cost) costs.set(cost.currency, (costs.get(cost.currency) ?? 0) + Math.ceil(cost.amount * 1_000_000));
  return { agentSessions: work.filter(w => w.kind === "task").length, chats: work.filter(w => w.kind === "chat").length,
    tokens: [...sessions.values()].reduce((total, s) => total + s.tokens, 0),
    costs: [...costs].sort(([a], [b]) => a.localeCompare(b)).map(([currency, micros]) => ({ currency, micros })), unreported };
}

/**
 * Tracks every agent session Self improve starts and the tokens and cost BB reports for it.
 * Admission enforces the concurrency limit; nothing else stops work.
 */
export class Usage implements NativeTaskHooks {
  readonly ledger: NativeUsageLedger;
  private readonly now: () => number;
  constructor(readonly options: UsageOptions) {
    this.ledger = options.usage ?? new NativeUsageLedger(options.store);
    this.now = options.now ?? Date.now;
  }
  private records(): TaskRecord[] { return this.options.store.list(NS).map(value => recordSchema.parse(value)); }
  private read(taskId: string): TaskRecord | null { const value = this.options.store.get(NS, taskId); return value === null ? null : recordSchema.parse(value); }
  private write(record: TaskRecord): void { this.options.store.put(NS, record.identity.taskId, recordSchema.parse(record), this.now()); }

  hooks(): NativeTaskHooks { return { beforeStart: task => this.beforeStart(task), onSettled: task => this.onSettled(task) }; }
  async beforeStart(task: NativeTaskIdentity): Promise<void> {
    const supplied = identitySchema.parse(task), now = time.parse(this.now());
    this.options.store.transaction(() => {
      const previous = this.read(task.taskId);
      if (previous) { if (!same(previous.identity, supplied)) throw new Error("native-accounting-identity-conflict"); return; }
      const limit = this.options.maxConcurrent();
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("native-accounting-concurrency-invalid");
      if (this.records().filter(occupying).length >= limit) throw new Error("native-concurrency-exhausted");
      this.write({ identity: supplied, admittedAtMs: now, settlement: null, collectionIssue: null });
    });
  }
  async onSettled(task: NativeTaskSettlement): Promise<void> {
    const supplied = settlementSchema.parse(task);
    // Provider diagnostic text is not stored here.
    supplied.error = supplied.error === null ? null : /^[a-z0-9-]{1,100}$/.test(supplied.error) ? supplied.error : "native-task-failed";
    const collect = this.options.store.transaction(() => {
      const record = this.read(supplied.taskId);
      if (!record) return false; // Refused admissions also settle; they started nothing.
      if (!same(record.identity, identityOf(supplied))) throw new Error("native-accounting-identity-conflict");
      const old = record.settlement;
      // A late "uncertain" report never replaces a known result or thread.
      let next = old && old.status !== "uncertain" && supplied.status === "uncertain" ? { ...old } : supplied;
      if (old?.threadId) next = { ...next, threadId: old.threadId, cleanupPending: old.cleanupPending && next.cleanupPending };
      if (old && stableJson(old) === stableJson(next)) return false;
      this.write({ ...record, settlement: next, collectionIssue: next.threadId ? "native-usage-collection-pending" : null });
      return !!next.threadId;
    });
    if (collect) await this.collect(supplied.taskId);
  }
  private async collect(taskId: string, externalSignal?: AbortSignal): Promise<void> {
    const record = this.read(taskId); if (!record?.settlement?.threadId) return;
    const collectionId = randomUUID(); this.options.store.put("native-accounting-collections", taskId, { collectionId });
    const signal = AbortSignal.any([AbortSignal.timeout(this.options.collectionTimeoutMs ?? 4000), ...(externalSignal ? [externalSignal] : [])]);
    let issue: string | null;
    try {
      const aborted = new Promise<never>((_, reject) => { if (signal.aborted) reject(new Error("aborted")); else signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }); });
      issue = (await Promise.race([this.ledger.collect(this.options.sdk, binding(record), { signal }), aborted])).retrievalIssue;
    } catch { issue = "native-usage-collection-interrupted"; }
    this.options.store.transaction(() => {
      if (this.options.store.get<{ collectionId: string }>("native-accounting-collections", taskId)?.collectionId !== collectionId) return;
      const latest = this.read(taskId); if (latest) this.write({ ...latest, collectionIssue: issue });
    });
  }
  /** Collects late usage reports, a bounded number of tasks per pass, round-robin. Never starts work. */
  async reconcileUsage(options: { signal?: AbortSignal; maxTasks?: number } = {}): Promise<{ checked: number }> {
    const all = this.records().filter(r => r.settlement?.threadId).sort((a, b) => a.identity.taskId.localeCompare(b.identity.taskId));
    const cursor = this.options.store.get<string>("native-accounting-reconcile", "cursor");
    const index = cursor === null ? 0 : Math.max(0, all.findIndex(r => r.identity.taskId > cursor));
    let checked = 0;
    for (const record of [...all.slice(index), ...all.slice(0, index)].slice(0, options.maxTasks ?? 100)) {
      options.signal?.throwIfAborted(); await this.collect(record.identity.taskId, options.signal);
      this.options.store.put("native-accounting-reconcile", "cursor", record.identity.taskId); checked++;
    }
    return { checked };
  }

  /** Every measured task and chat. */
  work(): MeasuredWork[] {
    const tasks: MeasuredWork[] = this.records().map(r => ({ kind: "task", stage: r.identity.stage, startedAtMs: r.identity.startedAtMs,
      ...(r.identity.runId ? { runId: r.identity.runId } : {}), ...(r.identity.solutionId ? { solutionId: r.identity.solutionId } : {}),
      usage: r.settlement?.threadId ? this.ledger.read(binding(r)) : null }));
    const chats: MeasuredWork[] = (this.options.chats?.() ?? []).map(c => ({ kind: "chat", stage: "chat", startedAtMs: c.createdAtMs, usage: c.usage, ...(c.solutionId ? { solutionId: c.solutionId } : {}) }));
    return [...tasks, ...chats];
  }
  /** Reads everything once; the returned views filter that read. */
  report() {
    const work = this.work();
    return {
      summary: () => rollup(work),
      forRun: (runId: string) => rollup(work.filter(w => w.runId === runId)),
      /** A solution and the earlier IDs it was merged from. */
      forSolution: (solutionId: string) => { const ids = new Set(resolveSolutionHistory(this.options.store, solutionId).solutionIds); return rollup(work.filter(w => w.solutionId !== undefined && ids.has(w.solutionId))); },
      recentRuns: (limit = 20): AgentRunUsage[] => {
        const runs = new Map<string, MeasuredWork[]>();
        for (const w of work) if (w.kind === "task" && w.runId) runs.set(w.runId, [...(runs.get(w.runId) ?? []), w]);
        return [...runs].map(([runId, items]) => { const view = rollup(items);
          return { runId, stage: items[0]!.stage, solutionId: items[0]!.solutionId ?? null, tasks: items.length, startedAtMs: Math.min(...items.map(i => i.startedAtMs)), tokens: view.tokens, costs: view.costs };
        }).sort((a, b) => b.startedAtMs - a.startedAtMs).slice(0, limit);
      },
    };
  }
  summary(): UsageView { return this.report().summary(); }
}
