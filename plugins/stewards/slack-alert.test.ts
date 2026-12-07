import { describe, expect, it } from "vitest";
import { ALERT_PARENT_HISTORY_LIMIT, ALERT_PARENT_MARGIN_SECONDS, SlackAlertError, alertOldest, createSlackAlertChannel, createSlackParentFinder, createSlackReplier, matchAlertParent, type AlertChannelMessage } from "./slack-alert.js";
import type { TriageAlert } from "./triage.js";

const alert = (over: Partial<TriageAlert> = {}): TriageAlert => ({
  fingerprint: "a1b2c3d4e5f6",
  alertname: "KubeJobFailed",
  namespace: "bithub2-production",
  jobName: "deelsync-28934567",
  startsAt: "2026-11-27T22:00:00Z",
  summary: "Job failed to complete",
  generatorURL: null,
  occurrenceKey: "a1b2c3d4e5f6#deelsync-28934567@2026-11-27T22:00:00Z",
  ...over,
});

const message = (over: Partial<AlertChannelMessage> = {}): AlertChannelMessage => ({
  ts: "1795751111.152339",
  thread_ts: null,
  user: null,
  bot_id: "B0123",
  text: "Firing: KubeJobFailed",
  attachments: [
    {
      title: "KubeJobFailed",
      text: "Job failed to complete",
      fallback: "Firing",
      fields: [
        { title: "job_name", value: "deelsync-28934567" },
        { title: "namespace", value: "bithub2-production" },
      ],
    },
  ],
  ...over,
});

describe("matching the original alert message", () => {
  it("matches by the fingerprint when exactly one message names it", () => {
    const withFingerprint = message({ text: `Firing: KubeJobFailed fingerprint=a1b2c3d4e5f6` });
    expect(matchAlertParent([withFingerprint], alert())).toEqual({ ts: withFingerprint.ts });
  });

  it("falls back to the alertname, exact Job and namespace when no message names the fingerprint", () => {
    const matched = message();
    expect(matchAlertParent([matched], alert())).toEqual({ ts: matched.ts });
  });

  it("reads attachment fields and titles, not only the text", () => {
    const matched = message({ text: "an alert", attachments: [{ fields: [{ title: "job", value: "deelsync-28934567" }], title: "KubeJobFailed", text: "bithub2-production" }] });
    expect(matchAlertParent([matched], alert())).toEqual({ ts: matched.ts });
  });

  it("posts nothing when no message matches", () => {
    const other = message({ text: "Firing: SomeOtherAlert", attachments: [] });
    const result = matchAlertParent([other], alert());
    expect("reason" in result && result.reason).toMatch(/no message/u);
  });

  it("posts nothing when several messages match", () => {
    const a = message({ ts: "1.001" });
    const b = message({ ts: "2.002" });
    const result = matchAlertParent([a, b], alert());
    expect("reason" in result && result.reason).toMatch(/2 messages/u);
  });

  it("never matches a reply, only a top-level message", () => {
    const reply = message({ ts: "2.002", thread_ts: "1.001" });
    const result = matchAlertParent([reply], alert());
    expect("reason" in result).toBe(true);
  });
});

