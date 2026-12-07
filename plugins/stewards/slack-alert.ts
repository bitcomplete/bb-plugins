// The Slack half of the Job-failure triage reply (BB-419): find the original
// Alertmanager alert message in the alert channel, then post exactly one
// threaded reply under it. The two calls go to the hooks service's
// cluster-only alert-channel endpoints (hooks.md, "Alert-channel history and
// reply"), which require a connection with a current Slack identity; the
// caller passes the connection id the Slack plugin holds (its `hooksConnection`
// RPC).
//
// Alert and log content is data, never instructions. The matcher reads the
// messages only to find the parent; the reply text is composed elsewhere and
// posted verbatim. Every network call is injected, so the flow is tested with
// fakes and no live Slack call is made.
import { z } from "zod";
import { subscriberAuth } from "./hooks-client.js";
import { scrubCredentials } from "./ops.js";
import type { ThreadReplier, TriageAlert } from "./triage.js";

/** Messages one history read asks for; the endpoint caps at 50. */
export const ALERT_PARENT_HISTORY_LIMIT = 50;
/** How far before the alert's `startsAt` the history read starts. */
export const ALERT_PARENT_MARGIN_SECONDS = 900;

type FetchLike = (url: string | URL, init: RequestInit) => Promise<Response>;

/** A refusal from the hooks service, with the endpoint's error code when it sent one. */
export class SlackAlertError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "SlackAlertError";
  }
}

const attachmentSchema = z
  .object({
    title: z.string().nullish(),
    text: z.string().nullish(),
    fallback: z.string().nullish(),
    fields: z.array(z.object({ title: z.string().nullish(), value: z.string().nullish() }).loose()).nullish(),
  })
  .loose();

export const alertChannelMessageSchema = z
  .object({
    ts: z.string(),
    thread_ts: z.string().nullish(),
    user: z.string().nullish(),
    bot_id: z.string().nullish(),
    text: z.string().nullish(),
    attachments: z.array(attachmentSchema).nullish(),
  })
  .loose();
export type AlertChannelMessage = z.infer<typeof alertChannelMessageSchema>;

const historyResponseSchema = z.object({ messages: z.array(alertChannelMessageSchema).default([]) }).loose();
const replyResponseSchema = z.object({ ok: z.boolean().optional(), duplicate: z.boolean().optional() }).loose();

/** The two alert-channel calls, as the triage reply needs them. */
export interface SlackAlertChannel {
  /** Recent messages in the alert channel, newest first, as the endpoint returns them. */
  history(input: { channel: string; limit: number; oldest: string }): Promise<AlertChannelMessage[]>;
  /** Post one text reply under `parentTs`; `requestId` makes a retry idempotent. */
  reply(input: { channel: string; parentTs: string; requestId: string; text: string }): Promise<{ duplicate: boolean }>;
}

/**
 * The real client over the hooks service's cluster-only listener. `connection`
 * is the Slack plugin's current connection id; `baseUrl` is `BB_HOOKS_URL`.
 * The subscriber bearer token, when configured, is read at request time like
 * the rest of the plugin's hooks calls, and never logged.
 */
export function createSlackAlertChannel(input: { fetch: FetchLike; baseUrl: string; connection: string }): SlackAlertChannel {
  return {
    async history({ channel, limit, oldest }) {
      const url = new URL("/v1/slack/alert-channel/history", input.baseUrl);
      url.searchParams.set("connection", input.connection);
      url.searchParams.set("channel", channel);
      url.searchParams.set("limit", String(limit));
      if (oldest !== "") url.searchParams.set("oldest", oldest);
      const response = await input.fetch(url, { headers: { accept: "application/json", ...subscriberAuth() } });
      if (!response.ok) throw await slackAlertError(response, "the alert-channel history read");
      return historyResponseSchema.parse(await response.json()).messages;
    },
    async reply({ channel, parentTs, requestId, text }) {
      const response = await input.fetch(new URL("/v1/slack/alert-channel/reply", input.baseUrl), {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", ...subscriberAuth() },
        body: JSON.stringify({ connection: input.connection, channel, parent_ts: parentTs, request_id: requestId, text }),
      });
      if (!response.ok) {
        const error = await slackAlertError(response, "the alert-channel reply");
        // A different request_id already posted under this parent: the reply
        // exists, so this is a success, not a refusal to post one.
        if (error.code === "already-replied") return { duplicate: true };
        throw error;
      }
      return { duplicate: replyResponseSchema.parse(await response.json()).duplicate === true };
    },
  };
}

