// Configuration: the project file and the playbooks, as text read from the
// project's `.bb` through multi-repo, parsed into typed values. Pure: nothing
// here reads a file or calls a plugin; server.ts hands the text in.
//
// Both files are written by people, so every parse returns an error a person
// can act on rather than throwing, and the error names the file.
import { createHash } from "node:crypto";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { UNIT_MS } from "./duration.js";
import { decideEntrySchema, defaultDecideList, globError } from "./decisions.js";
import { ALERTMANAGER_NAMESPACE, SENTRY_SLUG, type AlertmanagerTarget, type BacklogTarget, type DependabotTarget, type K8sTarget, type OpsTarget, type SentryTarget } from "./ops.js";
import { DEPENDABOT_SEVERITIES, REPO_NAME } from "./source-contract.js";
import { parseTemplateStamp, TEMPLATE_STAMP } from "./template-stamp.js";

export const STEWARDS_DIR = "stewards";
export const PROJECT_FILE = `${STEWARDS_DIR}/project.json`;
export const playbookPath = (name: string) => `${STEWARDS_DIR}/playbooks/${name}.md`;

export const DEFAULT_LABEL = "bb-managed";

/**
 * The label an initiative ticket carries besides the adoption label, and the
 * playbook that stewards it (BB-243). A ticket is an initiative when it
 * carries the label or runs under the playbook: the project steward's wake and
 * digest read an initiative's progress from the `**Met:**` comments, and the
 * playbook name is known even before the first snapshot, so an unread history
 * reads `unknown`, never `0`.
 */
export const INITIATIVE_LABEL = "initiative";
export const INITIATIVE_PLAYBOOK = "initiative";

/**
 * Authors whose pull requests the dependency watch adopts under deps-prs
 * (BB-164). The synthesized Dependabot watch names them as its `match.author`,
 * so the bot path and a declared watch are the same matcher.
 */
export const DEPENDENCY_BOTS = new Set(["dependabot", "dependabot[bot]"]);

// ---- durations ------------------------------------------------------------------

const DURATION = /^(\d+(?:\.\d+)?)\s*(m|min|h|d|w)$/u;

/** "45m", "3h", "2d", "1w", or { days, hours, minutes }. */
export const durationSchema = z
  .union([
    z.string().trim().regex(DURATION, 'a duration such as "45m", "3h" or "2d"'),
    z.object({ days: z.number().nonnegative().optional(), hours: z.number().nonnegative().optional(), minutes: z.number().nonnegative().optional() }).strict(),
  ])
  .transform((value) => {
    if (typeof value === "string") {
      const m = DURATION.exec(value)!;
      return Math.round(Number(m[1]) * UNIT_MS[m[2]!]!);
    }
    return Math.round((value.days ?? 0) * UNIT_MS.d! + (value.hours ?? 0) * UNIT_MS.h! + (value.minutes ?? 0) * UNIT_MS.m!);
  })
  .refine((ms) => ms >= 60_000, "at least one minute");

export { formatDuration } from "./duration.js";

/**
 * BB-247: how far out a dated wait may be before the project steward is told
 * once. The playbook's `max-wait` overrides it; the default is 90 days.
 */
export const DEFAULT_MAX_WAIT_MS = 90 * 86_400_000;

/**
 * BB-351: a wait kind's budget is how long a live wait of that kind may run
 * before it reads overdue. The kinds are `WAIT_KINDS` in wait.ts, repeated
 * here so the project file parses without importing the wait module.
 */
export const WAIT_BUDGET_KINDS = ["review", "pull", "deployment", "worker", "binding", "date", "person", "external"] as const;
export type WaitBudgetKind = (typeof WAIT_BUDGET_KINDS)[number];

/**
 * The defaults, in ms. `null` means the kind has no time budget: `worker`
 * follows the phase backstop, `binding` lifts by state, `date` never reads
 * overdue before its date, and `external` follows the no-wake-source rule.
 * A working day follows the project's calendar where one exists; this project
 * has none, so it is one calendar day.
 */
export const DEFAULT_WAIT_BUDGETS: Record<WaitBudgetKind, number | null> = {
  review: 86_400_000,
  pull: 3_600_000,
  deployment: 7_200_000,
  worker: null,
  binding: null,
  date: null,
  person: 86_400_000,
  external: null,
};

/**
 * BB-351: the project's `waitBudgets` block, parsed strictly so an unknown
 * kind is a load error rather than a silently ignored key. Every kind is
 * optional; a missing key falls back to `DEFAULT_WAIT_BUDGETS`. An explicit
 * `null` turns a default budget off.
 */
export const waitBudgetsSchema = z
  .object({
    review: durationSchema.nullable().optional(),
    pull: durationSchema.nullable().optional(),
    deployment: durationSchema.nullable().optional(),
    worker: durationSchema.nullable().optional(),
    binding: durationSchema.nullable().optional(),
    date: durationSchema.nullable().optional(),
    person: durationSchema.nullable().optional(),
    external: durationSchema.nullable().optional(),
  })
  .strict()
  .default({});
export type WaitBudgets = z.infer<typeof waitBudgetsSchema>;

/**
 * The budget in ms for one wait kind: the project's override when it sets one,
 * else the default. `null` means the kind has no time budget.
 */
export function waitBudgetMs(kind: WaitBudgetKind, budgets: Partial<Record<WaitBudgetKind, number | null>>): number | null {
  const override = budgets[kind];
  return override === undefined ? DEFAULT_WAIT_BUDGETS[kind] : override;
}

// ---- models ---------------------------------------------------------------------

/** "claude" is how people write the Claude Code provider; bb calls it claude-code. */
const PROVIDER_ALIASES: Record<string, string> = { claude: "claude-code" };
const REASONING = ["none", "low", "medium", "high", "xhigh", "max", "ultra", "ultracode"] as const;
export type ReasoningLevel = (typeof REASONING)[number];

export type ModelSpec = { text: string; providerId: string; model: string | null; reasoningLevel: ReasoningLevel | null };

/**
 * "provider/model/level", "provider/model" or "provider". A model id may
 * itself hold slashes (Pi's are "fireworks/accounts/…/deepseek-v4p1-flash"),
 * so the level is the last part only when it names one.
 */
export const modelSpecSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .transform((text, ctx): ModelSpec => {
    const [provider = "", ...rest] = text.split("/");
    const last = rest.length >= 2 ? rest.at(-1)! : "";
    const level = (REASONING as readonly string[]).includes(last) ? (last as ReasoningLevel) : null;
    const model = (level === null ? rest : rest.slice(0, -1)).join("/");
    if (provider === "" || (rest.length > 0 && (model === "" || model.split("/").includes("")))) {
      ctx.addIssue({ code: "custom", message: `${JSON.stringify(text)} is not provider/model/level, such as claude/claude-sonnet-5-5/medium` });
      return z.NEVER;
    }
    return { text, providerId: PROVIDER_ALIASES[provider] ?? provider, model: model === "" ? null : model, reasoningLevel: level };
  });

// ---- the project file -------------------------------------------------------------

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u, 'a time such as "01:00"');

export const KINDS = ["ticket", "pr", "review", "ops"] as const;
export type BindingKind = (typeof KINDS)[number];

export const DEFAULT_PLAYBOOKS: Record<BindingKind, string> = { ticket: "linear-tickets", pr: "github-prs", review: "github-reviews", ops: "ops-watch" };

/** The ticket playbook a GitHub-tracked project carries; the default for a project with no Linear teams. */
export const DEFAULT_GITHUB_TICKET_PLAYBOOK = "github-issues";

/**
 * BB-361: the built-in playbook a local ticket runs unless it names another,
 * and the two names `ticket_file` accepts at filing. A local ticket stores the
 * resolved playbook name in its `playbook` column and the snapshot's optional
 * `playbook` field carries it.
 */
export const LOCAL_TICKETS_PLAYBOOK = "local-tickets";
export const LOCAL_PLAYBOOK_CHOICES: Record<string, string> = { ticket: LOCAL_TICKETS_PLAYBOOK, initiative: "initiative" };

/**
 * BB-361: a local ticket's key prefix. It defaults to `LOCAL`; a project may
 * override it with `localPrefix` in project.json, and a prefix equal to one of
 * the project's Linear team keys is refused (the two key shapes would collide).
 */
