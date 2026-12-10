import { executionSelectionSchema, type ExecutionSettingsView } from "./native-execution.js";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { AppliedImprovement } from "./improvements.js";
import type { ForkRecord } from "./forks.js";
import type { SettingsView } from "../server/settings.js";
import type { DashboardData } from "./ui/types.js";
const id = z.string().min(1).max(200);
export const rpcContract = defineRpcContract({
  getSettings: { input: z.object({}).strict(), output: z.custom<SettingsView>() },
  saveSettings: { input: z.object({ expectedRevision: z.string().min(1).max(200), patch: z.record(z.string(), z.unknown()) }).strict(), output: z.custom<SettingsView>() },
  setScheduled: { input: z.object({ enabled: z.boolean() }).strict(), output: z.custom<SettingsView>() },
  saveTestCases: { input: z.object({ cases: z.array(z.object({ input: z.string().max(16000), expected: z.string().max(8000), group: z.string().max(100).optional() }).strict()).max(50) }).strict(), output: z.custom<SettingsView>() },
  setDairToken: { input: z.object({ token: z.string().max(10000).nullable() }).strict(), output: z.custom<SettingsView>() },
  getExecution: { input: z.object({}).strict(), output: z.custom<ExecutionSettingsView>() },
  workerOptions: { input: z.object({}).strict(), output: z.custom<{ projects: Array<{ id: string; name: string }>; environments: Array<{ id: string; projectId: string; label: string }> }>() },
  findProblems: { input: z.object({}).strict(), output: z.object({ jobId: z.string() }) },
  problemReport: { input: z.object({ problemId: id }).strict(), output: z.custom<{ title: string; body: string; issueUrl: string | null; builtin: { id: string; name: string } | null }>() },
  forkPlugin: { input: z.object({ problemId: id }).strict(), output: z.object({ forkId: z.string(), threadId: z.string() }) },
  chooseForkOutcome: { input: z.object({ forkId: id, choice: z.enum(["upstream-pr", "keep"]) }).strict(), output: z.custom<ForkRecord>() },
  applyImprovement: { input: z.object({ solutionId: id }).strict(), output: z.custom<AppliedImprovement>() },
  setImprovementEnabled: { input: z.object({ solutionId: id, enabled: z.boolean() }).strict(), output: z.custom<AppliedImprovement>() },
  setAutoApply: { input: z.object({ autoApply: z.boolean() }).strict(), output: z.object({ autoApply: z.boolean() }) },
  setExecution: { input: z.object({expectedRevision:z.string().min(1).max(200),selection:executionSelectionSchema}).strict(), output: z.custom<ExecutionSettingsView>() },
  dashboard: { input: z.object({}).strict(), output: z.custom<DashboardData>() },
  startChat: { input: z.object({ kind: z.enum(["problem", "solution"]), id, projectId: id }).strict(), output: z.object({ threadId: id }) },
  createObjective: { input: z.object({ requestId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/), kind: z.enum(["problem", "goal"]), title: z.string().trim().min(1).max(200), description: z.string().trim().min(1).max(4000), priority: z.enum(["normal", "focus"]), metric: z.object({ name: z.string().trim().min(1).max(100), unit: z.string().trim().min(1).max(100), target: z.number(), direction: z.enum(["lower", "higher"]) }).strict().optional() }).strict(), output: z.object({ id }) },
});
