// The host entry: the part of stewards that runs on the developer's machine,
// where kubectl and its kubeconfig are. It runs only what kubectlRefusal
// allows (get, describe, logs, auth can-i), whatever the server sends, and it
// reads a project checkout's `.bb` from `origin/<default>` for the native
// project source (project-git.ts).
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_defineHostEntry, experimental_sanitizeInheritedChildProcessEnv } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./host-contract.js";
import { kubectlRefusal, type KubectlGate } from "./kubectl.js";
import { readProjectGit } from "./project-git.js";

/** A namespace's pods as JSON can be large; past this, kubectl's output is cut and fails to parse rather than flooding the call. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * The evidence reader's read-only kubeconfig, written to a private temp file
 * for one kubectl call and removed when it returns (BB-419). Only the temp
 * file's path reaches argv, never the value; `kubectlRefusal` allows that one
 * path and refuses every caller-supplied `--kubeconfig`. Null when the file
 * could not be written, which the caller reports as a refusal, not a fallback.
 */
export function prepareEvidenceKubeconfig(kubeconfig: string): { path: string; dir: string } | null {
  try {
    const dir = mkdtempSync(join(tmpdir(), "bb-evidence-"));
    const path = join(dir, "kubeconfig");
    writeFileSync(path, kubeconfig, { mode: 0o600 });
    return { path, dir };
  } catch {
    return null;
  }
}

export function runKubectlHere(args: string[], timeoutMs: number, command = "kubectl", evidenceKubeconfig?: string): Promise<{ exitCode: number; stdout: string; stderr: string; missing: boolean }> {
  let runArgs = args;
  let evidence: { path: string; dir: string } | null = null;
  if (evidenceKubeconfig !== undefined) {
    // A present but blank value is a refusal, never a fall-through to the
    // machine's ambient kubeconfig.
    if (evidenceKubeconfig.trim() === "") return Promise.resolve({ exitCode: 126, stdout: "", stderr: "the read-only evidence kubeconfig is empty", missing: false });
    evidence = prepareEvidenceKubeconfig(evidenceKubeconfig);
    if (evidence === null) return Promise.resolve({ exitCode: 126, stdout: "", stderr: "the read-only evidence kubeconfig could not be prepared", missing: false });
    runArgs = [...args, `--kubeconfig=${evidence.path}`];
  }
  const gate: KubectlGate = evidence === null ? {} : { evidenceKubeconfigPath: evidence.path };
  const refused = kubectlRefusal(runArgs, gate);
  if (refused !== null) {
    if (evidence !== null) rmSync(evidence.dir, { recursive: true, force: true });
    return Promise.resolve({ exitCode: 126, stdout: "", stderr: refused, missing: false });
  }
  return new Promise((resolve) => {
    execFile(
      command,
      runArgs,
      { timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, env: { ...experimental_sanitizeInheritedChildProcessEnv({ env: process.env }), NO_COLOR: "1" }, windowsHide: true },
      (error, stdout, stderr) => {
        if (evidence !== null) rmSync(evidence.dir, { recursive: true, force: true });
        const e = error as (Omit<NodeJS.ErrnoException, "code"> & { code?: string | number; killed?: boolean }) | null;
        if (e?.code === "ENOENT") return resolve({ exitCode: 127, stdout: "", stderr: `${command}: not found`, missing: true });
        const exitCode = e === null ? 0 : typeof e.code === "number" ? e.code : 1;
        resolve({ exitCode, stdout: String(stdout), stderr: e !== null && e.killed ? `kubectl did not finish in ${timeoutMs / 1000}s` : String(stderr), missing: false });
      },
    );
  });
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    opsKubectl: ({ args, timeoutMs, evidenceKubeconfig }) => runKubectlHere(args, timeoutMs, "kubectl", evidenceKubeconfig),
    gitProjectFiles: ({ path, files, fetch }) => readProjectGit({ path, files, fetch }),
  },
});