export const DEFAULT_LOCAL_PREFIX = "LOCAL";
export const localPrefix = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9]*$/u, "a prefix such as LOCAL").transform((s) => s.toUpperCase());

/** The label a GitHub issue carries to mean "todo", the phase a filed autoAdopt issue starts in (BB-234, BB-235). */
export const GITHUB_TODO_LABEL = "status:todo";

/** The playbooks the dependency watch uses: one for alert targets, one for the bot's pull requests. */
export const DEPS_ALERTS_PLAYBOOK = "deps-alerts";
export const DEPS_PRS_PLAYBOOK = "deps-prs";

/** The backlog watch's playbook (BB-378): its own file, so the Stage 2 triage rules load separately from the ops watch. */
export const BACKLOG_PLAYBOOK = "backlog";

export const playbookName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/u, "a playbook name: lowercase letters, digits and dashes");

/** Whether a string is an IANA time zone the runtime accepts (BB-364: `init` validates the interview's answer before writing it). */
export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const teamKey = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9]*$/u, "a team key such as ENG").transform((s) => s.toUpperCase());

/**
 * A filing target (BB-235, BB-367): where an ops or dependency watch files
 * its tickets — a Linear team key, a GitHub `owner/repo`, or the project's
 * local prefix. A repo is kept as GitHub spells it; a team key is folded to
 * upper case. The source is read from the shape and the project's
 * `localPrefix`; membership in `linear.teams` (checked here, except for the
 * local prefix) or in the repo set (`filingTargetProblems`, where the repo
 * set is known) is a separate question. This is what `ops.team` and a role's
 * `ops.team` accept.
 */
export const filingTargetSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .transform((value, ctx): string => {
    if (REPO_NAME.test(value)) return value;
    if (/^[A-Za-z][A-Za-z0-9]*$/u.test(value)) return value.toUpperCase();
    ctx.addIssue({ code: "custom", message: `${JSON.stringify(value)} is not a Linear team key or a GitHub owner/repo` });
    return z.NEVER;
  });

/** Where a filing target lives: a Linear team, a GitHub repo, or this project's local source. */
export type FilingTargetSource = "linear" | "github" | "local";
export type FilingTarget = { target: string; source: FilingTargetSource };

/**
 * The source of a filing target from its shape and the project's local prefix
 * (BB-367): the prefix is the local source, a repo has a slash, anything else
 * is a Linear team key.
 */
export const filingTargetOf = (target: string, prefix: string = DEFAULT_LOCAL_PREFIX): FilingTarget => ({ target, source: REPO_NAME.test(target) ? "github" : target.toUpperCase() === prefix.toUpperCase() ? "local" : "linear" });

/** Linear's priorities, as `ops.autoAdopt` names them. */
export const LINEAR_PRIORITIES = ["urgent", "high", "medium", "low"] as const;

const k8sNamespaceTargetSchema = z
  .object({
    kind: z.literal("k8s-namespace"),
    name: z.string().trim().regex(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/u, "a namespace name such as web-production"),
  })
  .strict();

/** A repository whose Dependabot alerts an ops steward watches. */
export const dependabotRepoSchema = z.string().trim().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u, "a repo such as acme/web");

const dependabotTargetSchema = z.object({ kind: z.literal("dependabot"), repo: dependabotRepoSchema }).strict();

/** A Sentry slug as Sentry spells it in URLs; upper case is folded, since Sentry's are always lower. */
export const sentrySlug = z.string().trim().toLowerCase().regex(SENTRY_SLUG, "a Sentry slug such as acme or web-api");

/** A Sentry project whose issues an ops steward watches, read with the plugin's Sentry token. */
const sentryProjectTargetSchema = z.object({ kind: z.literal("sentry-project"), org: sentrySlug, project: sentrySlug }).strict();

/** A Kubernetes namespace watched for Prometheus Alertmanager alerts; read through the plugin's Alertmanager URL. */
export const alertmanagerNamespace = z.string().trim().regex(ALERTMANAGER_NAMESPACE, "a namespace name such as web-production");
const alertmanagerTargetSchema = z.object({ kind: z.literal("alertmanager"), namespace: alertmanagerNamespace }).strict();

/**
 * The Alertmanager namespaces a role watches (BB-314). The opt-in lives in
 * `roles.json` as `ops.alertmanager.namespaces`, and the strict parser means a
 * server running an older image rejects the key with one problem line until it
 * restarts onto the image that knows it.
 *
 * `evidence` (BB-419) is the pilot list: the namespaces whose failed-Job alerts
 * get the read-only triage reply, and the only namespaces the evidence reader
 * is allowed to read. Empty is the off state, so a role that watches
 * Alertmanager for another namespace reads no evidence there. It is a separate
 * list from `namespaces` on purpose: the pilot is narrower than the watch, and
 * the allowlist must stay exactly the pilot.
 */
export const roleAlertmanagerSchema = z
  .object({ namespaces: z.array(alertmanagerNamespace).max(50).default([]), evidence: z.array(alertmanagerNamespace).max(50).default([]) })
  .strict()
  .default({ namespaces: [], evidence: [] });

export const opsTargetSchema = z.discriminatedUnion("kind", [k8sNamespaceTargetSchema, dependabotTargetSchema, sentryProjectTargetSchema, alertmanagerTargetSchema]);

/** The per-severity SLA and batch window for Dependabot alerts. */
const slaValueSchema = z.union([z.literal("asap"), durationSchema]);

export const depsSchema = z
  .object({
    sla: z
      .object({
        critical: slaValueSchema.default("asap"),
        high: slaValueSchema.default(86_400_000),
        medium: slaValueSchema.default(7 * 86_400_000),
        low: slaValueSchema.default(30 * 86_400_000),
      })
      .strict()
      .default({ critical: "asap", high: 86_400_000, medium: 7 * 86_400_000, low: 30 * 86_400_000 }),
    batch: z
      .object({ medium: durationSchema.default(7 * 86_400_000), low: durationSchema.default(30 * 86_400_000) })
      .strict()
      .default({ medium: 7 * 86_400_000, low: 30 * 86_400_000 }),
    /** Severities whose tickets are labelled and moved to Todo when filed, without an escalation. */
    autoAdopt: z.array(z.enum(DEPENDABOT_SEVERITIES)).max(4).default(["critical", "high"]),
  })
  .strict()
  .default({ sla: { critical: "asap", high: 86_400_000, medium: 7 * 86_400_000, low: 30 * 86_400_000 }, batch: { medium: 7 * 86_400_000, low: 30 * 86_400_000 }, autoAdopt: ["critical", "high"] });
export type DepsConfig = z.infer<typeof depsSchema>;

/**
 * The mechanical lesson lifecycle's rules (BB-35 step 3): when a trial lesson
 * is promoted or retired, how many a wake may carry, and how many promoted
 * lessons a file holds. The defaults are the design's; a project overrides
 * any part under `lessons` and the rest fall back. `decayHalfLifeDays`
 * weights a citation by age, so an old burst of use does not keep a lesson
 * alive when the lowest-scoring one has to be displaced.
 */
export const lessonRulesSchema = z
  .object({
    trial: z
      .object({
        /** At most this many trial lessons in one wake. */
        max: z.number().int().min(1).max(50).default(5),
        /** A trial lesson uncited this long is retired. */
        retireDays: z.number().positive().max(3650).default(30),
      })
      .strict()
      .default({ max: 5, retireDays: 30 }),
    promote: z
      .object({
        /** Distinct bindings a trial lesson must be cited on to be promoted. */
        hits: z.number().int().min(1).max(50).default(3),
        /** Days a trial lesson must have been in trial before it may be promoted. */
        days: z.number().positive().max(3650).default(14),
      })
      .strict()
      .default({ hits: 3, days: 14 }),
    promoted: z
      .object({
        /** At most this many promoted lessons in one file; a promotion into a full file displaces the lowest-scoring one. */
        maxPerFile: z.number().int().min(1).max(100).default(10),
        /** A promoted lesson uncited this long is retired. */
        retireDays: z.number().positive().max(3650).default(90),
        /** Corrections that retire a promoted lesson. */
        corrections: z.number().int().min(1).max(50).default(2),
      })
      .strict()
      .default({ maxPerFile: 10, retireDays: 90, corrections: 2 }),
    /** A citation's weight halves every this many days. */
    decayHalfLifeDays: z.number().positive().max(3650).default(30),
    /**
     * Validation escalations (BB-35 step 5): the two rare conditions that ask
     * the user to confirm a lesson. `perWeek` caps how many of this project's
     * validation items may be filed in a rolling week, ordered by score; the
     * rest wait. The budget includes a boundary Merge/Drop the project steward
     * files by hand, so the user is not asked twice in one week.
     */
    validations: z
      .object({
        /** At most this many validation escalations (a boundary Merge/Drop, a mixed-evidence Keep/Retire) may be filed per rolling week, per project. */
        perWeek: z.number().int().min(0).max(50).default(1),
      })
      .strict()
      .default({ perWeek: 1 }),
  })
  .strict()
  .default({ trial: { max: 5, retireDays: 30 }, promote: { hits: 3, days: 14 }, promoted: { maxPerFile: 10, retireDays: 90, corrections: 2 }, decayHalfLifeDays: 30, validations: { perWeek: 1 } });
