import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config.js";
import type { NativeTaskIdentity, NativeTaskSettlement } from "../src/native-tasks.js";
import { NativeUsageLedger, type NativeUsageSdk } from "../src/native-usage.js";
import { MIGRATIONS, Store } from "../src/store.js";
import { Usage } from "../src/usage.js";

const NOW = Date.parse("2026-11-18T10:00:00Z");
const databases: Database.Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
const identity = (taskId: string, extra: Partial<NativeTaskIdentity> = {}): NativeTaskIdentity => ({ taskId, stage: "builder", providerId: "codex", model: "m", runId: "build-1", solutionId: "s-a", startedAtMs: NOW, ...extra });
const settled = (task: NativeTaskIdentity, extra: Partial<NativeTaskSettlement> = {}): NativeTaskSettlement => ({ ...task, threadId: `thread-${task.taskId}`, status: "completed", endedAtMs: NOW + 1000, error: null, dispatched: true, cleanupPending: false, ...extra });
const tokens = (total: number) => ({ totalTokens: total, inputTokens: total, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 });
const tokenRow = (threadId: string, seq: number, session: string, total: number) => ({ id: `${threadId}-${seq}`, threadId, seq, createdAt: NOW + seq, scope: { kind: "thread" }, type: "thread/tokenUsage/updated", data: { providerThreadId: session, tokenUsage: { total: tokens(total), last: tokens(total) } } });
const costRow = (threadId: string, seq: number, session: string, amount: number) => ({ id: `${threadId}-${seq}`, threadId, seq, createdAt: NOW + seq, scope: { kind: "thread" }, type: "thread/contextWindowUsage/updated", data: { providerThreadId: session, contextWindowUsage: { cost: { amount, currency: "USD" } } } });

function fixture(concurrency = 3) {
  const db = new Database(":memory:"); databases.push(db); MIGRATIONS.forEach(sql => db.exec(sql)); const store = new Store(db);
  const rows = new Map<string, unknown[]>();
  const sdk = { threads: { events: { list: vi.fn(async (input: { threadId: string; afterSeq?: string }) => (rows.get(input.threadId) as Array<{ seq: number }> ?? []).filter(r => r.seq > Number(input.afterSeq ?? -1))) } } } as unknown as NativeUsageSdk;
  const chats: Array<{ solutionId?: string; createdAtMs: number; usage: ReturnType<NativeUsageLedger["read"]> }> = [];
  const usage = new Usage({ store, sdk, maxConcurrent: () => concurrency, now: () => NOW, chats: () => chats });
  return { store, rows, sdk, usage, chats };
}

describe("usage tracking", () => {
  it("has no spending limits to configure", () => {
    expect(defaultConfig()).not.toHaveProperty("budgets");
  });
  it("limits only how many sessions run at once", async () => {
    const { usage } = fixture(1);
    await usage.beforeStart(identity("a"));
    await expect(usage.beforeStart(identity("b"))).rejects.toThrow("native-concurrency-exhausted");
    await usage.onSettled(settled(identity("a")));
    await expect(usage.beforeStart(identity("b"))).resolves.toBeUndefined();
  });
  it("records the tokens and cost BB reports, counting a shared session once", async () => {
    const { usage, rows } = fixture();
    rows.set("thread-a", [tokenRow("thread-a", 1, "s1", 500), costRow("thread-a", 2, "s1", 0.02)]);
    rows.set("thread-b", [tokenRow("thread-b", 1, "s1", 800)]);
    rows.set("thread-c", [tokenRow("thread-c", 1, "s2", 300)]);
    for (const [id, extra] of [["a", {}], ["b", {}], ["c", { stage: "miner", runId: "mine-1", solutionId: undefined, startedAtMs: NOW + 5 }]] as const) {
      const task = identity(id, extra); await usage.beforeStart(task); await usage.onSettled(settled(task));
    }
    const report = usage.report();
    expect(report.summary()).toEqual({ agentSessions: 3, chats: 0, tokens: 1100, costs: [{ currency: "USD", micros: 20_000 }], unreported: 0 });
    expect(report.forRun("build-1").tokens).toBe(800);
    expect(report.recentRuns()).toEqual([
      { runId: "mine-1", stage: "miner", solutionId: null, tasks: 1, startedAtMs: NOW + 5, tokens: 300, costs: [] },
      { runId: "build-1", stage: "builder", solutionId: "s-a", tasks: 2, startedAtMs: NOW, tokens: 800, costs: [{ currency: "USD", micros: 20_000 }] },
    ]);
  });
  it("counts sessions with no report yet, and includes editing chats", async () => {
    const { usage, chats, store } = fixture();
    const task = identity("a"); await usage.beforeStart(task); await usage.onSettled(settled(task));
    const ledger = new NativeUsageLedger(store);
    chats.push({ createdAtMs: NOW, usage: ledger.read({ taskId: "chat-1", threadId: "chat-thread", providerId: "codex", requestedModel: "m" }) });
    expect(usage.summary()).toMatchObject({ agentSessions: 1, chats: 1, tokens: 0, unreported: 2 });
  });
  it("keeps a recorded thread when a late uncertain settlement arrives", async () => {
    const { usage, store } = fixture();
    const task = identity("a"); await usage.beforeStart(task); await usage.onSettled(settled(task));
    await usage.onSettled(settled(task, { status: "uncertain", threadId: null }));
    expect(store.get<{ settlement: { threadId: string; status: string } }>("native-accounting-tasks", "a")!.settlement).toMatchObject({ threadId: "thread-a", status: "completed" });
  });
});
