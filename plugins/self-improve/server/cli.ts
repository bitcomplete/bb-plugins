import { randomUUID } from "node:crypto";
import { cliCommand, defineCli } from "@get-bb/plugin-sdk";
import type { Stage } from "../src/domain/types.js";
import { listObjectives } from "../src/objectives.js";
import { STAGES } from "../src/services.js";
import { applyTestedImprovement, listImprovements, setImprovementEnabled, improvementUsage } from "../src/improvements.js";
import { diagnostics, recentRuns } from "./dashboard.js";
import { reportFor } from "./rpc.js";
import type { Context } from "./wiring.js";

const json = (value: unknown) => ({ exitCode: 0, stdout: JSON.stringify(value, null, 2) });

/** The owner's `bb self-improve` commands. */
export function registerCli(ctx: Context): void {
  const { bb, store } = ctx;
  const cli = defineCli({ name: "self-improve", summary: "Find problems in your threads, test fixes for them and manage applied improvements", commands: {
    doctor: cliCommand({ summary: "What's set up, what's missing, and recent runs", options: { "research-tools": { type: "boolean", description: "List the research tools your DAIR token can use" } }, run: async input => {
      const { config } = ctx;
      return json({ issues: diagnostics(ctx), execution: { providerId: config.providerId, model: config.model, permissionMode: config.permissionMode, projectId: config.projectId, environmentId: config.environmentId },
        nativeTasks: store.list("native-tasks").slice(-20), sourceCoverage: store.get("source-coverage", "latest"), runs: recentRuns(ctx),
        ...(input.options["research-tools"] ? { researchTools: await ctx.research.tools() } : {}) });
    } }),
    status: cliCommand({ summary: "Whether scheduling is on, queued work and recent runs", run: async () => json({ enabled: ctx.values.enabled, pending: store.pending(), runs: recentRuns(ctx), issues: diagnostics(ctx) }) }),
    run: cliCommand({ summary: "Run one stage now (it is queued and starts shortly)", options: { stage: { type: "enum", values: STAGES, required: true, description: "Stage to run" } }, run: async input => json({ jobId: ctx.services.enqueue(input.options.stage as Stage, `manual:${randomUUID()}`) }) }),
    config: cliCommand({ summary: "Show or change settings; secrets are set in BB's plugin settings", options: {
      set: { type: "string", description: "One setting as key=value, for example autoApply=false or concurrency=2 (the value is read as JSON when it parses)" },
      value: { type: "string", description: "The complete configuration as JSON, replacing what is saved" } }, run: async input => {
      const { set, value } = input.options;
      if (set) {
        const at = set.indexOf("="); if (at < 1) throw new Error("Use --set key=value");
        const key = set.slice(0, at), raw = set.slice(at + 1);
        let parsed: unknown; try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        await ctx.updateConfig(current => ({ ...current, [key]: parsed }));
      } else if (value) { await ctx.updateConfig(() => { try { return JSON.parse(value); } catch { throw new Error("Invalid configuration: not valid JSON"); } }); }
      return json(ctx.config);
    } }),
    problems: cliCommand({ summary: "Problems found and goals you added; --report drafts a report for one", options: { report: { type: "string", description: "Problem ID to draft a report for" } }, run: async input => {
      if (input.options.report) { const report = await reportFor(ctx, input.options.report); return { exitCode: 0, stdout: `${report.title}\n\n${report.body}${report.issueUrl ? `\n\nOpen an issue: ${report.issueUrl}` : ""}\n` }; }
      return json({ problems: store.list("problems"), objectives: listObjectives(store) });
    } }),
    solutions: cliCommand({ summary: "Proposed fixes, their test attempts and ranking", run: async () => json({ solutions: store.entries("solutions"), ranking: store.get("solution-ranking", "latest") }) }),
    improvements: cliCommand({ summary: "Applied improvements; apply, enable or disable one", options: {
      apply: { type: "string", description: "Solution ID whose passing fix to apply" },
      enable: { type: "string", description: "Solution ID to turn back on" },
      disable: { type: "string", description: "Solution ID to turn off from the next turn" } }, run: async input => {
      const owner = { kind: "owner" as const, id: "cli" }, { apply, enable, disable } = input.options;
      if (apply) applyTestedImprovement(store, apply, owner);
      if (enable) setImprovementEnabled(store, enable, true, owner);
      if (disable) setImprovementEnabled(store, disable, false, owner);
      if (apply || enable || disable) ctx.changed();
      return json({ autoApply: ctx.config.autoApply, applied: listImprovements(store).map(i => ({ solutionId: i.solutionId, enabled: i.enabled, source: i.source, appliedAtMs: i.appliedAtMs, content: i.content, usage: improvementUsage(store, i.solutionId) })) });
    } }),
    costs: cliCommand({ summary: "Tokens and reported cost of every agent session, overall and by run", run: async () => {
      const usage = ctx.usage.report();
      return json({ total: usage.summary(), runs: usage.recentRuns(100) });
    } }),
  } });
  bb.cli.register({ ...cli, run: async (argv, context) => {
    // Defense in depth: CLI context is advisory, not an authentication token.
    // This guards this plugin’s owner CLI; BB still owns other native capabilities.
    if (context.threadId && ctx.owns(context.threadId)) throw new Error("Self improve's own agents can't run its owner commands");
    return cli.run(argv, context);
  } });
}