export type LessonRules = z.infer<typeof lessonRulesSchema>;

/**
 * One workflow dispatch a merge triggers (BB-216): when a pull request in
 * `repo` merges, the plugin dispatches `workflow` in `workflowRepo` on `ref`
 * with `inputs`, through the same GitHub writer the merge uses. `workflowRepo`
 * defaults to the merged repo and `ref` to the workflow repo's default branch.
 * With nothing configured, a merge dispatches nothing.
 */
export const mergeDispatchSchema = z
  .object({
    /** The merged pull request's repo, as GitHub spells it, e.g. acme/app. */
    repo: z.string().trim().regex(REPO_NAME, "a repo such as acme/app"),
    /** The workflow file or id to dispatch, e.g. build.yaml. */
    workflow: z.string().trim().min(1).max(300),
    /** The repo the workflow lives in; the merged repo when omitted. */
    workflowRepo: z.string().trim().regex(REPO_NAME, "a repo such as acme/web").optional(),
    /** The ref to dispatch on; the workflow repo's default branch when omitted. */
    ref: z.string().trim().min(1).max(300).optional(),
    /** The workflow_dispatch inputs, as strings (a boolean input is "true"/"false"). */
    inputs: z.record(z.string(), z.string()).default({}),
  })
  .strict();
export type MergeDispatch = z.infer<typeof mergeDispatchSchema>;

/**
 * One ticket watch's match fields (BB-246): `labels` means every named label
 * is present on the issue, ignoring case, and `title` is a glob in the decide
 * list's `*`/`**` dialect. The same shape the pull watches use, without a
 * repo: a ticket watch is project-level.
 */
export const ticketMatchSchema = z
  .object({
    labels: z.array(z.string().trim().min(1).max(100)).min(1).max(50).optional(),
    title: z.string().trim().min(1).max(300).optional(),
  })
  .strict();

/**
 * One project-level ticket watch (BB-246): an issue that already carries the
 * adoption label and is assigned to this server's login, and whose shape
 * matches, is adopted under `playbook`. The first matching watch wins; with
 * none, adoption is unchanged. A label change after adoption does not
 * re-route the binding.
 */
export const ticketWatchSchema = z.object({ match: ticketMatchSchema.default({}), playbook: playbookName }).strict();
export type TicketWatch = z.infer<typeof ticketWatchSchema>;

/**
 * The stable id of a ticket watch, recorded on the binding it adopts as
 * `adoptedBy` (BB-246): `<playbook>@ticket`. A ticket keeps its adoption
 * label, so unlike a pull watch this never replaces the label path.
 */
export const ticketWatchId = (watch: Pick<TicketWatch, "playbook">): string => `${watch.playbook}@ticket`;

/**
 * The backlog steward's block (BB-334, BB-395): the Linear team or GitHub
 * repos whose whole open backlog is reported, and the limits the report uses.
 * `team` and `repos` are optional; the role's `backlog` decides which bindings
 * exist, and a `team` here that names a different team is one `check` problem,
 * never a silent pick. Every number is a positive integer; the defaults are
 * the design's.
 */
export const backlogSchema = z
  .object({
    team: teamKey.optional(),
    /** GitHub repos whose whole open backlog is reported (BB-395); the GitHub read lands in A2. */
    repos: z.array(z.string().trim().regex(REPO_NAME, "a repo such as acme/web")).max(50).optional(),
    /** Stage 3's Todo + In Progress ceiling. */
    wipLimit: z.number().int().positive().max(1000).default(5),
    /** A ticket untouched for this long is stale. */
    staleDays: z.number().int().positive().max(3650).default(14),
    /** Stage 2's comment budget: at most this many comments per ticket per week. */
    commentsPerWeek: z.number().int().positive().max(7).default(1),
    /**
     * Stage 2 (BB-341): whether the backlog steward may write to Linear. Off
     * by default, so a merged plugin changes nothing until the owner enables
     * it. The tool is offered only when it is true, and every call re-reads
     * it, so turning it off refuses at once.
     */
    triage: z.boolean().default(false),
    /**
     * Stage 3 (BB-385): whether the backlog steward may promote one
     * ready-looking un-adopted Backlog ticket to Todo under the WIP limit.
     * Off by default, so a merged plugin changes nothing until the owner
     * enables it. The tool is offered only when it is true, and every call
     * re-reads it, so turning it off refuses at once.
     */
    promote: z.boolean().default(false),
  })
  .strict();
export type BacklogConfig = z.infer<typeof backlogSchema>;