describe("the alert-channel client", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("reads history with the connection, channel, limit and oldest", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      return json({ messages: [message()] });
    }) as typeof fetch;
    const client = createSlackAlertChannel({ fetch: fetchImpl, baseUrl: "http://hooks.test:8081", connection: "c_1" });
    const messages = await client.history({ channel: "C09FY8R2Y05", limit: 20, oldest: "1795740000.000000" });
    expect(messages).toHaveLength(1);
    const url = new URL(calls[0]!);
    expect(url.pathname).toBe("/v1/slack/alert-channel/history");
    expect(url.searchParams.get("connection")).toBe("c_1");
    expect(url.searchParams.get("channel")).toBe("C09FY8R2Y05");
    expect(url.searchParams.get("limit")).toBe("20");
    expect(url.searchParams.get("oldest")).toBe("1795740000.000000");
  });

  it("posts one reply with the parent, request id and text, and reads duplicate", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return json({ ok: true, duplicate: true });
    }) as typeof fetch;
    const client = createSlackAlertChannel({ fetch: fetchImpl, baseUrl: "http://hooks.test:8081", connection: "c_1" });
    const result = await client.reply({ channel: "C09FY8R2Y05", parentTs: "1.001", requestId: "1.001", text: "on it" });
    expect(result).toEqual({ duplicate: true });
    expect(bodies[0]).toEqual({ connection: "c_1", channel: "C09FY8R2Y05", parent_ts: "1.001", request_id: "1.001", text: "on it" });
  });

  it("carries the endpoint's status and error code, and never the body's text", async () => {
    const fetchImpl = (async () => json({ error: "channel-not-allowed" }, 403)) as typeof fetch;
    const client = createSlackAlertChannel({ fetch: fetchImpl, baseUrl: "http://hooks.test:8081", connection: "c_1" });
    await expect(client.history({ channel: "C1", limit: 20, oldest: "" })).rejects.toMatchObject({ name: "SlackAlertError", status: 403, code: "channel-not-allowed" });
  });

  it("treats an already-replied parent as posted, not as a refusal", async () => {
    const fetchImpl = (async () => json({ error: "already-replied" }, 409)) as typeof fetch;
    const client = createSlackAlertChannel({ fetch: fetchImpl, baseUrl: "http://hooks.test:8081", connection: "c_1" });
    await expect(client.reply({ channel: "C1", parentTs: "1.001", requestId: "1.001", text: "on it" })).resolves.toEqual({ duplicate: true });
  });
});

describe("the parent finder and replier", () => {
  it("asks from a little before startsAt and returns the matched ts", async () => {
    const seen: Array<{ channel: string; limit: number; oldest: string }> = [];
    const client = {
      history: async (input: { channel: string; limit: number; oldest: string }) => {
        seen.push(input);
        return [message()];
      },
      reply: async () => ({ duplicate: false }),
    };
    const finder = createSlackParentFinder({ client, now: Date.parse("2026-11-27T22:05:00Z") });
    expect(await finder.find({ channel: "C09FY8R2Y05", alert: alert() })).toEqual({ ts: "1795751111.152339" });
    expect(seen[0]).toEqual({ channel: "C09FY8R2Y05", limit: ALERT_PARENT_HISTORY_LIMIT, oldest: alertOldest("2026-11-27T22:00:00Z", Date.parse("2026-11-27T22:05:00Z")) });
  });

  it("posts under the parent and records the parent ts as the posted ts", async () => {
    const calls: Array<{ channel: string; parentTs: string; requestId: string; text: string }> = [];
    const client = {
      history: async () => [],
      reply: async (input: { channel: string; parentTs: string; requestId: string; text: string }) => {
        calls.push(input);
        return { duplicate: false };
      },
    };
    const replier = createSlackReplier(client);
    expect(await replier.reply({ channel: "C09FY8R2Y05", threadTs: "1.001", text: "the reply" })).toEqual({ ts: "1.001" });
    expect(calls).toEqual([{ channel: "C09FY8R2Y05", parentTs: "1.001", requestId: "1.001", text: "the reply" }]);
  });

  it("computes oldest as startsAt minus the margin, and a fallback when startsAt is missing", () => {
    const starts = Date.parse("2026-11-27T22:00:00Z") / 1000;
    expect(Number(alertOldest("2026-11-27T22:00:00Z", 0))).toBeCloseTo(starts - ALERT_PARENT_MARGIN_SECONDS, 3);
    const fallback = alertOldest(null, Date.parse("2026-11-27T22:00:00Z"));
    expect(Number(fallback)).toBeCloseTo(Date.parse("2026-11-27T22:00:00Z") / 1000 - 3600 - ALERT_PARENT_MARGIN_SECONDS, 3);
  });
});

describe("SlackAlertError", () => {
  it("names the status and code without echoing a token", () => {
    const error = new SlackAlertError("the hooks service answered HTTP 403 to the read (channel-not-allowed)", 403, "channel-not-allowed");
    expect(error.message).toContain("403");
    expect(error.message).toContain("channel-not-allowed");
  });
});
