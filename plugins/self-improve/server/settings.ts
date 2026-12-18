import { defaultConfig, type Config } from "../src/config.js";
import { stableId } from "../src/domain/shared.js";
import { validateSuite, type EvaluationCase, type EvaluationSuite } from "../src/evaluation.js";
import type { Context } from "./wiring.js";

/** Everything the Settings page shows. Secrets are never returned, only whether one is set. */
export interface SettingsView {
  revision: string; config: Config; defaults: Config; scheduled: boolean; dairTokenSet: boolean;
  /** The development test cases, or why the saved ones can't be read. */
  testCases: { cases: Array<{ input: string; expected: string; group: string }>; error: string | null };
}
export interface TestCaseInput { input: string; expected: string; group?: string }

const MAX_CASES = 50;
const slug = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100);

function readSuite(raw: string | undefined): { suite: EvaluationSuite | null; error: string | null } {
  if (!raw?.trim()) return { suite: null, error: null };
  try { const suite = JSON.parse(raw) as EvaluationSuite; validateSuite(suite); return { suite, error: null }; }
  catch (error) { return { suite: null, error: `The saved test cases can't be read (${error instanceof Error ? error.message : "invalid"}). Saving here replaces them.` }; }
}

export function settingsView(ctx: Context): SettingsView {
  const { suite, error } = readSuite(ctx.values.evaluationSuite);
  return {
    revision: stableId("configuration", ctx.values.config), config: ctx.config, defaults: defaultConfig(), scheduled: !!ctx.values.enabled,
    dairTokenSet: !!ctx.values.dairToken,
    testCases: { cases: (suite?.development ?? []).map(c => ({ input: c.input, expected: c.expected, group: c.familyId })), error },
  };
}

/** Saves some settings. Refused if the configuration changed since the page loaded, or a value is invalid (naming the field). */
export async function saveSettings(ctx: Context, expectedRevision: string, patch: Record<string, unknown>): Promise<SettingsView> {
  await ctx.updateConfig((current, raw) => {
    if (stableId("configuration", raw) !== expectedRevision) throw new Error("Settings changed somewhere else. Reload to see the latest before saving.");
    return { ...current, ...patch };
  });
  return settingsView(ctx);
}

export async function setScheduled(ctx: Context, enabled: boolean): Promise<SettingsView> {
  await ctx.setSettings({ enabled }); return settingsView(ctx);
}

/** Replaces the development test cases. Held-out cases saved earlier are kept as they are. An empty list removes them. */
export async function saveTestCases(ctx: Context, cases: TestCaseInput[]): Promise<SettingsView> {
  if (cases.length > MAX_CASES) throw new Error(`Up to ${MAX_CASES} test cases`);
  if (!cases.length) { await ctx.setSettings({ evaluationSuite: null }); return settingsView(ctx); }
  const previous = readSuite(ctx.values.evaluationSuite).suite;
  const development: EvaluationCase[] = cases.map((c, i) => {
    if (!c.input.trim()) throw new Error(`Case ${i + 1} needs an input`);
    if (!c.expected.trim()) throw new Error(`Case ${i + 1} needs an expected answer`);
    return { id: `case-${i + 1}`, familyId: slug(c.group ?? "") || `case-${i + 1}`, input: c.input, expected: c.expected };
  });
  const inputs = development.map(c => c.input.normalize("NFKC").trim().toLowerCase());
  const duplicate = inputs.findIndex((value, i) => inputs.indexOf(value) !== i);
  if (duplicate >= 0) throw new Error(`Case ${duplicate + 1} has the same input as an earlier case`);
  const suite: EvaluationSuite = { id: previous?.id ?? "my-cases", development, heldOut: previous?.heldOut ?? [] };
  try { validateSuite(suite); } catch (error) { throw new Error(`These test cases can't be saved: ${error instanceof Error ? error.message : "invalid"}`); }
  await ctx.setSettings({ evaluationSuite: JSON.stringify(suite, null, 2) });
  return settingsView(ctx);
}

/** Sets or clears the DAIR token. It is stored as a secret and never sent back. */
export async function setDairToken(ctx: Context, token: string | null): Promise<SettingsView> {
  await ctx.setSettings({ dairToken: token?.trim() ? token.trim() : null }); return settingsView(ctx);
}
