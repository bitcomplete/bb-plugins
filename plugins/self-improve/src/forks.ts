import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Problem } from "./domain/types.js";
import type { Actor, Store } from "./store.js";

/**
 * Fork and fix: for a problem caused by a built-in BB plugin that can be forked, a coding thread copies the plugin's
 * source into the worker environment, fixes it with a regression test, and runs the copy's own checks. The owner then
 * opens a pull request upstream or keeps the fork. Self improve never pushes, installs or removes a plugin itself.
 */
export type ForkState = "working" | "passed" | "failed" | "not-forkable";
export interface ForkAttempt { atMs: number; outcome: Exclude<ForkState, "working">; summary: string; checks: string; diffStat: string; commit: string | null }
export interface ForkRecord {
  id: string; problemId: string; plugin: { id: string; name: string };
  /** BB version and commit the fork was taken from; the commit is null when BB doesn't report one. */
  bbVersion: string; bbCommit: string | null;
  /** Folder of the fork, relative to the worker environment. */
  path: string;
  /** Absolute folder of the fork, as its thread reported it. */
  absolutePath: string | null; threadId: string | null; state: ForkState; attempts: ForkAttempt[];
  choice: "upstream-pr" | "keep" | null; createdAtMs: number; updatedAtMs: number;
}
const NS = "plugin-forks";

/** Finds an installed built-in plugin by ID or name in BB's plugin list. Plugins installed from Git or npm are not forked. */
export function builtinPlugin(rows: unknown, name: string): { id: string; name: string } | null {
  const list = Array.isArray(rows) ? rows : (rows as { plugins?: unknown[] } | null)?.plugins ?? [];
  const match = (list as Array<Record<string, unknown>>).find(p => p.id === name || p.name === name);
  if (!match || typeof match.id !== "string") return null;
  const source = match.resolvedSource as { kind?: string } | undefined, raw = typeof match.source === "string" ? match.source : "";
  if (source?.kind !== "builtin" && !raw.startsWith("builtin:")) return null;
  const builtinName = raw.startsWith("builtin:") ? raw.slice("builtin:".length) : match.id;
  return { id: match.id, name: builtinName };
}

export const listForks = (store: Store) => store.list<ForkRecord>(NS).sort((a, b) => a.createdAtMs - b.createdAtMs);
export const forkByThread = (store: Store, threadId: string) => listForks(store).find(f => f.threadId === threadId) ?? null;
export const forkForProblem = (store: Store, problemId: string) => listForks(store).filter(f => f.problemId === problemId).at(-1) ?? null;

/** Starts a fork record; the caller spawns its thread and binds it with bindForkThread. One open fork per problem. */
export function createFork(store: Store, input: { problem: Problem; plugin: { id: string; name: string }; bbVersion: string; bbCommit: string | null }, actor: Actor, now = Date.now()): ForkRecord {
  return store.transaction(() => {
    const open = forkForProblem(store, input.problem.id);
    if (open && open.state === "working") throw new Error("A fork for this problem is already being worked on");
    const record: ForkRecord = { id: randomUUID(), problemId: input.problem.id, plugin: input.plugin, bbVersion: input.bbVersion, bbCommit: input.bbCommit,
      path: `forks/${input.plugin.name}`, absolutePath: null, threadId: null, state: "working", attempts: [], choice: null, createdAtMs: now, updatedAtMs: now };
    store.createAudited(NS, record.id, record, actor, `Fork ${input.plugin.name} to fix a problem`);
    return record;
  });
}
export function bindForkThread(store: Store, forkId: string, threadId: string): void {
  store.transaction(() => { const record = store.get<ForkRecord>(NS, forkId); if (record) store.put(NS, forkId, { ...record, threadId }); });
}
function update(store: Store, forkId: string, change: (record: ForkRecord) => ForkRecord, actor: Actor, reason: string): ForkRecord {
  return store.transaction(() => {
    const record = store.get<ForkRecord>(NS, forkId); if (!record) throw new Error("Fork not found");
    const next = change(record); store.edit(NS, forkId, store.version(NS, forkId), next, actor, reason); return next;
  });
}

