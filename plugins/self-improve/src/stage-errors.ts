/**
 * Plain-language "what to check" text for the codes a stage run records when it fails or waits.
 * Runs store only fixed codes (see services.ts), never provider messages; a run can record several, comma-separated.
 */
const HELP: Record<string, string> = {
  "invalid-model-json": "the model's answer couldn't be read",
  "model-output-truncated": "the model's answer was cut off; try a model with a larger output limit",
  "configure-bb-provider-model-project-environment": "the agent configuration isn't set up",
  "configure-native-execution": "the agent configuration isn't set up",
  "repair-configuration": "the saved configuration is invalid; the dashboard shows which setting",
  "configure-development-evaluation-suite": "no development test cases are configured",
  "invalid-development-evaluation-suite": "the development test cases aren't valid JSON",
  "awaiting-problem-ranking": "problems haven't been ranked yet",
  "candidate-missing": "the fix it was testing no longer exists",
  "native-builder-candidate-missing": "the fix it was testing no longer exists",
  "solution-changed-during-evaluation": "the fix changed while it was being tested; the next build tests the new version",
  "native-evaluation-stale": "the test was started under different settings; the next build starts a fresh one",
  "native-evaluation-privacy-changed": "privacy settings changed while a test ran; the next build starts a fresh one",
  "native-evaluation-operation-changed": "the test cases or settings changed while a test ran; the next build starts a fresh one",
  "research-input-changed-new-snapshot-required": "problems changed while research ran; it runs again on the next pass",
  "ranking-input-changed-new-job-required": "problems changed while ranking ran; it runs again on the next pass",
  "native-ranking-invalid-new-job-required": "the ranking answer couldn't be read; it runs again on the next pass",
  "job-snapshot-input-changed": "the problems changed after this run was queued; it runs again on the next pass",
  "native-task-timeout": "an agent session took longer than the task timeout (taskTimeoutMs)",
  "native-task-admission-denied": "the limit on agent sessions running at once (concurrency) was reached; it retries shortly",
  "native-concurrency-exhausted": "the limit on agent sessions running at once (concurrency) was reached; it retries shortly",
  "native-task-spawn-uncertain": "BB didn't confirm the agent session started; it is checked again automatically",
  "native-task-execution-changed": "the agent configuration changed while the work ran",
  "native-task-environment-changed": "the worker environment changed while the work ran",
  "native-task-privacy-changed": "privacy settings changed while the work ran",
  "native-task-cleanup-pending": "an earlier agent session is still being cleaned up",
  "provider-rejected": "the provider refused the request; check its sign-in in BB",
  "pool-exhausted": "no provider account was available",
  "service-stopped": "BB stopped the service; it resumes on its own",
  "stage-failed": "an unexpected error; run bb self-improve doctor for details",
};

/** What to check for a recorded code (or comma-separated codes); unknown codes are returned as they are. */
export function stageErrorHelp(code: string): string {
  return code.split(",").map(part => HELP[part.trim()] ?? part.trim()).join("; ");
}
