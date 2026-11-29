import { useEffect, useState } from "react";
import type { Problem } from "../domain/types.js";
import type { DashboardApi, DashboardData } from "./types.js";

const LABELS: Record<NonNullable<Problem["location"]>["kind"], string> = {
  agent: "How the agent worked", plugin: "A plugin", skill: "A skill", bb: "BB itself", configuration: "A setting or configuration", unknown: "Not yet known",
};
type Fork = NonNullable<DashboardData["forks"]>[number];
type Report = { title: string; body: string; issueUrl: string | null; builtin?: { id: string; name: string } | null };
const message = (e: unknown, fallback: string) => e instanceof Error ? e.message.slice(0, 300) : fallback;
const STATE: Record<Fork["state"], string> = { working: "Working on the fix", passed: "Fix passes the fork's checks", failed: "Checks not passing yet", "not-forkable": "This plugin can't be forked" };

/** A fork of a built-in plugin made for this problem: its progress, and once it passes, the owner's choice. */
function ForkPanel({ api, fork, onOpenThread }: { api: DashboardApi; fork: Fork; onOpenThread: (id: string) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const latest = fork.attempts.at(-1);
  const choose = async (choice: "upstream-pr" | "keep") => { setBusy(true); setError(""); try { await api.chooseForkOutcome!({ forkId: fork.id, choice }); } catch (e) { setError(message(e, "That didn't work. Try again.")); } finally { setBusy(false); } };
  return <div className="si-fork">
    <p><strong>{STATE[fork.state]}</strong> · fork of {fork.plugin.name} from BB {fork.bbVersion} in <code>{fork.absolutePath ?? fork.path}</code>{fork.attempts.length > 1 ? ` · ${fork.attempts.length} rounds` : ""}</p>
    {latest && <p>{latest.summary}</p>}
    {latest && (latest.diffStat || latest.checks) && <details className="si-metadata"><summary>Changes and checks</summary>{latest.diffStat && <pre>{latest.diffStat}</pre>}{latest.checks && <pre>{latest.checks}</pre>}</details>}
    <div className="si-form-actions">
      {fork.threadId && <button className="si-button" onClick={() => onOpenThread(fork.threadId!)}>{fork.state === "working" || fork.state === "failed" ? "Open the fork's thread to iterate" : "Open the fork's thread"}</button>}
      {fork.state === "passed" && !fork.choice && <>
        <button className="si-button si-button-primary" disabled={busy} onClick={() => void choose("upstream-pr")}>Prepare a pull request upstream</button>
        <button className="si-button" disabled={busy} onClick={() => void choose("keep")}>Keep the fork</button>
      </>}
    </div>
    {fork.choice === "upstream-pr" && <p className="si-section-note">The fork's thread is preparing a branch for get-bb/bb and the pull request text. It tells you how to push it; nothing is sent until you do.</p>}
    {fork.choice === "keep" && <div className="si-fork-commands">
      <p>To use the fork in place of the built-in, run:</p><pre>{fork.commands.use.join("\n")}</pre>
      <p>To go back to the built-in:</p><pre>{fork.commands.switchBack.join("\n")}</pre>
      <p className="si-section-note">{fork.commands.note}</p>
    </div>}
    {fork.builtinChanged && <p className="si-section-note">BB has updated since this fork was taken, so the built-in may have changed. Check whether it still needs the fix.</p>}
    {error && <p role="alert" className="si-action-error">{error}</p>}
  </div>;
}

/** Where the cause seems to be. Outside the agent, Self improve can only work around it: it offers a report, and for a built-in plugin that can be forked, a fork to fix and test. */
export function ProblemLocationSection({ api, problem, forks = [], onOpenThread = () => {} }: { api: DashboardApi; problem: Problem; forks?: Fork[]; onOpenThread?: (id: string) => void }) {
  const [report, setReport] = useState<Report | null>(null), [shown, setShown] = useState(false), [error, setError] = useState(""), [copied, setCopied] = useState(false), [forking, setForking] = useState(false);
  const location = problem.location, outside = !!location && location.kind !== "agent" && location.kind !== "unknown";
  const fork = forks.filter(f => f.problemId === problem.id).at(-1);
  const load = async () => { try { const value = await api.problemReport!({ problemId: problem.id }); setReport(value); return value; } catch (e) { setError(message(e, "The report couldn't be built.")); return null; } };
  // For a plugin, find out up front whether it is a built-in that could be forked.
  useEffect(() => { if (location?.kind === "plugin" && api.problemReport) void load(); }, [problem.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!location) return null;
  const startFork = async () => { setForking(true); setError(""); try { await api.forkPlugin!({ problemId: problem.id }); } catch (e) { setError(message(e, "The fork couldn't start.")); } finally { setForking(false); } };
  const copy = () => {
    const text = `${report!.title}\n\n${report!.body}`;
    if (!navigator.clipboard) { setError("Copying isn't available here; select the text and copy it."); return; }
    navigator.clipboard.writeText(text).then(() => setCopied(true), () => setError("Copying failed; select the text and copy it."));
  };
  const builtin = report?.builtin;
  return <section className="si-location"><h3>Where the cause seems to be</h3>
    <p><strong>{LABELS[location.kind]}{location.name ? `: ${location.name}` : ""}</strong>{builtin ? " (built into BB)" : ""}</p>
    {outside && !builtin && <p className="si-section-note">Self improve only changes the instructions it adds to agent turns, so it can work around this but not fix it. Send the report to whoever maintains it.</p>}
    {builtin && !fork && <p className="si-section-note">This plugin ships with BB. Self improve can fork it into the worker environment, fix it with a test that reproduces the problem, and run the fork's own checks. Then you choose: a pull request upstream, or keep the fork.</p>}
    {fork && <ForkPanel api={api} fork={fork} onOpenThread={onOpenThread}/>}
    <div className="si-form-actions">
      {builtin && api.forkPlugin && (!fork || fork.state === "not-forkable") && <button className="si-button si-button-primary" disabled={forking} onClick={() => void startFork()}>{forking ? "Starting the fork…" : "Fork and fix"}</button>}
      {outside && api.problemReport && !shown && <button className="si-button" onClick={() => { setError(""); setCopied(false); setShown(true); if (!report) void load(); }}>Draft a report to send</button>}
    </div>
    {shown && report && <div className="si-report">
      <pre>{`${report.title}\n\n${report.body}`}</pre>
      <div className="si-form-actions">
        <button className="si-button" onClick={copy}>{copied ? "Copied" : "Copy report"}</button>
        {report.issueUrl && <a className="si-button" href={report.issueUrl} target="_blank" rel="noreferrer">Open an issue</a>}
        <button className="si-button si-button-quiet" onClick={() => { setShown(false); setCopied(false); }}>Close</button>
      </div>
    </div>}
    {error && <p role="alert" className="si-action-error">{error}</p>}
  </section>;
}
