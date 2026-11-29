import type { AgentRunUsage, UsageView } from "../usage.js";
import type { ForkRecord, forkCommands } from "../forks.js";
import type { Problem, RankedSolution, Solution, Vote } from "../domain/types.js";

export interface DashboardData {
  problems: Problem[];
  /** Preserve the selected solution's optional portability declaration; absence means unknown. */
  solutions: Solution[];
  ranking: RankedSolution[];
  runs: Array<{ id: string; stage: string; status: string; startedAt: number; endedAt: number | null; counts: Record<string, number>; errors: string[] }>;
  versions: Record<string, number>;
  /** Improvements added to agent turns, and passing fixes waiting to be applied. */
  improvements?: { autoApply: boolean; scope: "listed-projects" | "all-except-worker";
    applied: Array<{ solutionId: string; revision: string; content: string; source: "automatic" | "owner"; enabled: boolean; appliedAtMs: number; updatedAtMs: number; waiting: boolean; usage: { turns: number; lastAtMs: number | null } }>;
    awaiting: string[] };
  /** First-run checklist state. */
  setup?: { worker: boolean; model: boolean; mined: boolean; scheduled: boolean; testCases: boolean; minerQueued: boolean;
    /** How the most recent search for problems ended. */
    lastSearch?: { status: "succeeded" | "failed"; endedAtMs: number; sessions: number; problems: number; votes: number; error: string | null } | null };
  health: { enabled: boolean; issues: string[]; notes?: string[]; workerProjectId?: string };
  /** Tokens and reported cost of agent work: overall, per run and per solution. */
  usage: { total: UsageView; recentRuns: AgentRunUsage[]; bySolution: Record<string, UsageView> };
  votes?: Vote[];
  /** Forks of built-in plugins made to fix a problem, with the commands to use one or switch back. */
  forks?: Array<ForkRecord & { commands: ReturnType<typeof forkCommands>; builtinChanged: boolean }>;
  objectives?: Array<{ id: string; problemId: string; kind: "problem" | "goal"; title: string; description: string; metric: { name: string; unit: string; target: number; direction: "lower" | "higher" } | null; focus: { priority: number } | null }>;
}
export interface Selection { kind: "problem" | "solution"; id: string }
export interface ObjectiveInput {
  requestId: string; kind: "problem" | "goal"; title: string; description: string; priority: "normal" | "focus";
  metric?: { name: string; unit: string; target: number; direction: "lower" | "higher" };
}
export interface DashboardApi {
  dashboard(input: Record<string, never>): Promise<DashboardData>;
  findProblems?(input: Record<string, never>): Promise<{ jobId: string }>;
  problemReport?(input: { problemId: string }): Promise<{ title: string; body: string; issueUrl: string | null; builtin?: { id: string; name: string } | null }>;
  getSettings?(input: Record<string, never>): Promise<import("../../server/settings.js").SettingsView>;
  saveSettings?(input: { expectedRevision: string; patch: Record<string, unknown> }): Promise<import("../../server/settings.js").SettingsView>;
  setScheduled?(input: { enabled: boolean }): Promise<import("../../server/settings.js").SettingsView>;
  saveTestCases?(input: { cases: Array<{ input: string; expected: string; group?: string }> }): Promise<import("../../server/settings.js").SettingsView>;
  setDairToken?(input: { token: string | null }): Promise<import("../../server/settings.js").SettingsView>;
  workerOptions?(input: Record<string, never>): Promise<{ projects: Array<{ id: string; name: string }>; environments: Array<{ id: string; projectId: string; label: string }> }>;
  forkPlugin?(input: { problemId: string }): Promise<{ forkId: string; threadId: string }>;
  chooseForkOutcome?(input: { forkId: string; choice: "upstream-pr" | "keep" }): Promise<unknown>;
  applyImprovement?(input: { solutionId: string }): Promise<unknown>;
  setImprovementEnabled?(input: { solutionId: string; enabled: boolean }): Promise<unknown>;
  setAutoApply?(input: { autoApply: boolean }): Promise<{ autoApply: boolean }>;
  startChat(input: { kind: Selection["kind"]; id: string; projectId: string }): Promise<{ threadId: string }>;
  createObjective(input: ObjectiveInput): Promise<{ id: string }>;
}