export const projectFileSchema = z
  .object({
    version: z.literal(1),
    linear: z.object({ teams: z.array(teamKey).max(50).default([]) }).strict().default({ teams: [] }),
    /**
     * GitHub repos are the project's repos.json; these are left out of it,
     * for repos in the workspace that stewards should not manage.
     */
    github: z.object({ exclude: z.array(z.string().trim().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u, "a repo such as acme/web")).max(64).default([]) }).strict().default({ exclude: [] }),
    /**
     * BB-361: the local ticket source's key prefix. Optional; absent, `LOCAL`.
     * A prefix equal to one of `linear.teams` is refused below, because the
     * two key shapes would collide.
     */
    localPrefix: localPrefix.optional(),
    label: z.string().trim().min(1).max(100).default(DEFAULT_LABEL),
    nightly: z
      .object({
        at: clock.default("01:00"),
        timezone: z.string().refine(validTimezone, "an IANA time zone such as America/New_York").default("America/New_York"),
        /** Nothing new is started after this. */
        until: clock.default("02:45"),
        /** At most this many binding turns per night. */
        max: z.number().int().min(0).max(1000).default(100),
      })
      .strict()
      .default({ at: "01:00", timezone: "America/New_York", until: "02:45", max: 100 }),
    projectSteward: z.object({ model: modelSpecSchema.optional() }).strict().default({}),
    /**
     * BB-307: the stand-up's `ask_a_thread` delegate model. BB-313 removed the
     * delegate tool, so this key is accepted but ignored, and one deprecation
     * line is logged when it is set; it stays parseable because the file is
     * parsed strictly and deleting it would break a `.bb` that sets it.
     */
    standup: z
      .object({
        delegate: modelSpecSchema.optional(),
        /** BB-312: the most recently ended bindings the brief's "Recently closed" tier lists. */
        closedLimit: z.number().int().min(1).max(100).default(10),
        /** BB-312: the clamp in days for a recently closed binding, measured from the later of now and the last completed stand-up. */
        closedDays: z.number().int().min(0).max(365).default(3),
        /** BB-312: how long an entity cache entry stays fresh, in seconds (default one hour). */
        cacheTtl: z.number().int().min(0).max(604_800).default(3_600),
      })
      .strict()
      .default({ closedLimit: 10, closedDays: 3, cacheTtl: 3_600 }),
    /** Which playbook governs each kind of binding, and the two the dependency watch uses. */
    playbooks: z
      .object({
        ticket: playbookName.optional(),
        pr: playbookName.optional(),
        review: playbookName.optional(),
        ops: playbookName.optional(),
        [DEPS_ALERTS_PLAYBOOK]: playbookName.optional(),
        [DEPS_PRS_PLAYBOOK]: playbookName.optional(),
        [BACKLOG_PLAYBOOK]: playbookName.optional(),
      })
      .strict()
      .default({}),
    /** Reviews: on unless turned off. */
    reviews: z.object({ enabled: z.boolean().default(true) }).strict().default({ enabled: true }),
    /**
     * The stewards' needs-you pushes (BB-253): on unless turned off. Off
     * disables the pushes only; the steward threads are still muted.
     */
    notifications: z.object({ enabled: z.boolean().default(true) }).strict().default({ enabled: true }),
    adoption: z.object({ perPass: z.number().int().min(1).max(100).default(10) }).strict().default({ perPass: 10 }),
    /**
     * BB-351: how long each wait kind may run before it reads overdue. Absent,
     * every kind uses its default (see `DEFAULT_WAIT_BUDGETS`); parsed strictly
     * so an unknown kind is a load error, not a silently ignored key.
     */
    waitBudgets: waitBudgetsSchema,
    /**
     * Project-level ticket watches (BB-246): a labelled, assigned issue whose
     * shape matches is adopted under the named ticket playbook, before the
     * kind's default. The first match wins. Empty, adoption is unchanged.
     */
    tickets: z.array(ticketWatchSchema).max(50).default([]),
    /**
     * The decisions that reach the user. Everything else is decided by the
     * stewards and the project steward, from the project's own guidance.
     */
    bigDecisions: z.array(decideEntrySchema).max(60).default(() => defaultDecideList()),
    /**
     * The limits that already bind every pull request in this project, shown
     * in an approval wake so the project steward adds only what they do not
     * cover. Short rule lines; the plugin hard-codes none.
     */
    standingRules: z.array(z.string().trim().min(1).max(400)).max(40).default([]),
    /**
     * Production to watch: one ops binding per target, which files a ticket
     * for each problem it finds and escalates it to the project steward.
     * `team` is where tickets are filed — a Linear team key, a GitHub
     * `owner/repo`, or the project's local prefix (the first of linear.teams
     * when left out); `context` is the kubeconfig context kubectl reads it
     * with; `autoAdopt` names the priorities whose tickets are labelled for
     * a steward when filed, without asking.
     */
    ops: z
      .object({
        targets: z.array(opsTargetSchema).max(10).default([]),
        team: filingTargetSchema.optional(),
        /** The kubeconfig context kubectl uses on the developer's machine; its current context when left out. */
        context: z.string().trim().min(1).max(200).regex(/^[^\s-][^\s]*$/u, "a kubeconfig context name").optional(),
        autoAdopt: z.array(z.enum(LINEAR_PRIORITIES)).max(4).default([]),
        /**
         * The Sentry write, off by default. On, the Sentry look resolves a
         * mapped issue whose ticket is Done and which Sentry still shows as
         * unresolved; Sentry's own regression detection reopens it if it fires
         * again. The token needs `event:write` for it.
         */
        sentry: z.object({ resolveOnDone: z.boolean().default(false) }).strict().default({ resolveOnDone: false }),
      })
      .strict()
      .default({ targets: [], autoAdopt: [], sentry: { resolveOnDone: false } }),
    /** The dependency watch: per-severity SLA, the batch window, and what auto-adopts. */
    deps: depsSchema,
    /** The backlog steward's block (BB-334); absent, the feature is off exactly as before. */
    backlog: backlogSchema.optional(),
    /** The mechanical lesson lifecycle's thresholds and caps (BB-35 step 3). */
    lessons: lessonRulesSchema,
    /**
     * Workflows a merge dispatches (BB-216): each entry names a merged repo
     * and the workflow to run after its pull requests merge. Empty, a merge
     * dispatches nothing and behaves exactly as before.
     */
    mergeDispatch: z.array(mergeDispatchSchema).max(20).default([]),
  })
  .strict()
  .superRefine((file, ctx) => {
    const prefix = file.localPrefix ?? DEFAULT_LOCAL_PREFIX;
    if (file.linear.teams.some((t) => t.toUpperCase() === prefix.toUpperCase())) ctx.addIssue({ code: "custom", path: ["localPrefix"], message: `${prefix} is one of linear.teams, so a local key would collide with a Linear key; choose another prefix` });
    const seen = new Set<string>();
    file.ops.targets.forEach((t, i) => {
      const key = t.kind === "k8s-namespace" ? `${t.kind}/${t.name}` : t.kind === "alertmanager" ? `${t.kind}/${t.namespace}` : t.kind === "dependabot" ? `${t.kind}/${t.repo.toLowerCase()}` : `${t.kind}/${t.org}/${t.project}`;
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["ops", "targets", i], message: `${key} is listed twice` });
      seen.add(key);
    });
    if (file.ops.targets.length === 0) return;
    // A ticket filed outside the project's teams is never adopted, so the project steward could not act on it.
    if (file.ops.team === undefined && file.linear.teams.length === 0) ctx.addIssue({ code: "custom", path: ["ops", "team"], message: "ops needs a filing target to file tickets in: set ops.team to a Linear team key, a GitHub owner/repo, or a local unit" });
    // A repo target (BB-235) is checked against the repo set by
    // `filingTargetProblems`, which the caller runs where repos are known; a
    // team key is checked here against the project's own teams. The project's
    // local prefix is accepted as the local filing target (BB-367).
    if (file.ops.team !== undefined && !REPO_NAME.test(file.ops.team) && file.ops.team.toUpperCase() !== prefix.toUpperCase() && !file.linear.teams.includes(file.ops.team)) ctx.addIssue({ code: "custom", path: ["ops", "team"], message: `${file.ops.team} is not one of linear.teams, so a ticket filed there would never be stewarded` });
  });
export type ProjectFile = z.infer<typeof projectFileSchema>;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string; /** The key or value this image's parser did not recognise (BB-355), when the failure is that. */ unsupported?: string };

export function zodMessage(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.length === 0 ? "" : `${i.path.join(".")}: `}${i.message}`).join("; ");
}

/** A parsed-YAML path as `a.b[0].c`, for naming a field in a problem line. */
function pathText(path: readonly PropertyKey[]): string {
  let out = "";
  for (const key of path) out += typeof key === "number" ? `[${key}]` : out === "" ? String(key) : `.${String(key)}`;
  return out;
}

/** The value at a parsed-YAML path, for naming the value a schema did not recognise. */
function valueAtPath(root: unknown, path: readonly PropertyKey[]): unknown {
  let current: unknown = root;
  for (const key of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<PropertyKey, unknown>)[key];
  }
  return current;
}

/**
 * The unrecognised key or value behind a parse failure, or null when the
 * failure is anything else (BB-355). A front-matter key the strict schema does
 * not know, an option a `z.enum` does not list, and a value a
 * `z.discriminatedUnion` has no branch for are all "this image's parser does
 * not know it": a newer image may, so the loader can say "unsupported until
 * restart" rather than read it as a typo.
 *
 * Only a failure whose every issue is unrecognised is reported this way; a
 * parse that also carries an ordinary failure (a missing field, a bad type, a
 * malformed value) returns null, so the loader keeps the whole parse error and
 * the ordinary failure is not dropped. Inside an `invalid_union` a branch
 * counts only when all of its own issues are unrecognised, since the other
 * branches always report the input as the wrong type.
 */
export function unsupportedParse(error: z.ZodError, raw: unknown): string | null {
  const one = (issue: z.core.$ZodIssue, base: readonly PropertyKey[]): string | null => {
    const path = [...base, ...issue.path];
    const where = pathText(path);
    if (issue.code === "unrecognized_keys") return issue.keys.map((key) => `field ${JSON.stringify(where === "" ? key : `${where}.${key}`)}`).join(", ");
    if (issue.code === "invalid_value") return where === "" ? `value ${JSON.stringify(valueAtPath(raw, path))}` : `value ${JSON.stringify(valueAtPath(raw, path))} for ${where}`;
    if (issue.code === "invalid_union") {
      // A discriminated union with no matching branch carries the discriminator
      // and its options and no nested issues; the value at its path is the one
      // this image does not know.
      if (issue.discriminator !== undefined && issue.inclusive !== false && issue.errors.length === 0) return where === "" ? `value ${JSON.stringify(valueAtPath(raw, path))}` : `value ${JSON.stringify(valueAtPath(raw, path))} for ${where}`;
      for (const branch of issue.errors) {
        const found = all(branch, path);
        if (found !== null) return found;
      }
    }
    return null;
  };
  const all = (issues: readonly z.core.$ZodIssue[], base: readonly PropertyKey[]): string | null => {
    if (issues.length === 0) return null;
    const details: string[] = [];
    for (const issue of issues) {
      const detail = one(issue, base);
      if (detail === null) return null;
      details.push(detail);
    }
    return details.join(", ");
  };
  return all(error.issues, []);
}

export function parseProjectFile(text: string): Parsed<ProjectFile> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, error: `${PROJECT_FILE} is not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = projectFileSchema.safeParse(raw);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: `${PROJECT_FILE}: ${zodMessage(parsed.error)}` };
}

