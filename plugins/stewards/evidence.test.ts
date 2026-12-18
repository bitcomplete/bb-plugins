import { describe, expect, it } from "vitest";
import { createEvidenceReader, EVIDENCE_RECENT_JOBS, type EvidenceKubectl } from "./evidence.js";
import { EvidenceUnavailableError } from "./triage.js";
import { evidenceKubectlRefusal, type KubectlResult } from "./kubectl.js";

const NAMESPACE = "bithub";
const JOB = "bithub-deel-sync-28934567";
const NAMESPACES = [NAMESPACE] as const;

const rawJob = (over: Record<string, unknown> = {}) => ({
  metadata: { name: JOB, namespace: NAMESPACE },
  status: {
    conditions: [{ type: "Failed", status: "True", reason: "BackoffLimitExceeded", message: "Job has reached the specified backoff limit", lastTransitionTime: "2026-11-27T22:00:00Z" }],
    startTime: "2026-11-27T21:55:00Z",
    completionTime: "2026-11-27T22:00:00Z",
    succeeded: 0,
    failed: 3,
    active: 0,
  },
  ...over,
});

const rawPod = {
  metadata: { name: `${JOB}-abc`, namespace: NAMESPACE, ownerReferences: [{ kind: "Job", name: JOB, controller: true }] },
  status: {
    phase: "Failed",
    reason: "BackoffLimitExceeded",
    conditions: [{ type: "Ready", status: "False", lastTransitionTime: "2026-11-27T21:56:00Z" }],
    containerStatuses: [{ name: "sync", ready: false, restartCount: 0, state: { terminated: { reason: "Error", exitCode: 1, finishedAt: "2026-11-27T22:00:00Z" } } }],
  },
};

const rawWarning = { type: "Warning", reason: "FailedScheduling", message: "0/3 nodes are available", count: 1, lastTimestamp: "2026-11-27T21:56:00Z", involvedObject: { kind: "Pod", name: `${JOB}-abc` } };
const rawJobWarning = { type: "Warning", reason: "BackoffLimitExceeded", message: "Job has reached the limit", count: 2, lastTimestamp: "2026-11-27T22:00:00Z", involvedObject: { kind: "Job", name: JOB } };
const rawNormal = { type: "Normal", reason: "Scheduled", message: "Assigned to node", count: 1, lastTimestamp: "2026-11-27T21:55:30Z", involvedObject: { kind: "Pod", name: `${JOB}-abc` } };
const rawOtherPod = { type: "Warning", reason: "Unrelated", message: "another job", count: 1, lastTimestamp: "2026-11-27T21:00:00Z", involvedObject: { kind: "Pod", name: "someone-else-abc" } };

const rawSuccess = {
  metadata: { name: "bithub-deel-sync-28934568", namespace: NAMESPACE },
  status: { conditions: [{ type: "Complete", status: "True", reason: "Completed", lastTransitionTime: "2026-11-27T23:00:00Z" }], startTime: "2026-11-27T22:55:00Z", completionTime: "2026-11-27T23:00:00Z", succeeded: 1, failed: 0, active: 0 },
};

const ok = (stdout: string): KubectlResult => ({ exitCode: 0, stdout, stderr: "" });

/** A fake kubectl that records every call. */
function fake(answer: (args: string[]) => KubectlResult) {
  const calls: string[][] = [];
  const run: EvidenceKubectl = async (args) => {
    calls.push(args);
    return answer(args);
  };
  return { calls, run };
}

