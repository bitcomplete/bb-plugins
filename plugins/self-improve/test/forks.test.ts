import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { builtinChanged, builtinPlugin, chooseForkOutcome, createFork, forkByThread, forkCommands, forkPrompt, bindForkThread, recordForkResult, forkResultSchema } from "../src/forks.js";
import { MIGRATIONS, Store } from "../src/store.js";
import { problem } from "./domain/fixtures.js";

const dbs: Database.Database[] = [];
afterEach(() => { for (const db of dbs.splice(0)) db.close(); });
const store = () => { const db = new Database(":memory:"); dbs.push(db); MIGRATIONS.forEach(sql => db.exec(sql)); return new Store(db); };
const owner = { kind: "owner" as const, id: "test" };
const start = (s: Store) => { const fork = createFork(s, { problem: { ...problem(), location: { kind: "plugin", name: "drafts" } }, plugin: { id: "bb--drafts", name: "drafts" }, bbVersion: "0.50.1", bbCommit: "abc1234" }, owner); bindForkThread(s, fork.id, "thr_fork"); return fork; };

it("recognises only plugins that ship with BB", () => {
  const rows = [{ id: "bb--drafts", resolvedSource: { kind: "builtin" }, source: "builtin:drafts" }, { id: "github-watcher", resolvedSource: { kind: "git", url: "https://github.com/org/repo.git" } }];
  expect(builtinPlugin(rows, "bb--drafts")).toEqual({ id: "bb--drafts", name: "drafts" });
  expect(builtinPlugin({ plugins: rows }, "github-watcher")).toBeNull();
  expect(builtinPlugin(rows, "missing")).toBeNull();
});

it("tracks a fork from its thread's reports to the owner's choice", () => {
  const s = store(), fork = start(s);
  expect(() => start(s)).toThrow(/already being worked on/);
  expect(() => chooseForkOutcome(s, fork.id, "keep", owner)).toThrow(/checks pass/);
  const report = (outcome: "passed" | "failed") => recordForkResult(s, "thr_fork", forkResultSchema.parse({ outcome, summary: `Round ${outcome} for secret-name`, checks: "npm test", forkPath: "/work/forks/drafts" }), t => t.replaceAll("secret-name", "[redacted]"));
  report("failed");
  const passed = report("passed");
  expect(passed).toMatchObject({ state: "passed", absolutePath: "/work/forks/drafts" });
  expect(passed.attempts.map(a => a.outcome)).toEqual(["failed", "passed"]);
  expect(passed.attempts[0]!.summary).toBe("Round failed for [redacted]");
  expect(() => recordForkResult(s, "thr_other", forkResultSchema.parse({ outcome: "passed", summary: "x" }), t => t)).toThrow(/fork thread/);
  expect(chooseForkOutcome(s, fork.id, "keep", owner).choice).toBe("keep");
  expect(forkCommands(forkByThread(s, "thr_fork")!)).toMatchObject({ use: ["bb plugin remove bb--drafts", "bb plugin install /work/forks/drafts"], switchBack: ["bb plugin remove bb--drafts", "bb plugin install builtin:drafts"] });
});

it("notices when BB has moved on from the version a fork was taken from", () => {
  const s = store(), fork = start(s);
  expect(builtinChanged(fork, { version: "0.50.1", commit: "abc1234" })).toBe(false);
  expect(builtinChanged(fork, { version: "0.51.0", commit: null })).toBe(true);
});

it("briefs the thread to check the criteria, fork locally, test, and leave publishing to the owner", () => {
  const s = store(), prompt = forkPrompt(start(s), { title: "Drafts lost", body: "## What happens\nDrafts vanish" });
  for (const part of ["abc1234", "scripts/forkable-plugins.json", "docs/forkable-plugins.md", "forks/drafts", "a test that fails without it", "self_improve_fork_report", "Do not push anything", "Drafts vanish"]) expect(prompt).toContain(part);
});
