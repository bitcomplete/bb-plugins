// The real `EvidenceReader` behind the Job-failure triage reply (BB-419).
//
// The reply's composer (triage.ts, BB-419) is pure; this is the part that
// reads the cluster. It reads one namespace through a separately scoped,
// read-only kubeconfig that reaches the plugin as the `opsEvidenceKubeconfig`
// secret setting, never the developer's ambient one. Every call passes the
// same gate as the ops kind (`kubectlRefusal`: get, describe, logs); the host
// entry (host.ts) writes the kubeconfig to a private temp file and passes only
// its path, so the value is never an argv element, a log line, a wake or an
// error. A missing setting, a namespace other than the scoped one, or a
// refused/forbidden read throws `EvidenceUnavailableError`, which the composer
// labels "evidence unavailable"; it never falls back to the ambient identity.
//
// Alert, Job, event and log text is untrusted data. Log lines and error text
// pass through `redactLine`/`scrubCredentials` before they leave here.
import { EvidenceUnavailableError, type EvidenceItem, type EvidenceReader, type LogEvidence } from "./triage.js";
import { eventsOf, jobsOf, podsOf, redactLine, scrubCredentials, type OpsEvent, type OpsJob, type OpsPod } from "./ops.js";
import { kubectlError, type KubectlResult } from "./kubectl.js";

/** The lines one log read returns, and how long one line may be. */
export const EVIDENCE_LOG_TAIL = 50;
const EVIDENCE_LOG_LINE_MAX = 400;
/** How many recent successful Jobs the reply may compare against. */
export const EVIDENCE_RECENT_JOBS = 20;
/** A Kubernetes resource name (Job, pod or container): the API's own shape. */
const K8S_NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/u;

/** Runs kubectl on the project's machine, with the evidence kubeconfig. */
export type EvidenceKubectl = (args: string[], evidenceKubeconfig: string) => Promise<KubectlResult>;

/**
 * A read-only `EvidenceReader` for one namespace. `kubeconfig` is the
 * `opsEvidenceKubeconfig` secret setting; when it is unset every read throws
 * `EvidenceUnavailableError`, so the reply labels evidence unavailable rather
 * than reading with the developer's ambient kubeconfig. `kubectl` is the host
 * entry, which writes the kubeconfig to a private temp file and passes its
 * path.
 */
export function createEvidenceReader(input: { namespace: string; kubeconfig: string | null | undefined; kubectl: EvidenceKubectl }): EvidenceReader {
  const scoped = input.namespace.trim();
  const refuse: (what: string, message: string) => never = (what, message) => {
    throw new EvidenceUnavailableError(what, scrubCredentials(message));
  };
  const kubeconfig = (): string => {
    const value = input.kubeconfig?.trim();
    if (value === undefined || value === "") refuse("evidence kubeconfig", "no read-only evidence kubeconfig is set, so evidence is unavailable; the developer's own kubeconfig is never used for evidence");
    return value;
  };
  const run = async (namespace: string, args: string[]): Promise<KubectlResult> => {
    const value = kubeconfig();
    if (namespace !== scoped) refuse("namespace", `the evidence identity is scoped to ${scoped === "" ? "(no namespace)" : scoped}, not ${namespace}`);
    return input.kubectl(args, value);
  };
  const failed = (what: string, r: KubectlResult): never => {
    if (/\bforbidden\b/iu.test(r.stderr)) refuse("permission", `the read-only evidence identity is not granted ${what} (${kubectlError(r)})`);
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
      const r = await run(namespace, ["get", "job", name, "-n", namespace, "-o", "json"]);
      if (r.exitCode !== 0) {
        // A Job that is gone is a missing read, not a refusal: the reply says
        // the status is unknown rather than failing.
        if (/\bnot ?found\b|NotFound/iu.test(r.stderr)) return null;
        failed("the Job status", r);
      }
      const job = jobsOf(JSON.parse(r.stdout) as unknown).find((j) => j.name === name) ?? null;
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
