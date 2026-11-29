# Configuration

Everything is on the **Settings** page in Self improve (the **Settings** button on the dashboard):

| Section | What it sets |
| --- | --- |
| Agent configuration | Where Self improve's agents run (project and environment), the provider and model, reasoning level and permission mode. |
| Agent sessions | How many run at once (`concurrency`) and the time limit per session (`taskTimeoutMs`). |
| Schedule | **Run scheduled improvements**. |
| Improvements | **Apply tested improvements automatically** (`autoApply`) and which projects receive them (`scopeProjectIds`). |
| Test cases | Development test cases, as a table. |
| Privacy | Names to hide (`redactedNames`). |
| Advanced | Search limits, a task history source, research and the Laya detector, problem ranking, and the whole configuration as JSON. |

Each section saves on its own and names the field if a value is invalid. The same settings are in BB's plugin settings as JSON (pretty-printed), and the CLI has `bb self-improve config` to read them and `config --set key=value` to change one. If the saved configuration is invalid, the dashboard names the field and `--set` repairs it.

The fields, for reference:

## Agent configuration and scope

| Field | Default | Meaning |
| --- | --- | --- |
| `providerId`, `model` | Empty | Explicit BB provider and model selection. No provider is silently chosen. |
| `reasoningLevel`, `serviceTier` | Unset | Optional BB execution preferences. Host picker changes save one coherent selection. |
| `permissionMode` | `accept-edits` | Requested BB permission mode; BB/provider capabilities still govern execution. |
| `projectId`, `environmentId` | Empty | The project and environment where agent work runs. Chosen under **Agent configuration**. |
| `taskTimeoutMs` | `120000` | Autonomous task deadline; range 1,000–900,000 ms. Cancellation is best effort at the provider boundary. |
| `scopeProjectIds` | `[]` | Projects whose turns receive applied improvements. Empty means every project except the worker project. |
| `autoApply` | `true` | Apply fixes that pass their test runs without waiting for you. Each applied improvement can still be disabled. |
| `concurrency` | `3` | How many agent sessions run at once, 1–20. Editing chats are not counted. |
| `maxThreadsPerRun` | `1000` | Discovery page budget, range 1–10,000; not an exact combined active/archived thread cap. |
| `maxEventsPerSession` | `500` | Events per analysis, range 10–500. |
| `redactedNames` | `[]` | Additional identifiers removed by the privacy adapter. |
| `taskOutcomeSource` | Unset | Installed plugin ID and public RPC method for authoritative task history. |

The worker project is where agent work runs; problems are found in threads from every project. An editing chat is tied to its problem or solution and to the execution and privacy settings it started with. Changing those ends the chat; open a new one from the dashboard. Its history is kept.

## Authentication, tools and failover

Self improve starts a BB thread for every agent session and editing chat. Use the provider's existing BB sign-in. If BB Account Pooler or provider retry/failover is configured, this plugin inherits what that path supports. It does not add a vendor gateway, a bundled API-key pool or independent account rotation.

Self improve adds its own tools only to its own chats and searches. Other BB, provider, workspace and plugin context/tools may remain. The inventor gets problem-only input **from this plugin**, not a guarantee of universal isolation. A provider/model identifier accepted by the API is not real-provider conformance evidence.

## Problem ranking

`ranking` contains `version`, `halfLifeDays`, `perSourceDayCap` and weights for `owner_correction`, `failed_task`, `blocked_task`, `failed_job`, `task_looped`, `tool_error` and `tool_retry`. Snapshots retain the policy that produced their scores. Owner focus is separate from evidence-derived votes.

## Research and optional detection

DAIR discovery uses `dair.endpoint` and explicit `searchTool`, `queryArgument` and optional `resultsPath`. Configure the separate `dairToken` secret. `bb self-improve doctor --research-tools` requests the authenticated tool schemas; it is a network operation, not an offline diagnostic.

Weekly discovery uses `weeklyTool`, optional `weeklyArguments` and `weeklyResultsPath`. Missing or incompatible DAIR access falls back directly to **arXiv**. Article text and credibility measures that cannot be obtained stay unknown; the plugin does not fabricate eligibility metrics.

`laya` contains `enabled` (default `false`), an optional endpoint and `minConfidence` (default `0.8`, allowed 0.8–1). It requires scheduling to be on. The detector consumes a bounded, redacted recent window asynchronously, excludes this plugin's workers and can queue an earlier mining pass. A failure or uncertain response does not suppress the 15-minute fallback. Enable only an endpoint you intend to receive that context.

## Test cases

The builder tests candidate instructions against your **development cases** in ordinary BB threads. It never changes repositories.

The `evaluationSuite` secret has `id`, `development` (1–50 cases) and `heldOut` (0–100 cases; accepted and validated, but not used by tests yet). Cases contain `id`, `familyId`, `input` and `expected`, with disjoint task IDs, families and normalized inputs across the two sets. Outputs use exact comparison. Keep private cases out of chats and public reports.

**Test runs use development cases in ordinary BB threads.** A fix is applied when it gets more cases right with no regressions. That is good evidence, not isolated proof. See [setup](setup.md#test-cases) for an example.

## Other controls

**Run scheduled improvements** is a separate setting, not part of `config`. When it's off, nothing runs in the background; **Find problems now** and `bb self-improve run` still work. There are no spending limits; see [costs](costs.md).

The exact schema is [config.ts](../src/config.ts). Settings are defined in [server/wiring.ts](../server/wiring.ts) and commands in [server/cli.ts](../server/cli.ts). An invalid value is refused with the field that failed, for example `Invalid configuration at concurrency`; keys from earlier versions that no longer configure anything are ignored.