/**
 * The playbook a project file names for a kind. A ticket with no explicit
 * playbook follows the source the project tracks: `github-issues` when it has
 * no Linear teams (a GitHub-tracked project), `linear-tickets` otherwise.
 */
export const playbookNameFor = (project: ProjectFile, kind: BindingKind): string =>
  project.playbooks[kind] ?? (kind === "ticket" && project.linear.teams.length === 0 ? DEFAULT_GITHUB_TICKET_PLAYBOOK : DEFAULT_PLAYBOOKS[kind]);

export const opsTargets = (project: ProjectFile): OpsTarget[] => project.ops.targets;

/**
 * The backlog targets a server's role watches (BB-334, BB-395): one Linear
 * target per declared `backlog.team`, and one GitHub target per declared
 * `backlog.repos` entry. It reads the role's parsed shape; roles.ts itself is
 * not changed, and the role's team or repos decide which bindings exist.
 */
export const roleBacklogTargets = (role: { ops?: { backlog?: { team?: string; repos?: string[] } } } | null | undefined): BacklogTarget[] => {
  const backlog = role?.ops?.backlog;
  if (backlog === undefined) return [];
  const targets: BacklogTarget[] = [];
  if (backlog.team !== undefined) targets.push({ kind: "backlog", source: "linear", unit: backlog.team });
  for (const repo of backlog.repos ?? []) targets.push({ kind: "backlog", source: "github", unit: repo });
  return targets;
};

/** The k8s namespaces to watch, which are read with kubectl. */
export const k8sTargets = (project: ProjectFile): K8sTarget[] => project.ops.targets.filter((t): t is K8sTarget => t.kind === "k8s-namespace");

/** The Sentry projects to watch, which are read with the plugin's Sentry token and rung by the hooks service. */
export const sentryTargets = (project: ProjectFile): SentryTarget[] => project.ops.targets.filter((t): t is SentryTarget => t.kind === "sentry-project");

/** The Alertmanager namespaces to watch, which are read with the plugin's Alertmanager URL and rung by the hooks service. */
export const alertmanagerTargets = (project: ProjectFile): AlertmanagerTarget[] => project.ops.targets.filter((t): t is AlertmanagerTarget => t.kind === "alertmanager");

/**
 * The Dependabot alert targets: the project file's explicit `dependabot`
 * targets, or every repo in `repos.json` not in `github.exclude` when it
 * lists none. `repos` is the project's derived repo set.
 */
export function depsTargets(project: ProjectFile, repos: readonly string[]): DependabotTarget[] {
  const explicit = project.ops.targets.filter((t): t is DependabotTarget => t.kind === "dependabot").map((t) => t.repo);
  return (explicit.length > 0 ? explicit : [...repos]).map((repo) => ({ kind: "dependabot" as const, repo }));
}

/** The playbook a binding runs under: the deps-alerts one for a Dependabot target, else its kind's. */
export const depsAlertsPlaybookName = (project: ProjectFile): string => project.playbooks[DEPS_ALERTS_PLAYBOOK] ?? DEPS_ALERTS_PLAYBOOK;

/** The playbook a backlog target runs: `backlog.md` (BB-378), which the project may rename. */
export const backlogPlaybookName = (project: ProjectFile): string => project.playbooks[BACKLOG_PLAYBOOK] ?? BACKLOG_PLAYBOOK;
export const depsPrsPlaybookName = (project: ProjectFile): string => project.playbooks[DEPS_PRS_PLAYBOOK] ?? DEPS_PRS_PLAYBOOK;

/** The Linear team, GitHub repo or local source an ops steward files in, with its source. */
export const opsTeam = (project: ProjectFile): FilingTarget | null => {
  const target = project.ops.team ?? project.linear.teams[0] ?? null;
  return target === null ? null : filingTargetOf(target, project.localPrefix ?? DEFAULT_LOCAL_PREFIX);
};

// ---- migration ---------------------------------------------------------------------

/**
 * Whether a project file still carries watches that now belong in roles.json.
 * An empty `ops` block (the init template's) is not carrying anything.
 */
export const legacyOpsPresent = (project: ProjectFile): boolean =>
  project.ops.targets.length > 0 || project.ops.team !== undefined || project.ops.context !== undefined || project.ops.autoAdopt.length > 0 || project.ops.sentry.resolveOnDone;

/**
 * The `check` problems of every declared ticket watch (BB-246): its playbook
 * must exist and be kind `ticket`, and its `title` glob must parse. `playbooks`
 * holds every watch and ticket playbook that parsed; `errors` holds the
 * load-time reason for a ticket watch playbook that did not (the loader
 * reports those here instead, so one watch gets one problem line).
 */
export function ticketWatchProblems(file: ProjectFile, playbooks: ReadonlyMap<string, Playbook>, errors: ReadonlyMap<string, string> = new Map()): string[] {
  const problems: string[] = [];
  file.tickets.forEach((watch, i) => {
    const where = `project.json: tickets[${i}]`;
    const playbook = playbooks.get(watch.playbook);
    if (playbook === undefined) {
      const reason = errors.get(watch.playbook);
      problems.push(reason === undefined ? `${where}: the playbook ${JSON.stringify(watch.playbook)} does not exist` : `${where}: the playbook ${JSON.stringify(watch.playbook)}: ${reason}`);
    } else if (playbook.kind !== "ticket") problems.push(`${where}: the playbook ${JSON.stringify(watch.playbook)} is a ${playbook.kind} playbook, not a ticket playbook`);
    if (watch.match.title !== undefined) {
      const bad = globError(watch.match.title);
      if (bad !== null) problems.push(`${where}: match.title is not a glob: ${bad}`);
    }
  });
  return problems;
}

// ---- playbooks ---------------------------------------------------------------------

/**
 * The default stage names a playbook runs under when it declares no `stages`
 * (BB-417). They are the default, not a closed set: a playbook declares its
 * own stages and any names it likes. Kept under the old name so the BB-377
 * characterization test reads the default names unchanged.
 */
export const STAGES = ["spec", "build", "review"] as const;

