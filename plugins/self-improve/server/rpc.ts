import { randomUUID } from "node:crypto";
import { rpcContract } from "../src/contract.js";
import { stableId } from "../src/domain/shared.js";
import type { Problem, Solution, Vote } from "../src/domain/types.js";
import type { ExecutionSettingsView } from "../src/native-execution.js";
import { addObjective, setObjectiveFocus } from "../src/objectives.js";
import { problemReport } from "../src/problem-report.js";
import { builtinPlugin, bindForkThread, chooseForkOutcome, createFork, forkPrompt, UPSTREAM_PR_MESSAGE } from "../src/forks.js";
import { nativeExecution } from "../src/native-execution.js";
import { applyTestedImprovement, setImprovementEnabled, listImprovements } from "../src/improvements.js";
import { dashboard } from "./dashboard.js";
import { saveSettings, saveTestCases, setDairToken, setScheduled, settingsView } from "./settings.js";
import type { Context } from "./wiring.js";

/** Owner actions come from the BB app, CLI or the owner's agents; another plugin cannot invoke them on the owner's behalf. */
const ownerOnly = (context: { experimental_caller?: { kind: string } }) => {
  if (context.experimental_caller?.kind === "plugin") throw new Error("This Self improve action is available only to the owner");
};
/** Every dashboard RPC is an owner action or owner view; none is offered to other plugins. */
const ownerOnlyHandlers = <T extends Record<string, (input: never, context: never) => unknown>>(handlers: T): T =>
  Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, (input: never, context: never) => {
    ownerOnly(context as { experimental_caller?: { kind: string } }); return handler(input, context);
  }])) as T;

export function executionView(ctx: Context): ExecutionSettingsView {
  const { config } = ctx;
  return {
    revision: stableId("configuration", ctx.values.config), projectId: config.projectId, environmentId: config.environmentId,
    selection: { providerId: config.providerId, model: config.model, reasoningLevel: config.reasoningLevel ?? "medium", ...(config.serviceTier ? { serviceTier: config.serviceTier } : {}) },
    permissionMode: config.permissionMode,
  };
}

/** A report for a problem whose cause is outside what Self improve changes; the owner decides where it goes. */
export async function reportFor(ctx: Context, problemId: string) {
  const { bb, store } = ctx;
  const problem = store.list<Problem>("problems").find(p => p.id === problemId || p.aliases.includes(problemId));
  if (!problem) throw new Error("Problem not found");
  let sourceUrl: string | null = null, builtin: { id: string; name: string } | null = null;
  if (problem.location?.kind === "plugin" && problem.location.name) {
    const plugins = await bb.sdk.plugins.list().catch(() => null) as unknown;
    const rows = Array.isArray(plugins) ? plugins : (plugins as { plugins?: unknown[] } | null)?.plugins ?? [];
    const match = (rows as Array<Record<string, unknown>>).find(p => p.id === problem.location!.name || p.name === problem.location!.name);
    const resolved = match?.resolvedSource as { kind?: string; url?: unknown } | undefined;
    sourceUrl = resolved?.kind === "git" && typeof resolved.url === "string" ? resolved.url : null;
    // A built-in plugin's source is in get-bb/bb; if it's forkable, the owner can fork and fix it.
    builtin = builtinPlugin(rows, problem.location.name);
    if (builtin) sourceUrl = "https://github.com/get-bb/bb";
  }
  return { ...problemReport({ problem, votes: store.list<Vote>("votes"), solutions: store.list<Solution>("solutions"), applied: listImprovements(store), sourceUrl }), problem, builtin };
}