export const forkResultSchema = z.object({
  outcome: z.enum(["passed", "failed", "not-forkable"]).describe("passed: the fork's install, typecheck, tests (with the new regression test) and plugin build all pass. failed: they don't yet. not-forkable: the plugin doesn't meet the forkable criteria."),
  summary: z.string().trim().min(1).max(4000).describe("What you changed and why, or why it isn't forkable"),
  checks: z.string().max(20000).default("").describe("The commands you ran and the end of their output"),
  diffStat: z.string().max(4000).default("").describe("git diff --stat against the original copy"),
  commit: z.string().regex(/^[0-9a-f]{7,40}$/).nullable().default(null).describe("The fork's commit with the fix"),
  forkPath: z.string().startsWith("/").max(1000).nullable().default(null).describe("Absolute path of the fork folder"),
}).strict();
/** Records one round of work reported by the fork's thread; a thread may report several times while it iterates. */
export function recordForkResult(store: Store, threadId: string, input: z.infer<typeof forkResultSchema>, clean: (text: string) => string, now = Date.now()): ForkRecord {
  const fork = forkByThread(store, threadId); if (!fork) throw new Error("This tool is available only in a Self improve fork thread");
  const attempt: ForkAttempt = { atMs: now, outcome: input.outcome, summary: clean(input.summary), checks: clean(input.checks).slice(-20000), diffStat: clean(input.diffStat), commit: input.commit };
  return update(store, fork.id, record => ({ ...record, state: input.outcome, absolutePath: input.forkPath ?? record.absolutePath, attempts: [...record.attempts, attempt].slice(-20), updatedAtMs: now }), { kind: "chat", id: threadId }, `Fork ${input.outcome}`);
}
/** The owner's choice once a fork passes. */
export function chooseForkOutcome(store: Store, forkId: string, choice: "upstream-pr" | "keep", actor: Actor, now = Date.now()): ForkRecord {
  return update(store, forkId, record => {
    if (record.state !== "passed") throw new Error("Only a fork whose checks pass can be sent upstream or kept");
    return { ...record, choice, updatedAtMs: now };
  }, actor, choice === "keep" ? "Keep a fork" : "Prepare a fork for an upstream pull request");
}

/** Commands the owner runs to use a kept fork, and to go back to the built-in. */
export function forkCommands(record: ForkRecord) {
  const path = record.absolutePath ?? `<worker environment>/${record.path}`;
  return {
    use: [`bb plugin remove ${record.plugin.id}`, `bb plugin install ${path}`],
    switchBack: [`bb plugin remove ${record.plugin.id}`, `bb plugin install builtin:${record.plugin.name}`],
    note: "Removing a plugin deletes its settings; note any you changed before switching.",
  };
}
/** Whether the running BB is newer than the one the fork was taken from, so its built-in may have changed. */
export const builtinChanged = (record: ForkRecord, current: { version: string; commit: string | null }) =>
  current.version !== record.bbVersion || (current.commit !== null && record.bbCommit !== null && current.commit !== record.bbCommit);

/** The coding thread's brief. */
export function forkPrompt(record: ForkRecord, report: { title: string; body: string }): string {
  const ref = record.bbCommit ?? `the release for BB ${record.bbVersion} (main if no tag or commit matches; say so)`;
  return [
    `Fork and fix the built-in BB plugin "${record.plugin.name}" (plugin ID ${record.plugin.id}) so the problem below stops happening.`,
    "",
    "1. Get the plugin's source: clone https://github.com/get-bb/bb (shallow is fine) at " + ref + " into a temporary folder outside this environment's repositories.",
    `2. Check it is forkable: plugins/${record.plugin.name} must be listed in scripts/forkable-plugins.json and meet docs/forkable-plugins.md. If it isn't, stop and report not-forkable with the reason.`,
    `3. Make the fork at ${record.path} in this environment, the way scripts/check-plugin-forks.mjs copies a plugin (the rewrite in scripts/lib/plugin-fork.mjs: registry items, @/* paths, published SDK and npm packages, --legacy-peer-deps). Make it its own git repository and commit the untouched copy first.`,
    "4. Confirm the untouched copy installs, typechecks, tests and builds (bb plugin build). Then make the fix, add a test that fails without it, and run the same checks again. Keep names unchanged. Commit the fix.",
    "5. Report with self_improve_fork_report after each round: failed while you're still iterating, passed once everything passes, not-forkable if step 2 fails. Include the commands and the end of their output, and the diff stat against the untouched copy.",
    "",
    "Do not push anything, open pull requests, or install, enable, disable or remove plugins; the owner decides what happens next. Stay within this environment and the temporary clone.",
    "",
    "The problem:",
    "",
    report.body,
  ].join("\n");
}
export const UPSTREAM_PR_MESSAGE = (record: ForkRecord) => [
  `The owner wants to send this fix upstream to get-bb/bb. In the temporary clone, create a branch with the same change applied to plugins/${record.plugin.name} (not the fork's rewritten files), including the regression test, and commit it.`,
  "Write the pull request title and description (what was wrong, the fix, how it was tested) to PULL_REQUEST.md in the fork folder, and tell the owner the exact commands to push the branch and open the pull request. Do not push or open it yourself.",
].join("\n");