/** What a stage is for (BB-417): the one `start` stage is where the ready gate applies, and the worker loop runs in every `active` stage. */
export const STAGE_KINDS = ["start", "active"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

/** A declared stage: its kind, and the stuck window a phase without its own `stuck` inherits. */
export type StageDecl = { kind: StageKind; stuckMs: number | null };

/** The declared stages, by name, in declaration order. */
export type Stages = Record<string, StageDecl>;

/**
 * The stage set a playbook runs under when it declares no `stages` (BB-417):
 * the three names the core used to hardcode, with their kinds. `stuckMs` is
 * null because the stuck window stays on the phase, exactly as before.
 */
export const DEFAULT_STAGES: Stages = {
  spec: { kind: "start", stuckMs: null },
  build: { kind: "active", stuckMs: null },
  review: { kind: "active", stuckMs: null },
};

/** The declared stages a front-matter `stages` block names, or the default set when it declares none. */
export function declaredStages(decl: Record<string, { kind: StageKind; stuck?: number }> | undefined): Stages {
  if (decl === undefined) return DEFAULT_STAGES;
  return Object.fromEntries(Object.entries(decl).map(([name, d]) => [name, { kind: d.kind, stuckMs: d.stuck ?? null }]));
}

/**
 * BB-417: a playbook must declare exactly one `start` stage, and every
 * `phases.<state>.stage` must name a declared stage. Returns a problem line, or
 * null when the declaration is sound. The default set always satisfies it.
 */
export function stageProblems(stages: Stages, phases: Record<string, { stage?: string }>): string | null {
  const starts = Object.values(stages).filter((d) => d.kind === "start").length;
  if (starts !== 1) return `stages must declare exactly one start stage; this playbook declares ${starts}`;
  for (const [state, phase] of Object.entries(phases)) {
    if (phase.stage !== undefined && !Object.hasOwn(stages, phase.stage)) return `phases.${state}.stage names ${JSON.stringify(phase.stage)}, which stages does not declare`;
  }
  return null;
}

/** The kind of a declared stage, or null when the set does not declare it (own keys only, so `toString` is not a stage). */
export function stageKind(stages: Stages, stage: string | null | undefined): StageKind | null {
  if (stage === null || stage === undefined || !Object.hasOwn(stages, stage)) return null;
  return stages[stage]!.kind;
}

/** Whether a stage is the one `start` stage (the ready gate applies there). */
export const isStartStage = (stages: Stages, stage: string | null | undefined): boolean => stageKind(stages, stage) === "start";

/** Whether a stage is an `active` stage (the worker loop runs there). */
export const isActiveStage = (stages: Stages, stage: string | null | undefined): boolean => stageKind(stages, stage) === "active";

/** Every `active` stage's name, in declaration order: the declared worker loop. */
export const activeStages = (stages: Stages): string[] => Object.entries(stages).filter(([, d]) => d.kind === "active").map(([name]) => name);

/** The first `active` stage's name in declaration order (the stage a move out of `start` enters), or null when the playbook declares none. */
export const firstActiveStage = (stages: Stages): string | null => activeStages(stages)[0] ?? null;

/** The last `active` stage's name in declaration order (the stage a scheduling request withdraws at), or null when the playbook declares none. */
export const lastActiveStage = (stages: Stages): string | null => activeStages(stages).at(-1) ?? null;

/** The `active` stage names as a set, for the predicates that read a binding's stored stage. */
export const activeStageSet = (stages: Stages): ReadonlySet<string> => new Set(activeStages(stages));

/** The default worker loop: every `active` stage of the default set. */
export const DEFAULT_ACTIVE_STAGES: ReadonlySet<string> = activeStageSet(DEFAULT_STAGES);

/** What a steward raises. */
export const ESCALATION_KINDS = ["blocked", "decision", "scope", "conflict", "stuck"] as const;
/** Those, and the plugin's own: a ready gate waiting on its approver, a ready ticket waiting to be scheduled against work already under way, and a binding that has woken by requeue alone with an unchanged wait (BB-154). */
export type EscalationKind = (typeof ESCALATION_KINDS)[number] | "approval" | "schedule" | "stall";

/** A phase key that names a label rather than a workflow state (BB-248): `label:<name>`. */
const LABEL_PHASE = /^label:(.+)$/iu;

/** The label a `label:` phase key names, or null when the key is a workflow state. */
export function labelPhaseName(key: string): string | null {
  const m = LABEL_PHASE.exec(key);
  return m === null ? null : m[1]!;
}

/** A phase key: a workflow state, or `label:<name>` with a non-empty name (BB-248). */
const phaseKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .superRefine((key, ctx) => {
    if (/^label:/iu.test(key) && labelPhaseName(key) === null) ctx.addIssue({ code: "custom", message: "a label: phase key needs a label name after the colon" });
  });

const phaseSchema = z
  .object({
    /** BB-417: any name the playbook's `stages` declares; validated against them after parsing. */
    stage: z.string().trim().min(1).max(100).optional(),
    /** A status record that has not advanced in this long raises `stuck`. */
    stuck: durationSchema.optional(),
  })
  .strict();

/** One declared stage (BB-417): `kind` is a strict enum, so an unknown kind from a newer image is the BB-355 "unsupported until restart" line, never a silent last-good copy. */
const stageDeclSchema = z
  .object({
    kind: z.enum(STAGE_KINDS),
    /** A status record in this stage that has not advanced in this long raises `stuck`, unless the phase sets its own. */
    stuck: durationSchema.optional(),
  })
  .strict();

/** The playbook's declared stages (BB-417): any names, each with a kind. */
const stagesSchema = z.record(z.string().trim().min(1).max(100), stageDeclSchema);

/** Who approves a substantial ticket: the project steward (default), the user, or a source state (a Linear workflow state, or a GitHub status label). */
export const approvalModeSchema = z.union([
  z.literal("project"),
  z.literal("user"),
  z
    .object({
      state: z.string().trim().min(1).max(100).optional(),
      /** The pre-BB-232 spelling; accepted and normalised to `state`. */
      "linear-state": z.string().trim().min(1).max(100).optional(),
    })
    .strict()
    .refine((v) => v.state !== undefined || v["linear-state"] !== undefined, { message: "approval needs a state" })
    .refine((v) => v.state === undefined || v["linear-state"] === undefined, { message: "name either state or linear-state, not both" })
    .transform((v) => ({ state: v.state ?? v["linear-state"]! })),
]);
export type ApprovalMode = z.infer<typeof approvalModeSchema>;

const readySchema = z
  .object({
    checklist: z.array(z.string().trim().min(1).max(300)).min(1).max(30),
    substantial: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
    // BB-209: `user` is the canonical value; the pre-rename `me` alias is still
    // accepted and parsePlaybook normalises it to `user` with a warning.
    approval: z.union([approvalModeSchema, z.literal("me")]).default("project"),
  })
  .strict();
export type ReadyConfig = Omit<z.infer<typeof readySchema>, "approval"> & { approval: ApprovalMode };

/** The default cap on follow-through: a deploy and its verification, with room to spare. */
export const DEFAULT_FOLLOW_THROUGH_MS = 6 * 3_600_000;

/**
 * BB-374: how long after a binding's turn ends with an escalation still routed
 * to it before the plugin re-wakes it. On the order of the reconcile interval
 * (`DEFAULT_TIMING.sweepMs`), not the two-day requeue, so a parent that neither
 * decides nor forwards a child's escalation cannot sit on it for days. A
 * plugin constant, never a `project.json` key.
 */
export const ESCALATION_REWAKE_MS = 30 * 60_000;

/**
 * BB-374: unanswered re-wakes for the same escalation, in a row, before the
 * plugin raises `stuck` exactly as it does for missed reports. A plugin
 * constant, never a `project.json` key.
 */
export const ESCALATION_REWAKE_STUCK_AFTER = 2;

/**
 * One deployment rule's match: the merged pull request's repo, and optionally
 * the changed paths it must touch. A rule whose `when` matches the merge is
 * the one whose strategy decides whether a deployment carries it.
 */
export const carriesWhenSchema = z
  .object({
    repo: z.string().trim().regex(REPO_NAME, "a repo such as acme/app"),
    paths: z.array(z.string().trim().min(1).max(300)).max(200).optional(),
  })
  .strict();
export type CarriesWhen = z.infer<typeof carriesWhenSchema>;

/**
 * How a deployment is judged to carry a merge. `ref-contains-merge` asks
 * whether the deployment's ref has the merge as an ancestor. `image-tag`
 * reads the image tag the manifest applies, finds the workflow run it names,
 * and compares the merge against what that run built: the run's head sha, or
 * the commit whose Dockerfile pinned a consumer (BB-132). `live-at-merge`
 * names a merge nothing deploys: nothing builds or applies the paths the rule
 * lists (`.bb`, docs, markdown), so the merge is live the moment it lands.
 * Unlike the other kinds it matches only when every changed file is under its
 * paths, so a merge that also touches a deployed path falls through to the
 * rule that owns it (BB-260).
 */
export const carriesStrategySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ref-contains-merge") }).strict(),
  z.object({ kind: z.literal("live-at-merge") }).strict(),
  z
    .object({
      kind: z.literal("image-tag"),
      /** The kustomization file, read at the deployment's ref, e.g. deploy/kustomization.yaml. */
      manifest: z.string().trim().min(1).max(500),
      /** The image whose `newTag` names the run, e.g. app. */
      image: z.string().trim().min(1).max(200),
      /** The workflow file whose run number the tag is, e.g. build.yaml. */
      workflow: z.string().trim().min(1).max(300),
      /** The build job whose `started_at` the pin is read as of, when the image is built from a pin. */
      job: z.string().trim().min(1).max(200).optional(),
      /** Where the pin lives and points: the Dockerfile, its ARG and the repo the pin names. */
      consumer: z
        .object({
          dockerfile: z.string().trim().min(1).max(500),
          pinArg: z.string().trim().min(1).max(200),
          repo: z.string().trim().regex(REPO_NAME, "a repo such as acme/app"),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);
export type CarriesStrategy = z.infer<typeof carriesStrategySchema>;

/** One ordered rule: a `when` match and the strategy to apply. */
export const carriesRuleSchema = z.object({ when: carriesWhenSchema, strategy: carriesStrategySchema }).strict();
export type CarriesRule = z.infer<typeof carriesRuleSchema>;

/**
 * A deployment target's `carries`: free text the steward applies (the older
 * behaviour, byte for byte), or an ordered list of rules the plugin evaluates
 * itself, first match wins. All additive: a string still parses.
 */
export const carriesSchema = z.union([z.string().trim().min(1).max(2000), z.array(carriesRuleSchema).min(1).max(20)]);
export type Carries = z.infer<typeof carriesSchema>;

/**
 * Where a merge is confirmed live: the deployment source, the target repo and
 * environment, the rule the steward applies to decide whether a deployment
 * carries its merge, and how long to wait for one. A playbook with no
 * `deployment` behaves exactly as before; the plugin records nothing and the
 * steward follows through however its playbook says.
 */
export const deploymentTargetSchema = z
  .object({
    /** An optional name, so a playbook with more than one target can name it in reports and wakes. */
    name: z.string().trim().min(1).max(100).optional(),
    source: z.literal("github"),
    /** The repo the deployment is created on, as GitHub spells it, e.g. acme/web. */
    repo: z.string().trim().regex(REPO_NAME, "a repo such as acme/web"),
    /** The deployment environment that confirms it, matched ignoring case. */
    environment: z.string().trim().min(1).max(100),
    /**
     * The rule for whether a deployment carries a merge: free text the steward
     * applies, or an ordered list of rules the plugin evaluates itself, first
     * match wins. A string keeps the older behaviour exactly.
     */
    carries: carriesSchema,
    /** No matching deployment within this long wakes the steward. */
    timeout: durationSchema.default(DEFAULT_FOLLOW_THROUGH_MS),
    /**
     * The GitHub Actions workflows whose failure matters while a merge waits
     * for a deployment (BB-61). Each entry is matched, ignoring case, against
     * a run's file path (`.github/workflows/build.yaml`), its basename
     * (`build.yaml`) or its name (`app`). Empty, or absent, wakes
     * nobody for a `workflow_run` doorbell: today's behaviour exactly. The
     * plugin forwards the fact that a named workflow failed and leaves what
     * that means to the playbook; it reads no image, tag or pin.
     */
    workflows: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  })
  .strict();
export type DeploymentTarget = z.infer<typeof deploymentTargetSchema>;

/**
 * One deployment target, or an ordered list of them, as a playbook's
 * `deployment` field writes it. A single target is today's shape; a list lets
 * one merge be awaited on more than one deployment (BB-132).
 */
export const deploymentsFieldSchema = z
  .union([deploymentTargetSchema, z.array(deploymentTargetSchema).min(1).max(10)])
  .superRefine((value, ctx) => {
    const list = Array.isArray(value) ? value : [value];
    const seen = new Set<string>();
    for (const target of list) {
      const key = (target.name ?? `${target.repo}@${target.environment}`).toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: "custom", message: `${key} is listed twice; each deployment target needs its own name` });
      seen.add(key);
    }
  });

export const PLAYBOOK_SOURCES = ["linear", "github", "local", "k8s", "sentry", "alertmanager"] as const;
const SOURCES_OF: Record<BindingKind, readonly (typeof PLAYBOOK_SOURCES)[number][]> = { ticket: ["linear", "github", "local"], pr: ["github"], review: ["github"], ops: ["k8s", "github", "sentry", "alertmanager", "linear"] };

export const frontMatterSchema = z
  .object({
    name: playbookName,
    kind: z.enum(KINDS),
    /** Where the entity lives; an ops playbook watches k8s, and has no entity state. */
    source: z.enum(PLAYBOOK_SOURCES),
    /** Required for every kind but ops, which has none. */
    phases: z.record(phaseKeySchema, phaseSchema.nullable().transform((p) => p ?? {})).optional(),
    /**
     * BB-417: the stages the playbook declares, by name, each with a kind.
     * Omitted means the default set (spec, build, review). `phases.<state>.stage`
     * must name one of these.
     */
    stages: stagesSchema.optional(),
    terminal: z.array(z.string().trim().min(1).max(100)).default([]),
    ready: readySchema.optional(),
    /**
     * Reviews (BB-207): the criteria that make a pull request substantial, the
     * way `ready.substantial` lists them for a ticket. The reviewer judges the
     * diff against them and reports the verdict on the binding; a substantial
     * pull request with no approved spec on a referenced ticket is the owner's.
     * A review playbook with no list behaves exactly as before.
     */
    substantial: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
    promote: z.string().trim().max(1000).optional(),
    /** What the steward may do on the entity. Policy the wake states, not a wall. */
    may: z.array(z.string().trim().min(1).max(60)).default([]),
    models: z.object({ steward: modelSpecSchema.optional(), worker: modelSpecSchema.optional(), reviewer: modelSpecSchema.optional() }).strict().default({}),
    "requeue-default": durationSchema.default(2 * 86_400_000),
    /**
     * BB-247: the longest dated wait (`steward_report { until }`) a steward may
     * park a binding for without the project steward being told once. The wait
     * is still accepted; the note is informational, not a refusal. Default 90d.
     */
    "max-wait": durationSchema.default(DEFAULT_MAX_WAIT_MS),
    /**
     * How long a binding in a build or review stage may sit with nothing to
     * wait on before the plugin wakes its steward (BB-83). The idle wake fires
     * once per idle period, so this is a grace, not a poll interval.
     */
    "idle-grace": durationSchema.default(15 * 60_000),
    /** How long a steward may keep a binding open past a terminal state to finish its work. */
    "follow-through": durationSchema.default(DEFAULT_FOLLOW_THROUGH_MS),
    /**
     * BB-251: how many recorded assumptions a binding may have open at once.
     * Past the cap the steward asks instead of assuming. Default 5.
     */
    "max-assumptions": z.number().int().min(0).max(50).default(5),
    /** Reviews: pull request authors no review steward is made for (bots). */
    "skip-authors": z.array(z.string().trim().min(1).max(100)).default([]),
    /**
     * BB-328: the shipped template this playbook was copied from, as
     * `<name>@<hash>`. `init` writes it and a refresh updates it; a playbook
     * with or without it parses and runs exactly as before. The name need not
     * still exist: `check` reports a stamp naming a gone template as a warning.
     */
    template: z.string().trim().regex(TEMPLATE_STAMP, "a template stamp <name>@<hash>").optional(),
    /**
     * Reviews: file the owner's Merge item on a teammate's pull request too
     * (BB-170). Off by default: the owner's approval is their last step and
     * the author merges. Set on the review playbook.
     */
    "owner-merges": z.boolean().default(false),
    /** Where a merge is confirmed live, when the project has a deployment source (BB-53): one target or a list. */
    deployment: deploymentsFieldSchema.optional(),
  })
  .strict();

export type Playbook = {
  name: string;
  kind: BindingKind;
  source: (typeof PLAYBOOK_SOURCES)[number];
  phases: Record<string, { stage?: string; stuck?: number }>;
  /** BB-417: the declared stages, by name, or the default set when the playbook declares none. */
  stages: Stages;
  terminal: string[];
  ready: ReadyConfig | null;
  /** The review playbook's substantial criteria (BB-207); empty on every other kind. */
  substantial: string[];
  promote: string | null;
  may: string[];
  models: { steward: ModelSpec | null; worker: ModelSpec | null; reviewer: ModelSpec | null };
  requeueDefaultMs: number;
  /** BB-247: the longest dated wait accepted without one note to the project steward. */
  maxWaitMs: number;
  /** How long a binding may sit idle in an active stage before its steward is woken (BB-83). */
  idleGraceMs: number;
  followThroughMs: number;
  /** How many recorded assumptions a binding may have open at once (BB-251); past it the steward asks instead. */
  maxAssumptions: number;
  skipAuthors: string[];
  /** Whether a teammate's pull request still files the owner's Merge item (BB-170; off by default). */
  ownerMerges: boolean;
  /** Where a merge is confirmed live, or empty when the playbook names no deployment target. */
  deployments: DeploymentTarget[];
  /** BB-328: the shipped template this playbook was copied from, or null when it carries no stamp. */
  template: { name: string; hash: string } | null;
  /** Alias warnings the front matter raised, surfaced by `bb stewards check` (BB-209). */
  warnings: string[];
  /** The text before the first `## ` heading: instructions for every phase. */
  general: string;
  /** Each `## Phase` section's text, keyed by heading as written. */
  sections: Record<string, string>;
  /** A short hash of the file's text: the playbook version a binding runs under. */
  version: string;
};

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u;

export function parsePlaybook(text: string, expectedName: string): Parsed<Playbook> {
  const file = playbookPath(expectedName);
  const m = FRONT_MATTER.exec(text);
  if (m === null) return { ok: false, error: `${file} has no YAML front matter between --- lines` };
  let raw: unknown;
  try {
    raw = parseYaml(m[1]!);
  } catch (error) {
    return { ok: false, error: `${file}: the front matter is not YAML: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = frontMatterSchema.safeParse(raw);
  if (!parsed.success) {
    const unsupported = unsupportedParse(parsed.error, raw);
    return { ok: false, error: `${file}: ${zodMessage(parsed.error)}`, ...(unsupported === null ? {} : { unsupported }) };
  }
  const fm = parsed.data;
  if (fm.name !== expectedName) return { ok: false, error: `${file} names itself ${JSON.stringify(fm.name)}; the file name says ${JSON.stringify(expectedName)}` };
  // An ops binding watches a target, not an entity in a source plugin: a
  // Kubernetes namespace reads k8s, a Dependabot alert target reads github, a
  // Sentry project reads sentry, an Alertmanager namespace reads alertmanager,
  // and a backlog binding (BB-334) reads linear. The playbook says which so
  // its sections can be about the right thing; any listed source is valid.
  const expectedSources = SOURCES_OF[fm.kind];
  if (!expectedSources.includes(fm.source)) {
    return { ok: false, error: `${file}: a ${fm.kind} playbook reads ${expectedSources.join(" or ")}, not ${fm.source}` };
  }
  if (fm.kind === "ops") {
    // An ops binding watches a target for as long as it is configured: no state to key phases on, and nothing terminal.
    if (Object.keys(fm.phases ?? {}).length > 0 || fm.terminal.length > 0 || fm.ready !== undefined || fm.promote !== undefined) {
      return { ok: false, error: `${file}: an ops playbook has no phases, terminal states, ready gate or promote rule: it watches a target, not an entity` };
    }
  } else {
    if (fm.phases === undefined) return { ok: false, error: `${file}: phases: map the entity's states to stages` };
    if (fm.terminal.length === 0) return { ok: false, error: `${file}: terminal: name at least one state that ends the binding` };
  }
  const phases = fm.phases ?? {};
  // BB-417: resolve the declared stages (or the default), require exactly one
  // `start`, and check every phase's stage against the declared names.
  const stages = declaredStages(fm.stages);
  const stageProblem = stageProblems(stages, phases);
  if (stageProblem !== null) return { ok: false, error: `${file}: ${stageProblem}` };
  const lowerPhases = new Set(Object.keys(phases).map((p) => p.toLowerCase()));
  const overlap = fm.terminal.filter((t) => lowerPhases.has(t.toLowerCase()));
  if (overlap.length > 0) return { ok: false, error: `${file}: ${overlap.join(", ")} cannot be both a phase and terminal` };
  if (fm.ready === undefined && fm.kind === "ticket" && Object.values(phases).some((p) => isActiveStage(stages, p.stage))) {
    return { ok: false, error: `${file}: a ticket playbook with an active stage needs a ready gate` };
  }

  const { general, sections } = splitSections(m[2] ?? "");
  // BB-209: `approval: me` is the pre-rename alias for `user`. Normalise it in
  // the parsed playbook and record one warning, so every comparison sees
  // `user` while `bb stewards check` tells the project to write it.
  const warnings: string[] = [];
  const rawReady = fm.ready ?? null;
  if (rawReady !== null && rawReady.approval === "me") warnings.push('ready.approval "me" is renamed to "user"; write "user"');
  const ready: ReadyConfig | null = rawReady === null ? null : { ...rawReady, approval: rawReady.approval === "me" ? "user" : rawReady.approval };
  return {
    ok: true,
    value: {
      name: fm.name,
      kind: fm.kind,
      source: fm.source,
      phases,
      stages,
      terminal: fm.terminal,
      ready,
      substantial: fm.substantial,
      promote: fm.promote ?? null,
      may: fm.may,
      models: { steward: fm.models.steward ?? null, worker: fm.models.worker ?? null, reviewer: fm.models.reviewer ?? null },
      requeueDefaultMs: fm["requeue-default"],
      maxWaitMs: fm["max-wait"],
      idleGraceMs: fm["idle-grace"],
      followThroughMs: fm["follow-through"],
      maxAssumptions: fm["max-assumptions"],
      skipAuthors: fm["skip-authors"],
      ownerMerges: fm["owner-merges"],
      deployments: fm.deployment === undefined ? [] : Array.isArray(fm.deployment) ? fm.deployment : [fm.deployment],
      template: fm.template === undefined ? null : parseTemplateStamp(fm.template),
      warnings,
      general,
      sections,
      version: createHash("sha256").update(text).digest("hex").slice(0, 12),
    },
  };
}

function splitSections(body: string): { general: string; sections: Record<string, string> } {
  const sections: Record<string, string> = {};
  let current: string | null = null;
  const general: string[] = [];
  let lines: string[] = [];
  for (const line of body.split(/\r?\n/u)) {
    const heading = /^##\s+(.+?)\s*$/u.exec(line);
    if (heading !== null) {
      if (current !== null) sections[current] = lines.join("\n").trim();
      current = heading[1]!;
      lines = [];
      continue;
    }
    if (current === null) general.push(line);
    else lines.push(line);
  }
  if (current !== null) sections[current] = lines.join("\n").trim();
  return { general: general.join("\n").trim(), sections };
}

/** A phase's entry, matched ignoring case, or null when the playbook does not name the state. */
export function phaseOf(playbook: Playbook, state: string): { name: string; stage: string | null; stuckMs: number | null } | null {
  const key = Object.keys(playbook.phases).find((p) => p.toLowerCase() === state.toLowerCase());
  if (key === undefined) return null;
  const phase = playbook.phases[key]!;
  const stage = phase.stage ?? null;
  // The phase's own `stuck` wins; a stage-declared `stuck` is the fallback, so
  // a playbook that moves its windows onto `stages` reads the same either way.
  // Own keys only: `toString` and friends are not declared stages.
  const stageDecl = stage !== null && Object.hasOwn(playbook.stages, stage) ? playbook.stages[stage]! : null;
  const stuckMs = phase.stuck ?? stageDecl?.stuckMs ?? null;
  return { name: key, stage, stuckMs };
}

export const isTerminal = (playbook: Playbook, state: string): boolean => playbook.terminal.some((t) => t.toLowerCase() === state.toLowerCase());

/** The phase's instructions: its own section, matched ignoring case. */
export function phaseInstructions(playbook: Playbook, state: string): string | null {
  const key = Object.keys(playbook.sections).find((s) => s.toLowerCase() === state.toLowerCase());
  return key === undefined ? null : playbook.sections[key]!;
}

/** Every source state the playbook names, for validation against the source (Linear workflow states, or GitHub status labels). A `label:` phase key is not a state (BB-248). */
export const playbookStates = (playbook: Playbook): string[] => [...Object.keys(playbook.phases).filter((p) => labelPhaseName(p) === null), ...playbook.terminal, ...(playbook.ready !== null && typeof playbook.ready.approval === "object" ? [playbook.ready.approval.state] : [])];

/** The label names the playbook's `label:` phase keys name, for validation against the source (BB-248). */
export const playbookLabels = (playbook: Playbook): string[] => Object.keys(playbook.phases).flatMap((p) => { const name = labelPhaseName(p); return name === null ? [] : [name]; });

/**
 * The states GitHub produces itself rather than reading from a label: an open
 * or closed issue (`closed`, `closed (completed)`, `closed (not planned)`),
 * and a pull request's own states. They cannot be created or validated as
 * labels, so a GitHub issue playbook's label states are the rest.
 */
const derivedGithubState = (state: string): boolean => {
  const s = state.toLowerCase();
  return s === "open" || s === "draft" || s === "merged" || s === "closed" || s.startsWith("closed ");
};

/** The label states a GitHub issue playbook expects: its phases, terminal labels and approval state, less GitHub's derived states. */
export const githubStateLabels = (playbook: Playbook): string[] => playbookStates(playbook).filter((s) => !derivedGithubState(s));