const happyAnswer = (args: string[]): KubectlResult => {
  if (args[0] === "get" && args[1] === "pods") return ok(JSON.stringify({ items: [rawPod] }));
  if (args[0] === "get" && args[1] === "events") return ok(JSON.stringify({ items: [rawWarning, rawJobWarning, rawNormal, rawOtherPod] }));
  if (args[0] === "get" && args[1] === "jobs") return ok(JSON.stringify({ items: [rawJob(), rawSuccess] }));
  if (args[0] === "logs") return ok("first line\nlast line token=sk_live_secret\n");
  return { exitCode: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
};

const reader = (over: Partial<Parameters<typeof createEvidenceReader>[0]> = {}) => {
  const k = fake(happyAnswer);
  const r = createEvidenceReader({ namespaces: NAMESPACES, kubectl: k.run, ...over });
  return { reader: r, ...k };
};

describe("the evidence reader", () => {
  it("reads the Job, its pods, Warning events, one container's logs and recent successful Jobs", async () => {
    const { reader: r, calls } = reader();
    expect((await r.job(NAMESPACE, JOB))?.value).toMatchObject({ name: JOB, outcome: "failed", reason: "BackoffLimitExceeded", failed: 3 });
    expect((await r.pods(NAMESPACE, JOB)).map((p) => p.value.name)).toEqual([`${JOB}-abc`]);
    expect((await r.events(NAMESPACE, JOB)).map((e) => e.reason)).toEqual(["BackoffLimitExceeded", "FailedScheduling"]);
    const logs = await r.logs(NAMESPACE, `${JOB}-abc`, "sync");
    expect(logs?.lines).toEqual(["first line", "last line token=[redacted]"]);
    expect((await r.recentSuccessfulJobs(NAMESPACE, "2026-11-27T22:00:00Z")).map((j) => j.value.name)).toEqual([rawSuccess.metadata.name]);
    // Every call is one the strict evidence gate admits, and none names a kubeconfig.
    expect(calls.every((a) => evidenceKubectlRefusal(a, NAMESPACES) === null)).toBe(true);
    expect(calls.every((a) => !a.some((x) => x.startsWith("--kubeconfig")))).toBe(true);
  });

  it("treats a missing Job and missing logs as a missing read, not a refusal", async () => {
    const k = fake((args) => (args[0] === "logs" ? { exitCode: 1, stdout: "", stderr: `Error from server (NotFound): pods "${JOB}-abc" not found` } : ok(JSON.stringify({ items: [] }))));
    const r = createEvidenceReader({ namespaces: NAMESPACES, kubectl: k.run });
    expect(await r.job(NAMESPACE, JOB)).toBeNull();
    expect(await r.logs(NAMESPACE, `${JOB}-abc`, "sync")).toBeNull();
  });

  it("is off with no pilot namespace, so every read is unavailable and kubectl never runs", async () => {
    const { reader: r, calls } = reader({ namespaces: [] });
    await expect(r.job(NAMESPACE, JOB)).rejects.toMatchObject({ name: "EvidenceUnavailableError", what: "evidence" });
    await expect(r.pods(NAMESPACE, JOB)).rejects.toBeInstanceOf(EvidenceUnavailableError);
    await expect(r.events(NAMESPACE, JOB)).rejects.toBeInstanceOf(EvidenceUnavailableError);
    await expect(r.logs(NAMESPACE, `${JOB}-abc`, "sync")).rejects.toBeInstanceOf(EvidenceUnavailableError);
    await expect(r.recentSuccessfulJobs(NAMESPACE, "2026-11-27T22:00:00Z")).rejects.toBeInstanceOf(EvidenceUnavailableError);
    expect(calls).toEqual([]);
  });

  it("throws EvidenceUnavailableError on a forbidden read and never falls back", async () => {
    const k = fake(() => ({ exitCode: 1, stdout: "", stderr: `Error from server (Forbidden): jobs "${JOB}" is forbidden: User "system:anonymous" cannot get resource "jobs"` }));
    const r = createEvidenceReader({ namespaces: NAMESPACES, kubectl: k.run });
    await expect(r.job(NAMESPACE, JOB)).rejects.toMatchObject({ name: "EvidenceUnavailableError", what: "permission" });
    await expect(r.recentSuccessfulJobs(NAMESPACE, "2026-11-27T22:00:00Z")).rejects.toBeInstanceOf(EvidenceUnavailableError);
  });

  it("refuses a namespace outside the configured pilot list, and never calls kubectl", async () => {
    const { reader: r, calls } = reader();
    await expect(r.job("some-other-namespace", JOB)).rejects.toMatchObject({ name: "EvidenceUnavailableError", what: "namespace" });
    expect(calls).toEqual([]);
  });

  it("refuses a Job name that is not a Kubernetes resource name", async () => {
    const { reader: r, calls } = reader();
    await expect(r.job(NAMESPACE, "not a name,with=selector")).rejects.toMatchObject({ name: "EvidenceUnavailableError", what: "Job name" });
    expect(calls).toEqual([]);
  });

  it("never puts a token from kubectl in an error, and redacts one in the output", async () => {
    const k = fake(() => ({ exitCode: 1, stdout: "", stderr: "Error from server (Forbidden): token=sk_live_secret\n" }));
    const r = createEvidenceReader({ namespaces: NAMESPACES, kubectl: k.run });
    let caught: unknown;
    try {
      await r.job(NAMESPACE, JOB);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EvidenceUnavailableError);
    expect((caught as Error).message).toContain("[redacted]");
    const logs = createEvidenceReader({ namespaces: NAMESPACES, kubectl: async () => ok("token=sk_live_secret\n") });
    expect((await logs.logs(NAMESPACE, `${JOB}-abc`, "sync"))?.lines).toEqual(["token=[redacted]"]);
  });

  it("caps the recent successful Jobs it returns", async () => {
    const many = Array.from({ length: EVIDENCE_RECENT_JOBS + 5 }, (_, i) => ({
      metadata: { name: `sync-${String(i).padStart(2, "0")}`, namespace: NAMESPACE },
      status: { conditions: [{ type: "Complete", status: "True", reason: "Completed", lastTransitionTime: `2026-11-27T23:${String(i).padStart(2, "0")}:00Z` }], completionTime: `2026-11-27T23:${String(i).padStart(2, "0")}:00Z`, succeeded: 1, failed: 0, active: 0 },
    }));
    const k = fake(() => ok(JSON.stringify({ items: many })));
    const r = createEvidenceReader({ namespaces: NAMESPACES, kubectl: k.run });
    const jobs = await r.recentSuccessfulJobs(NAMESPACE, "2026-11-27T00:00:00Z");
    expect(jobs).toHaveLength(EVIDENCE_RECENT_JOBS);
    expect(jobs[0]!.value.finishedAt).toBe("2026-11-27T23:24:00Z");
  });
});
