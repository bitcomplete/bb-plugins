import { useEffect, useState, type ReactNode } from "react";
import type { Config } from "../config.js";
import type { SettingsView } from "../../server/settings.js";
import type { DashboardApi } from "./types.js";

type Api = Required<Pick<DashboardApi, "getSettings" | "saveSettings" | "setScheduled" | "saveTestCases" | "setDairToken">> & Pick<DashboardApi, "workerOptions">;
const message = (e: unknown) => e instanceof Error ? e.message.slice(0, 400) : "That didn't save. Try again.";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** One settings section: its own draft, Save, and the result of the last save. */
function Section({ title, note, dirty, busy, onSave, onReset, result, children }: { title: string; note?: ReactNode; dirty?: boolean; busy?: boolean; onSave?: () => void; onReset?: () => void; result?: { error: boolean; text: string } | null; children: ReactNode }) {
  return <section className="si-settings-section" aria-label={title}>
    <header><h3>{title}</h3>{note && <p className="si-section-note">{note}</p>}</header>
    <div className="si-settings-fields">{children}</div>
    {(onSave || result) && <footer>
      {onSave && <button className="si-button si-button-primary" disabled={!dirty || busy} onClick={onSave}>{busy ? "Saving…" : "Save"}</button>}
      {onReset && dirty && !busy && <button className="si-button si-button-quiet" onClick={onReset}>Undo changes</button>}
      {result && <span role={result.error ? "alert" : "status"} className={result.error ? "si-action-error" : "si-muted"}>{result.text}</span>}
    </footer>}
  </section>;
}
function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="si-field"><span className="si-field-label">{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

/** Saves a slice of the configuration with the revision it was loaded at. */
function useConfigSection<T>(view: SettingsView, pick: (c: Config) => T, api: Api, onSaved: (v: SettingsView) => void) {
  const [draft, setDraft] = useState<T>(() => pick(view.config)), [busy, setBusy] = useState(false), [result, setResult] = useState<{ error: boolean; text: string } | null>(null);
  const saved = pick(view.config), dirty = !same(draft, saved);
  // Follow saves made elsewhere, unless there are unsaved edits here.
  useEffect(() => { if (!dirty) setDraft(pick(view.config)); }, [view.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (patch: Partial<Config> = draft as Partial<Config>) => {
    setBusy(true); setResult(null);
    try { const next = await api.saveSettings({ expectedRevision: view.revision, patch: patch as Record<string, unknown> }); onSaved(next); setDraft(pick(next.config)); setResult({ error: false, text: "Saved" }); }
    catch (e) { setResult({ error: true, text: message(e) }); } finally { setBusy(false); }
  };
  return { draft, setDraft: (next: T) => { setDraft(next); setResult(null); }, dirty, busy, result, save, reset: () => { setDraft(saved); setResult(null); } };
}

function AgentSessions({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const s = useConfigSection(view, c => ({ concurrency: c.concurrency, taskTimeoutMs: c.taskTimeoutMs }), api, onSaved);
  const minutes = Math.round(s.draft.taskTimeoutMs / 60000 * 10) / 10;
  return <Section title="Agent sessions" note="Limits for each agent session Self improve starts. Nothing else limits work; usage is tracked on the dashboard." dirty={s.dirty} busy={s.busy} onSave={() => void s.save()} onReset={s.reset} result={s.result}>
    <Field label="How many run at once" hint={`1 to 20. Default ${view.defaults.concurrency}.`}>
      <input type="number" min={1} max={20} value={s.draft.concurrency} onChange={e => s.setDraft({ ...s.draft, concurrency: Number(e.target.value) })}/></Field>
    <Field label="Time limit per session" hint={`In minutes, up to 15. Default ${view.defaults.taskTimeoutMs / 60000}.`}>
      <input type="number" min={0.1} max={15} step={0.5} value={minutes} onChange={e => s.setDraft({ ...s.draft, taskTimeoutMs: Math.round(Number(e.target.value) * 60000) })}/></Field>
  </Section>;
}

function Schedule({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const toggle = async (enabled: boolean) => { setBusy(true); setError(""); try { onSaved(await api.setScheduled({ enabled })); } catch (e) { setError(message(e)); } finally { setBusy(false); } };
  return <Section title="Schedule" note="When it's off, nothing runs in the background. Find problems now still works." result={error ? { error: true, text: error } : null}>
    <label className="si-toggle"><input type="checkbox" checked={view.scheduled} disabled={busy} onChange={e => void toggle(e.target.checked)}/> Run scheduled improvements</label>
    <p className="si-muted">Looks for problems every 15 minutes. Research, ranking and testing run overnight, from 02:00 in the BB server's time zone.</p>
  </Section>;
}

function Improvements({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const s = useConfigSection(view, c => ({ autoApply: c.autoApply, scopeProjectIds: c.scopeProjectIds }), api, onSaved);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }> | null>(null);
  useEffect(() => { let live = true; void api.workerOptions?.({}).then(v => { if (live) setProjects(v.projects); }).catch(() => { if (live) setProjects([]); }); return () => { live = false; }; }, [api]);
  const listed = s.draft.scopeProjectIds.length > 0;
  const toggleProject = (id: string, on: boolean) => s.setDraft({ ...s.draft, scopeProjectIds: on ? [...s.draft.scopeProjectIds, id] : s.draft.scopeProjectIds.filter(p => p !== id) });
  return <Section title="Improvements" note="Fixes that pass their tests are added to agent turns. Each one can be turned off from the Improvements list." dirty={s.dirty} busy={s.busy} onSave={() => void s.save()} onReset={s.reset} result={s.result}>
    <label className="si-toggle"><input type="checkbox" checked={s.draft.autoApply} onChange={e => s.setDraft({ ...s.draft, autoApply: e.target.checked })}/> Apply tested improvements automatically</label>
    <fieldset className="si-radio-group"><legend>Which projects receive them</legend>
      <label><input type="radio" name="scope" checked={!listed} onChange={() => s.setDraft({ ...s.draft, scopeProjectIds: [] })}/> All projects except the one agent work runs in</label>
      <label><input type="radio" name="scope" checked={listed} onChange={() => { if (!listed && projects?.[0]) s.setDraft({ ...s.draft, scopeProjectIds: [projects[0].id] }); }} disabled={!projects?.length}/> Only these projects</label>
      {listed && <div className="si-checklist">{(projects ?? []).map(p => <label key={p.id}><input type="checkbox" checked={s.draft.scopeProjectIds.includes(p.id)} onChange={e => toggleProject(p.id, e.target.checked)}/> {p.name}</label>)}</div>}
    </fieldset>
  </Section>;
}

function TestCases({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const [rows, setRows] = useState(view.testCases.cases), [busy, setBusy] = useState(false), [result, setResult] = useState<{ error: boolean; text: string } | null>(null);
  const [importing, setImporting] = useState(false), [pasted, setPasted] = useState("");
  const dirty = !same(rows, view.testCases.cases);
  useEffect(() => { if (!dirty) setRows(view.testCases.cases); }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (i: number, key: "input" | "expected" | "group", value: string) => { setRows(rows.map((r, j) => j === i ? { ...r, [key]: value } : r)); setResult(null); };
  const save = async () => { setBusy(true); setResult(null); try { const next = await api.saveTestCases({ cases: rows }); onSaved(next); setRows(next.testCases.cases); setResult({ error: false, text: "Saved" }); } catch (e) { setResult({ error: true, text: message(e) }); } finally { setBusy(false); } };
  const importJson = () => {
    try {
      const value = JSON.parse(pasted) as unknown, list = Array.isArray(value) ? value : (value as { development?: unknown[] })?.development;
      if (!Array.isArray(list)) throw new Error("Paste a list of cases, or an object with a development list");
      setRows(list.map(c => { const o = c as Record<string, unknown>; return { input: String(o.input ?? ""), expected: String(o.expected ?? ""), group: String(o.group ?? o.familyId ?? "") }; }).slice(0, 50));
      setImporting(false); setPasted(""); setResult({ error: false, text: "Imported. Check the cases, then save." });
    } catch (e) { setResult({ error: true, text: message(e) }); }
  };
  return <Section title="Test cases" note={<>Fixes are only tested, and so only applied, against these. Each case is an input and the exact answer you expect; answers are compared exactly. Cases in the same group test the same thing. {rows.length}/50.</>}
    dirty={dirty} busy={busy} onSave={() => void save()} onReset={() => { setRows(view.testCases.cases); setResult(null); }} result={result ?? (view.testCases.error ? { error: true, text: view.testCases.error } : null)}>
    {rows.length > 0 && <div className="si-table-wrap"><table className="si-cases"><thead><tr><th>Input</th><th>Expected answer</th><th>Group</th><th><span className="si-sr-only">Remove</span></th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>
        <td><textarea aria-label={`Case ${i + 1} input`} rows={2} value={r.input} onChange={e => update(i, "input", e.target.value)}/></td>
        <td><textarea aria-label={`Case ${i + 1} expected answer`} rows={2} value={r.expected} onChange={e => update(i, "expected", e.target.value)}/></td>
        <td><input aria-label={`Case ${i + 1} group`} value={r.group} placeholder="optional" onChange={e => update(i, "group", e.target.value)}/></td>
        <td><button className="si-button si-button-quiet" aria-label={`Remove case ${i + 1}`} onClick={() => { setRows(rows.filter((_, j) => j !== i)); setResult(null); }}>Remove</button></td>
      </tr>)}</tbody></table></div>}
    <div className="si-form-actions">
      <button className="si-button" disabled={rows.length >= 50} onClick={() => { setRows([...rows, { input: "", expected: "", group: "" }]); setResult(null); }}>Add a case</button>
      <button className="si-button si-button-quiet" onClick={() => setImporting(!importing)}>{importing ? "Cancel import" : "Import JSON"}</button>
    </div>
    {importing && <div className="si-import"><textarea aria-label="Test cases as JSON" rows={6} value={pasted} placeholder='[{"input": "...", "expected": "...", "group": "..."}]' onChange={e => setPasted(e.target.value)}/><button className="si-button" onClick={importJson}>Use these cases</button></div>}
  </Section>;
}

function ListEditor({ label, values, onChange, placeholder }: { label: string; values: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  const [next, setNext] = useState("");
  const add = () => { const v = next.trim(); if (v && !values.includes(v)) onChange([...values, v]); setNext(""); };
  return <div className="si-list-editor" aria-label={label}>
    <ul>{values.map(v => <li key={v}><span>{v}</span><button className="si-link-button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter(x => x !== v))}>Remove</button></li>)}</ul>
    <div className="si-form-actions"><input aria-label={`Add to ${label}`} value={next} placeholder={placeholder} onChange={e => setNext(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); add(); } }}/><button className="si-button" onClick={add} disabled={!next.trim()}>Add</button></div>
  </div>;
}

function Privacy({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const s = useConfigSection(view, c => c.redactedNames, api, onSaved);
  return <Section title="Privacy" note="These names are replaced before any text reaches the search agent or is stored. Secrets such as tokens are always hidden." dirty={s.dirty} busy={s.busy} onSave={() => void s.save({ redactedNames: s.draft })} onReset={s.reset} result={s.result}>
    <ListEditor label="Names to hide" values={s.draft} onChange={s.setDraft} placeholder="A client, person or project name"/>
  </Section>;
}

function Searching({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const s = useConfigSection(view, c => ({ maxThreadsPerRun: c.maxThreadsPerRun, maxEventsPerSession: c.maxEventsPerSession, taskOutcomeSource: c.taskOutcomeSource ?? null }), api, onSaved);
  const source = s.draft.taskOutcomeSource;
  return <Section title="Finding problems" dirty={s.dirty} busy={s.busy} onReset={s.reset} result={s.result}
    onSave={() => void s.save({ maxThreadsPerRun: s.draft.maxThreadsPerRun, maxEventsPerSession: s.draft.maxEventsPerSession, taskOutcomeSource: source?.pluginId ? source : undefined } as Partial<Config>)}>
    <Field label="Threads read per search" hint={`Up to 10,000. Default ${view.defaults.maxThreadsPerRun}.`}><input type="number" min={1} max={10000} value={s.draft.maxThreadsPerRun} onChange={e => s.setDraft({ ...s.draft, maxThreadsPerRun: Number(e.target.value) })}/></Field>
    <Field label="Events per conversation per pass" hint={`10 to 500. Longer conversations are read over several passes. Default ${view.defaults.maxEventsPerSession}.`}><input type="number" min={10} max={500} value={s.draft.maxEventsPerSession} onChange={e => s.setDraft({ ...s.draft, maxEventsPerSession: Number(e.target.value) })}/></Field>
    <Field label="Task history from a plugin" hint="Optional. The installed plugin's ID and the RPC method that returns task outcomes. Leave empty to use thread activity only.">
      <div className="si-form-actions"><input aria-label="Task history plugin ID" placeholder="plugin-id" value={source?.pluginId ?? ""} onChange={e => s.setDraft({ ...s.draft, taskOutcomeSource: { pluginId: e.target.value, method: source?.method ?? "" } })}/>
        <input aria-label="Task history method" placeholder="method" value={source?.method ?? ""} onChange={e => s.setDraft({ ...s.draft, taskOutcomeSource: { pluginId: source?.pluginId ?? "", method: e.target.value } })}/></div></Field>
  </Section>;
}

function Research({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const s = useConfigSection(view, c => ({ dair: c.dair, laya: c.laya }), api, onSaved);
  const [token, setToken] = useState(""), [tokenResult, setTokenResult] = useState<{ error: boolean; text: string } | null>(null);
  const saveToken = async (value: string | null) => { setTokenResult(null); try { onSaved(await api.setDairToken({ token: value })); setToken(""); setTokenResult({ error: false, text: value ? "Token saved" : "Token removed" }); } catch (e) { setTokenResult({ error: true, text: message(e) }); } };
  const dair = s.draft.dair, laya = s.draft.laya;
  return <Section title="Research and detection" note="Optional. Research looks for papers related to your problems (DAIR, then arXiv). The Laya detector can start a search early when a thread looks like it went wrong." dirty={s.dirty} busy={s.busy} onSave={() => void s.save()} onReset={s.reset} result={s.result}>
    <Field label="DAIR token" hint={view.dairTokenSet ? "A token is saved. It's never shown; enter a new one to replace it." : "Not set. Without it, research uses arXiv only."}>
      <div className="si-form-actions"><input type="password" aria-label="DAIR token" autoComplete="off" value={token} placeholder={view.dairTokenSet ? "••••••••" : "Paste a token"} onChange={e => setToken(e.target.value)}/>
        <button className="si-button" disabled={!token.trim()} onClick={() => void saveToken(token)}>Save token</button>
        {view.dairTokenSet && <button className="si-button si-button-quiet" onClick={() => void saveToken(null)}>Remove</button>}</div>
      {tokenResult && <span role={tokenResult.error ? "alert" : "status"} className={tokenResult.error ? "si-action-error" : "si-muted"}>{tokenResult.text}</span>}</Field>
    <Field label="DAIR endpoint"><input value={dair.endpoint} onChange={e => s.setDraft({ ...s.draft, dair: { ...dair, endpoint: e.target.value } })}/></Field>
    <Field label="DAIR search tool and argument" hint="The MCP tool to call and the name of its query argument. bb self-improve doctor --research-tools lists what your token can use.">
      <div className="si-form-actions"><input aria-label="DAIR search tool" placeholder="tool" value={dair.searchTool ?? ""} onChange={e => s.setDraft({ ...s.draft, dair: { ...dair, searchTool: e.target.value || undefined } })}/>
        <input aria-label="DAIR query argument" placeholder="argument" value={dair.queryArgument ?? ""} onChange={e => s.setDraft({ ...s.draft, dair: { ...dair, queryArgument: e.target.value || undefined } })}/></div></Field>
    <label className="si-toggle"><input type="checkbox" checked={laya.enabled} onChange={e => s.setDraft({ ...s.draft, laya: { ...laya, enabled: e.target.checked } })}/> Use the Laya detector</label>
    {laya.enabled && <>
      <Field label="Laya endpoint" hint="Recent thread excerpts are sent here, with names hidden."><input value={laya.endpoint ?? ""} onChange={e => s.setDraft({ ...s.draft, laya: { ...laya, endpoint: e.target.value || undefined } })}/></Field>
      <Field label={`Start a search when it's at least ${Math.round(laya.minConfidence * 100)}% sure`}><input type="range" min={0.8} max={1} step={0.01} value={laya.minConfidence} onChange={e => s.setDraft({ ...s.draft, laya: { ...laya, minConfidence: Number(e.target.value) } })}/></Field>
    </>}
  </Section>;
}

const SIGNALS: Array<[keyof Config["ranking"]["weights"], string]> = [["owner_correction", "You corrected the agent"], ["tool_error", "A tool failed"], ["tool_retry", "A tool was retried"], ["failed_task", "A task failed"], ["blocked_task", "A task was blocked"], ["failed_job", "A scheduled job failed"], ["task_looped", "A task repeated"]];
function Ranking({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const s = useConfigSection(view, c => c.ranking, api, onSaved);
  const r = s.draft, reset = () => s.setDraft(view.defaults.ranking);
  return <Section title="How problems are ranked" note="Problems are ordered by how often and how recently they happen. Each kind of signal counts with its weight, and older signals count for less." dirty={s.dirty} busy={s.busy} onSave={() => void s.save({ ranking: r })} onReset={s.reset} result={s.result}>
    <Field label={`Signals lose half their weight after ${r.halfLifeDays} days`}><input type="range" min={1} max={90} value={r.halfLifeDays} onChange={e => s.setDraft({ ...r, halfLifeDays: Number(e.target.value) })}/></Field>
    {SIGNALS.map(([key, label]) => <Field key={key} label={`${label}: ${r.weights[key]}`}><input type="range" min={0} max={5} step={0.25} value={r.weights[key]} onChange={e => s.setDraft({ ...r, weights: { ...r.weights, [key]: Number(e.target.value) } })}/></Field>)}
    {!same(r, view.defaults.ranking) && <button className="si-button si-button-quiet" onClick={reset}>Use the defaults</button>}
  </Section>;
}

function JsonEditor({ view, api, onSaved }: { view: SettingsView; api: Api; onSaved: (v: SettingsView) => void }) {
  const pretty = JSON.stringify(view.config, null, 2);
  const [text, setText] = useState(pretty), [busy, setBusy] = useState(false), [result, setResult] = useState<{ error: boolean; text: string } | null>(null);
  useEffect(() => { setText(pretty); }, [pretty]);
  const save = async () => {
    let value: unknown; try { value = JSON.parse(text); } catch { setResult({ error: true, text: "That isn't valid JSON." }); return; }
    setBusy(true); setResult(null);
    try { onSaved(await api.saveSettings({ expectedRevision: view.revision, patch: value as Record<string, unknown> })); setResult({ error: false, text: "Saved" }); }
    catch (e) { setResult({ error: true, text: message(e) }); } finally { setBusy(false); }
  };
  return <Section title="Edit as JSON" note="Every setting above, as one JSON object. Fields you leave out keep their current values." dirty={text !== pretty} busy={busy} onSave={() => void save()} onReset={() => { setText(pretty); setResult(null); }} result={result}>
    <textarea className="si-json" aria-label="Settings as JSON" spellCheck={false} rows={Math.min(30, pretty.split("\n").length + 1)} value={text} onChange={e => { setText(e.target.value); setResult(null); }}/>
  </Section>;
}

/** The Settings page: one section per concern, each saved on its own. Where agent work runs is the Agent configuration section above it. */
export function SettingsPage({ api, refreshKey }: { api: Api; refreshKey: number }) {
  const [view, setView] = useState<SettingsView | null>(null), [error, setError] = useState("");
  useEffect(() => { let live = true; void api.getSettings({}).then(v => { if (live) { setView(old => old && same(old, v) ? old : v); setError(""); } }).catch(e => { if (live) setError(message(e)); }); return () => { live = false; }; }, [api, refreshKey]);
  if (!view) return <div className="si-execution-loading" role="status">{error || "Loading settings…"}</div>;
  const props = { view, api, onSaved: setView };
  return <div className="si-settings-page">
    <AgentSessions {...props}/>
    <Schedule {...props}/>
    <Improvements {...props}/>
    <TestCases {...props}/>
    <Privacy {...props}/>
    <details className="si-settings-advanced"><summary>Advanced</summary>
      <Searching {...props}/>
      <Research {...props}/>
      <Ranking {...props}/>
      <JsonEditor {...props}/>
    </details>
  </div>;
}
