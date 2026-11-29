import type { AgentRunUsage, UsageView } from "../usage.js";

export const tokensLabel = (tokens: number) => tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M tokens` : tokens >= 1_000 ? `${Math.round(tokens / 1_000)}k tokens` : `${tokens} tokens`;
export const costLabel = (costs: UsageView["costs"]) => costs.map(c => `${(c.micros / 1_000_000).toFixed(2)} ${c.currency}`).join(" · ");
const STAGES: Record<string, string> = { miner: "Finding problems", scout: "Research", inventor: "Proposing fixes", "problem-ranker": "Ranking problems", "solution-ranker": "Ranking fixes", builder: "Testing a fix" };

/** Every run of agent work and what BB reported it used, newest first. */
export function RecentAgentRuns({ runs, titles }: { runs?: AgentRunUsage[]; titles: Record<string, string> }) {
  if (!runs?.length) return null;
  return <details className="si-metadata si-recent-runs"><summary>Recent agent work · {runs.length} runs</summary>
    <div className="si-table-wrap" tabIndex={0} role="region" aria-label="Recent agent work"><table><thead><tr><th>Started</th><th>Work</th><th>Solution</th><th>Sessions</th><th>Tokens</th><th>Reported cost</th></tr></thead>
      <tbody>{runs.map(r => <tr key={r.runId}><td>{new Date(r.startedAtMs).toLocaleString()}</td><td>{STAGES[r.stage] ?? r.stage}</td><td>{r.solutionId ? titles[r.solutionId] ?? r.solutionId : "—"}</td><td>{r.tasks}</td>
        <td>{r.tokens ? tokensLabel(r.tokens) : "Not reported yet"}</td><td>{r.costs.length ? costLabel(r.costs) : "None reported"}</td></tr>)}</tbody></table></div>
    <p>Usage comes from BB's session reports and can lag a minute or two behind the work.</p>
  </details>;
}

/** Tokens and any reported cost for one view of agent work. */
export function UsageLine({ value }: { value?: UsageView }) {
  if (!value || (!value.agentSessions && !value.chats)) return <p className="si-muted">No agent work recorded yet.</p>;
  const sessions = `${value.agentSessions} agent ${value.agentSessions === 1 ? "session" : "sessions"}${value.chats ? ` and ${value.chats} ${value.chats === 1 ? "chat" : "chats"}` : ""}`;
  return <p>{value.tokens ? tokensLabel(value.tokens) : "No tokens reported yet"} across {sessions}{value.costs.length ? `; the provider reported ${costLabel(value.costs)}` : ""}.
    {value.unreported > 0 && ` ${value.unreported} ${value.unreported === 1 ? "hasn't" : "haven't"} reported yet.`}</p>;
}