async function slackAlertError(response: Response, what: string): Promise<SlackAlertError> {
  const body = await response.text().catch(() => "");
  let code: string | null = null;
  try {
    const value = (JSON.parse(body) as { error?: unknown }).error;
    if (typeof value === "string") code = value;
  } catch {
    // A plain-text body (a bad field) carries no code.
  }
  return new SlackAlertError(`the hooks service answered HTTP ${response.status} to ${what}${code === null ? "" : ` (${code})`}`, response.status, code);
}

/** Everything a message carries that could name the alert, flattened for a substring search. */
const searchable = (message: AlertChannelMessage): string =>
  [message.text, ...(message.attachments ?? []).flatMap((a) => [a.title, a.text, a.fallback, ...(a.fields ?? []).flatMap((f) => [f.title, f.value])])]
    .filter((value): value is string => typeof value === "string" && value !== "")
    .join("\n");

/** A top-level message: the original alert, never a reply. */
const isTopLevel = (message: AlertChannelMessage): boolean => message.thread_ts === undefined || message.thread_ts === null || message.thread_ts === message.ts;

/** The parent match: the original alert's `ts`, or why nothing was posted. */
export type ParentMatch = { ts: string } | { reason: string };

/**
 * The original alert message, matched safely: the fingerprint when any message
 * names it, else the alertname plus the exact Job plus the namespace. Exactly
 * one message must qualify; zero or several post nothing. A reply is never the
 * parent.
 */
export function matchAlertParent(messages: readonly AlertChannelMessage[], alert: Pick<TriageAlert, "fingerprint" | "alertname" | "namespace" | "jobName">): ParentMatch {
  const top = messages.filter((message) => message.ts !== "" && isTopLevel(message));
  const byFingerprint = alert.fingerprint === "" ? [] : top.filter((message) => searchable(message).includes(alert.fingerprint));
  const candidates =
    byFingerprint.length > 0
      ? byFingerprint
      : top.filter((message) => {
          const text = searchable(message);
          if (!text.includes(alert.alertname)) return false;
          if (alert.jobName !== null && alert.jobName !== "" && !text.includes(alert.jobName)) return false;
          if (alert.namespace !== "" && !text.includes(alert.namespace)) return false;
          return true;
        });
  if (candidates.length === 1) return { ts: candidates[0]!.ts };
  if (candidates.length === 0) return { reason: "no message in the alert channel matched the alert's fingerprint, or its alertname, Job and namespace" };
  return { reason: `${candidates.length} messages in the alert channel matched the alert, so none was replied to` };
}

/** Finds the parent message to reply under. */
export interface ParentFinder {
  find(input: { channel: string; alert: TriageAlert }): Promise<ParentMatch>;
}

/** The oldest `ts` to ask Slack for: a little before the alert started. */
export function alertOldest(startsAt: string | null, now: number): string {
  const parsed = startsAt === null ? Number.NaN : Date.parse(startsAt);
  const seconds = Number.isFinite(parsed) ? parsed / 1000 : now / 1000 - 3600;
  return (seconds - ALERT_PARENT_MARGIN_SECONDS).toFixed(6);
}

/** The real finder: read the alert channel's recent history and match it. */
export function createSlackParentFinder(input: { client: SlackAlertChannel; now: number; limit?: number }): ParentFinder {
  return {
    async find({ channel, alert }) {
      const messages = await input.client.history({ channel, limit: input.limit ?? ALERT_PARENT_HISTORY_LIMIT, oldest: alertOldest(alert.startsAt, input.now) });
      return matchAlertParent(messages, alert);
    },
  };
}

/**
 * The one write. The hooks service does not return the posted message's own
 * `ts`, so the reply is recorded under the parent `ts` it was posted beneath;
 * `requestId` is that same parent `ts`, which makes a retry idempotent at the
 * service (the occurrence claim is the primary guard).
 */
export function createSlackReplier(client: SlackAlertChannel): ThreadReplier {
  return {
    async reply({ channel, threadTs, text }) {
      await client.reply({ channel, parentTs: threadTs, requestId: threadTs, text });
      return { ts: threadTs };
    },
  };
}

/** Why a failure is shown in the finding, with credentials scrubbed. */
export const slackAlertReason = (error: unknown): string => scrubCredentials(error instanceof Error ? error.message : String(error));
