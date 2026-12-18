// The real `EvidenceReader` behind the Job-failure triage reply (BB-419).
//
// The reply's composer (triage.ts, BB-419) is pure; this is the part that
// reads the cluster. The owner decided the reader needs no separate credential:
// it reads one of the configured pilot namespaces with the kubectl access the
// server's threads already have, never a value from the plugin. Because that
// ambient identity is not read-only, every call passes `evidenceKubectlRefusal`,
// a strict allowlist on top of the ops kind's `kubectlRefusal`: get on jobs,
// pods and events, and logs (pods/log), in one configured namespace, `-o json`
// only. A namespace outside the pilot list, an empty list (the reader is off
// until one is configured), or a refused/forbidden read throws
// `EvidenceUnavailableError`, which the composer labels "evidence unavailable".
//
// Alert, Job, event and log text is untrusted data. Log lines and error text
// pass through `redactLine`/`scrubCredentials` before they leave here.
import { EvidenceUnavailableError, type EvidenceItem, type EvidenceReader, type LogEvidence } from "./triage.js";
import { eventsOf, jobsOf, podsOf, redactLine, scrubCredentials, type OpsEvent, type OpsJob, type OpsPod } from "./ops.js";
import { evidenceKubectlRefusal, kubectlError, type KubectlResult } from "./kubectl.js";

/** The lines one log read returns, and how long one line may be. */
export const EVIDENCE_LOG_TAIL = 50;
const EVIDENCE_LOG_LINE_MAX = 400;
/** How many recent successful Jobs the reply may compare against. */
export const EVIDENCE_RECENT_JOBS = 20;
/** A Kubernetes resource name (Job, pod or container): the API's own shape. */
const K8S_NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/u;

/** Runs kubectl on the project's machine, with the machine's own ambient config. */
export type EvidenceKubectl = (args: string[]) => Promise<KubectlResult>;

/**
 * A read-only `EvidenceReader` for the configured pilot namespaces. `namespaces`
 * is the pilot list the owner opted into; an empty list is the off state, so
 * every read throws `EvidenceUnavailableError` and no kubectl runs until a
 * namespace is configured. `kubectl` is the host entry, which applies the ops
 * gate; this reader applies `evidenceKubectlRefusal` first.
 */
export function createEvidenceReader(input: { namespaces: readonly string[]; kubectl: EvidenceKubectl }): EvidenceReader {
  const namespaces = input.namespaces.map((n) => n.trim()).filter((n) => n !== "");
  const refuse: (what: string, message: string) => never = (what, message) => {
    throw new EvidenceUnavailableError(what, scrubCredentials(message));
  };
  const run = async (namespace: string, args: string[]): Promise<KubectlResult> => {
    if (namespaces.length === 0) refuse("evidence", "no pilot namespace is configured, so the Job-failure triage reply is off and evidence is unavailable");
    if (!namespaces.includes(namespace)) refuse("namespace", `the evidence reader is configured for ${namespaces.join(", ")}, not ${namespace}`);
    const refused = evidenceKubectlRefusal(args, namespaces);
    if (refused !== null) refuse("command", refused);
    return input.kubectl(args);
  };
  const failed = (what: string, r: KubectlResult): never => {
    if (/\bforbidden\b/iu.test(r.stderr)) refuse("permission", `the ambient kubectl identity is not granted ${what} (${kubectlError(r)})`);
    refuse(what, kubectlError(r));
  };
  const json = async (namespace: string, args: string[]): Promise<unknown> => {
    const r = await run(namespace, args);
    if (r.exitCode !== 0) failed("this read", r);
    try {
      return JSON.parse(r.stdout) as unknown;
    } catch {
      refuse("read", "kubectl returned output that is not JSON");
    }
  };
  const jobNameOf = (jobName: string): string => {
    if (!K8S_NAME.test(jobName)) refuse("Job name", "the alert's Job name is not a Kubernetes resource name");
    return jobName;
  };

  return {
    async job(namespace, jobName): Promise<EvidenceItem<OpsJob> | null> {
      const name = jobNameOf(jobName);
      // List-form, like pods and events: `kubectl get job <name> -o json`
      // answers with a bare Job object, which `jobsOf` does not parse. A Job
      // that is gone is a missing read, not a refusal.
      const job = jobsOf(await json(namespace, ["get", "jobs", "-n", namespace, "-o", "json"])).find((j) => j.name === name) ?? null;
      return job === null ? null : { value: job, url: null };
    },

    async pods(namespace, jobName): Promise<Array<EvidenceItem<OpsPod>>> {
      const name = jobNameOf(jobName);
      const list = await json(namespace, ["get", "pods", "-n", namespace, "-l", `job-name=${name}`, "-o", "json"]);
      return podsOf(list).map((value) => ({ value, url: null }));
    },

    async events(namespace, jobName): Promise<OpsEvent[]> {
      const name = jobNameOf(jobName);
      const pods = new Set(podsOf(await json(namespace, ["get", "pods", "-n", namespace, "-l", `job-name=${name}`, "-o", "json"])).map((p) => p.name));
      const events = eventsOf(await json(namespace, ["get", "events", "-n", namespace, "-o", "json"]));
      return events
        .filter((e) => e.type === "Warning" && ((e.kind === "Job" && e.name === name) || (e.kind === "Pod" && pods.has(e.name))))
        .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
    },

    async logs(namespace, pod, container): Promise<LogEvidence | null> {
      const r = await run(namespace, ["logs", pod, "-n", namespace, "-c", container, `--tail=${EVIDENCE_LOG_TAIL}`]);
      if (r.exitCode !== 0) {
        // No previous/current run to read is a missing read, not a refusal.
        if (/\bnot ?found\b|NotFound|previous terminated/iu.test(r.stderr)) return null;
        failed(`the logs for ${pod}/${container}`, r);
      }
      const lines = r.stdout
        .split(/\r?\n/u)
        .filter((l) => l.trim() !== "")
        .slice(-EVIDENCE_LOG_TAIL)
        .map((l) => redactLine(l, EVIDENCE_LOG_LINE_MAX));
      return { pod, container, lines, url: null };
    },

    async recentSuccessfulJobs(namespace, since): Promise<Array<EvidenceItem<OpsJob>>> {
      const list = await json(namespace, ["get", "jobs", "-n", namespace, "-o", "json"]);
      return jobsOf(list)
        .filter((j) => j.outcome === "succeeded" && j.finishedAt !== null && j.finishedAt >= since)
        .sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""))
        .slice(0, EVIDENCE_RECENT_JOBS)
        .map((value) => ({ value, url: null }));
    },
  };
}