export function registerRpc(ctx: Context): void {
  const { bb, store, chats, changed } = ctx;
  bb.rpc.register(rpcContract, ownerOnlyHandlers({
    getSettings: () => settingsView(ctx),
    saveSettings: async input => { const view = await saveSettings(ctx, input.expectedRevision, input.patch); ctx.refreshExecution(); return view; },
    setScheduled: async input => { const view = await setScheduled(ctx, input.enabled); changed(); return view; },
    saveTestCases: async input => { const view = await saveTestCases(ctx, input.cases); changed(); return view; },
    setDairToken: async input => setDairToken(ctx, input.token),
    getExecution: () => executionView(ctx),
    workerOptions: async () => {
      // Projects and their ready environments, for choosing where agent work runs.
      const [projects, environments] = await Promise.all([bb.sdk.projects.list({ includePersonal: true }), bb.sdk.environments.list({ limit: 500 })]);
      const text = (value: unknown) => typeof value === "string" ? value : "";
      return {
        projects: (projects as Array<Record<string, unknown>>).map(p => ({ id: text(p.id), name: text(p.name) || text(p.id) })).filter(p => p.id),
        environments: (environments as Array<Record<string, unknown>>).filter(e => text(e.status) === "ready" && text(e.projectId))
          .map(e => ({ id: text(e.id), projectId: text(e.projectId), label: [text(e.name), text(e.kind) || text(e.workspaceKind), text(e.path)].filter(Boolean).join(" · ") || text(e.id) })),
      };
    },
    problemReport: async input => { const { problem: _, ...report } = await reportFor(ctx, input.problemId); return report; },
    forkPlugin: async input => {
      const { config } = ctx;
      if (!config.projectId || !config.environmentId || !config.providerId || !config.model) throw new Error("Set up the agent configuration first: choose where Self improve's agents run and which model they use");
      const report = await reportFor(ctx, input.problemId);
      if (!report.builtin) throw new Error("Only a built-in BB plugin can be forked; use the report for this one");
      const version = await bb.sdk.system.version().catch(() => null) as { currentVersion?: string; currentCommit?: string | null } | null;
      const fork = createFork(store, { problem: report.problem, plugin: report.builtin, bbVersion: version?.currentVersion ?? "unknown", bbCommit: version?.currentCommit ?? null }, { kind: "owner", id: "dashboard" });
      const execution = nativeExecution({ providerId: config.providerId, model: config.model, projectId: config.projectId, environmentId: config.environmentId, permissionMode: config.permissionMode,
        ...(config.reasoningLevel ? { reasoningLevel: config.reasoningLevel } : {}), ...(config.serviceTier ? { serviceTier: config.serviceTier } : {}) });
      const thread = await bb.sdk.threads.spawn({ ...execution, prompt: forkPrompt(fork, report), title: `Self improve · Fork and fix ${report.builtin.name}`, parentNotifications: "off", pluginMetadata: { selfImproveForkId: fork.id } });
      bindForkThread(store, fork.id, thread.id); changed();
      return { forkId: fork.id, threadId: thread.id };
    },
    chooseForkOutcome: async input => {
      const fork = chooseForkOutcome(store, input.forkId, input.choice, { kind: "owner", id: "dashboard" });
      if (input.choice === "upstream-pr" && fork.threadId) await bb.sdk.threads.send({ threadId: fork.threadId, mode: "auto", input: [{ type: "text", text: UPSTREAM_PR_MESSAGE(fork), mentions: [] }] });
      changed(); return fork;
    },
    applyImprovement: input => { const result = applyTestedImprovement(store, input.solutionId, { kind: "owner", id: "dashboard" }); changed(); return result; },
    setImprovementEnabled: input => { const result = setImprovementEnabled(store, input.solutionId, input.enabled, { kind: "owner", id: "dashboard" }); changed(); return result; },
    setAutoApply: async input => {
      const next = await ctx.updateConfig({ autoApply: input.autoApply }); changed();
      return { autoApply: next.autoApply };
    },
    findProblems: () => {
      const { config } = ctx;
      if (!config.projectId || !config.environmentId || !config.providerId || !config.model) throw new Error("Set up the agent configuration first: choose where Self improve's agents run and which model they use");
      const jobId = ctx.services.enqueue("miner", `manual:${randomUUID()}`); changed(); return { jobId };
    },
    setExecution: async input => {
      await ctx.updateConfig(async (existing, raw) => {
        if (stableId("configuration", raw) !== input.expectedRevision) throw new Error("The agent configuration changed somewhere else. Reload it before saving.");
        // The worker project and environment are chosen here too; the environment must belong to the project and be ready.
        if (input.selection.projectId !== existing.projectId || input.selection.environmentId !== existing.environmentId) {
          const environment = await bb.sdk.environments.get({ environmentId: input.selection.environmentId }).catch(() => null) as { projectId?: string; status?: string } | null;
          if (!environment || environment.projectId !== input.selection.projectId) throw new Error("Choose an environment that belongs to the selected project");
        }
        return { ...existing, reasoningLevel: undefined, serviceTier: undefined, ...input.selection };
      });
      ctx.refreshExecution();
      return executionView(ctx);
    },
    dashboard: () => dashboard(ctx),
    startChat: async (input, context) => {
      if (input.projectId !== ctx.config.projectId) throw new Error("Open Self improve in its configured worker project");
      const namespace = input.kind === "problem" ? "problems" : "solutions";
      if (!store.get(namespace, input.id)) throw new Error("This problem or solution no longer exists");
      return chats.chat({ signal: context.experimental_signal, selection: { kind: input.kind, id: input.id }, context: `Explore this ${input.kind}: ${input.id}. Use self_improve_read before edits.`, ...(input.kind === "solution" ? { solutionId: input.id } : {}) });
    },
    createObjective: input => {
      const result = store.transaction(() => {
        const fingerprint = stableId("objective-request", input);
        const previous = store.get<{fingerprint:string;problemId:string}>("objective-requests", input.requestId);
        if (previous) {
          if (previous.fingerprint !== fingerprint) throw new Error("Objective request changed; submit the edited draft as a new request");
          return { id: previous.problemId };
        }
        const objective = addObjective(store, input, { kind: "owner", id: "dashboard" }, ctx.clean);
        if (input.priority === "focus") setObjectiveFocus(store, objective.id, 5, { kind: "owner", id: "dashboard" });
        // Commit the intent and focus together. A retry must not reset later focus edits.
        store.put("objective-requests", input.requestId, { fingerprint, problemId: objective.problemId });
        return { id: objective.problemId };
      });
      changed(); return result;
    },
  }));
}
