import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { Store, MIGRATIONS } from "../src/store.js";
import { checkConfig, defaultConfig, parseConfig, type Config } from "../src/config.js";
import { NativeTaskRunner } from "../src/native-tasks.js";
import { Usage } from "../src/usage.js";
import { NativeMiner } from "../src/native-miner.js";
import { NativeChatManager } from "../src/native-chat.js";
import { nativeExecution } from "../src/native-execution.js";
import { Services, Deferred, STAGES } from "../src/services.js";
import { Runtime } from "../src/runtime.js";
import { syncWorkerPrivacy } from "../src/worker-privacy.js";
import { Exports, dataDirectory } from "../src/exports.js";
import { redact } from "../src/adapters/privacy.js";
import { createBuilder } from "../src/build.js";
import { recoverInterruptedEvaluations } from "../src/evaluation.js";
import { registerReactive } from "../src/reactive.js";
import { bindForkThread, forkByThread, listForks } from "../src/forks.js";
import { createResearch } from "./research.js";

type SavedSettings = { config?: string; enabled?: boolean; evaluationSuite?: string };
const SETTINGS_COPY = "settings-copy";
function rememberSettings(store: Store, values: SavedSettings): void {
  store.put(SETTINGS_COPY, "latest", { config: values.config ?? null, enabled: !!values.enabled, evaluationSuite: values.evaluationSuite ?? null });
}
/** After a reinstall BB's settings are back at their defaults; if the database has a copy, it is put back. */
// ponytail: the DAIR token is a secret and isn't copied, so it has to be entered again after a reinstall.
async function restoreSettings<T extends SavedSettings>(store: Store, settings: { experimental_set(v: Record<string, unknown>): Promise<unknown>; get(): Promise<T> }, values: T): Promise<T> {
  const saved = store.get<{ config: string | null; enabled: boolean; evaluationSuite: string | null }>(SETTINGS_COPY, "latest");
  let atDefaults = !values.enabled && !values.evaluationSuite;
  try { atDefaults &&= !values.config || JSON.stringify(JSON.parse(values.config)) === JSON.stringify(defaultConfig()); } catch { atDefaults = false; }
  const differs = saved && (saved.config !== (values.config ?? null) || saved.enabled !== !!values.enabled || saved.evaluationSuite !== (values.evaluationSuite ?? null));
  if (saved && atDefaults && differs) {
    await settings.experimental_set({ ...(saved.config ? { config: saved.config } : {}), enabled: saved.enabled, ...(saved.evaluationSuite ? { evaluationSuite: saved.evaluationSuite } : {}) });
    values = await settings.get();
  }
  rememberSettings(store, values);
  return values;
}

/** Builds the plugin's services and background work and wires them to BB. The returned context is shared by the RPC, agent and CLI modules. */
export async function createContext(bb: BbPluginApi) {
  const settings = bb.settings.define({
    enabled: { type: "boolean", label: "Run scheduled improvements", description: "Also on the Settings page in Self improve.", default: false },
    config: { type: "string", label: "Configuration (JSON)", description: "Easier to change on the Settings page in Self improve.", experimental_multiline: true, default: JSON.stringify(defaultConfig(), null, 2) },
    dairToken: { type: "string", secret: true, label: "DAIR OAuth access token" },
    evaluationSuite: { type: "string", secret: true, label: "Development test cases (JSON)", description: "Easier to edit as a table on the Settings page in Self improve." },
  });
  let values = await settings.get();
  const db = bb.storage.database(); bb.storage.migrate(db, MIGRATIONS); const store = new Store(db);
  // BB keeps a plugin's database when it is removed and reinstalled, but not its settings. A copy of the settings
  // lives in the database, so a reinstall picks up where it left off. The DAIR token is a secret and isn't copied.
  values = await restoreSettings(store, settings, values);
  recoverInterruptedEvaluations(store);
  let config = defaultConfig(), configurationError: string | null = null;
  const applyConfig = () => {
    try { config = parseConfig(values.config); configurationError = null; }
    catch (error) { config = defaultConfig(); configurationError = error instanceof Error ? error.message : "Invalid configuration"; }
  };
  applyConfig();
  const privacy = () => ({ clientNames: config.redactedNames, secrets: [values.dairToken ?? ""].filter(Boolean), maxCharacters: 100000 });
  const clean = (text: string) => redact(text, privacy());
  let privacyGeneration = syncWorkerPrivacy(store, privacy());
  const execution = () => {
    if (configurationError) throw new Deferred("repair-configuration");
    try { return nativeExecution({ providerId: config.providerId, model: config.model,
      projectId: config.projectId, environmentId: config.environmentId,
      permissionMode: config.permissionMode, reasoningLevel: config.reasoningLevel, serviceTier: config.serviceTier }); }
    catch { throw new Deferred("configure-bb-provider-model-project-environment"); }
  };

  // Every agent task and editing chat is measured from BB's usage reports. The only limit is how many tasks run at once.
  let chats: NativeChatManager;
  const usage = new Usage({ store, sdk: bb.sdk, maxConcurrent: () => config.concurrency, chats: () => chats.conversations() });
  const nativeTasks = new NativeTaskRunner({ store, sdk: bb.sdk, currentPrivacyGeneration: () => privacyGeneration, hooks: usage.hooks() });
  chats = new NativeChatManager({ store, sdk: bb.sdk, execution, privacy,
    privacyGeneration: () => privacyGeneration, hooks: { beforeDispatch: async () => {} } });

  // Fork threads are Self improve's too: never searched for problems, and their messages are always allowed through.
  const owns = (id: string) => nativeTasks.owns(id) || chats.owns(id) || forkByThread(store, id) !== null;
  let miner: NativeMiner | null = null;
  const getMiner = () => miner ??= new NativeMiner({ store, runner: nativeTasks, execution, privacy,
    privacyGeneration: () => privacyGeneration, owns, timeoutMs: config.taskTimeoutMs });
  const stop = new AbortController();
  bb.onDispose(() => stop.abort());
  const exporter = new Exports(store, dataDirectory(store), usage);
  let exportError: string | null = null;
  const changed = () => {
    bb.realtime.publish("self-improve:changed", {});
    void exporter.flush().then(() => { exportError = null; }, () => { exportError = "Couldn't write the report files in the plugin's data folder; the dashboard is unaffected"; });
  };
  // The running BB version, to tell when a built-in plugin may have changed since it was forked.
  let bbVersion: { version: string; commit: string | null } | null = null;
  void Promise.resolve().then(() => bb.sdk.system.version()).then(v => { bbVersion = { version: v.currentVersion, commit: v.currentCommit ?? null }; }, () => {});
  const research = createResearch({ store, config: () => config, token: () => values.dairToken, signal: stop.signal });

  const runtime = new Runtime({ bb, store, config: () => config, privacy, runner: nativeTasks, execution, privacyGeneration: () => privacyGeneration, workers: getMiner,
    dair: research.dair, weeklyIssue: research.weeklyIssue,
    build: createBuilder({ store, config: () => config, runner: nativeTasks, execution, privacyGeneration: () => privacyGeneration, suite: () => values.evaluationSuite, privacy }),
  });
  const services = new Services(bb, store, runtime.handlers, async () => values.enabled && configurationError === null, changed);
  // Work queued by an earlier version for something this version no longer does is retired, not left waiting forever.
  store.retireUnknownJobs(STAGES);
  services.register();
  // Reactive hints coalesce separately from the 15-minute sweep, including after that sweep completed.
  registerReactive({ bb, store, config: () => config, enabled: () => values.enabled && configurationError === null, privacy, redact: clean, owns,
    enqueue: () => { if (values.enabled) services.enqueue("miner", `reactive:${Math.floor(Date.now() / 30000)}`); } });

  let reconciliation: Promise<void> | null = null;
  const reconcile = () => {
    if (reconciliation) return reconciliation;
    reconciliation = (async () => {
      await nativeTasks.reconcileCleanup();
      await chats.reconcile();
      await chats.reconcileUsage({ maxChats: 100, signal: stop.signal });
      await usage.reconcileUsage({ maxTasks: 100, signal: stop.signal });
      store.remove("native-execution-health", "latest");
    })().catch(() => {
      store.put("native-execution-health", "latest", { atMs: Date.now(), issue: "native-reconciliation-pending" });
    }).finally(() => { reconciliation = null; if (!stop.signal.aborted) changed(); });
    return reconciliation;
  };
  bb.background.schedule("native-execution-reconciliation", "*/1 * * * *", async () => { await reconcile(); });
  void reconcile();
  /** After execution or privacy settings change: new privacy generation, fresh workers, and recheck of admitted threads. */
  const refreshExecution = () => {
    privacyGeneration = syncWorkerPrivacy(store, privacy()); miner = null;
    changed(); void reconcile(); void bb.experimental_hooks.recheck("message.dispatch");
  };
  settings.onChange(next => {
    values = next; rememberSettings(store, next); applyConfig(); research.reset();
    refreshExecution();
  });
  bb.onDispose(async () => {
    await nativeTasks.dispose(); await chats.dispose();
    if (reconciliation) await reconciliation;
    await exporter.flush();
  });
  bb.experimental_hooks.on("message.dispatch", async context => {
    if (context.thread.originPluginId !== "self-improve" && !owns(context.thread.id)) return { action: "proceed" };
    if (forkByThread(store, context.thread.id)) return { action: "proceed" };
    // A fork thread's first message arrives before its spawn returns; it is matched by the fork ID in its metadata.
    if (context.thread.originPluginId === "self-improve" && !nativeTasks.owns(context.thread.id) && !chats.owns(context.thread.id)) {
      const metadata = await bb.sdk.threads.getPluginMetadata({ threadId: context.thread.id }).catch(() => null) as { selfImproveForkId?: unknown } | null;
      const fork = listForks(store).find(f => f.id === metadata?.selfImproveForkId && f.threadId === null);
      if (fork) { bindForkThread(store, fork.id, context.thread.id); return { action: "proceed" }; }
    }
    try {
      if (configurationError) return { action: "reject", message: configurationError };
      const task = await nativeTasks.admit(context.thread, {
        originPluginId: context.originPluginId, attempt: context.attempt,
        inputText: context.input.text, requestedExecution: context.requestedExecution,
      });
      if (task) return task.active ? { action: "proceed" } : { action: "reject", message: "Self improve task is inactive" };
      const chat = await chats.admit(context.thread, context);
      return chat?.active ? { action: "proceed" } : { action: "reject", message: "This Self improve chat has ended; open a new one from the dashboard" };
    } catch { return { action: "reject", message: "Self improve execution is unavailable or its settings changed" }; }
  });

  let configurationWrite: Promise<unknown> = Promise.resolve();
  /**
   * Writes the configuration setting, one write at a time. A partial patch is merged into the saved configuration;
   * a function receives the saved configuration and its raw text and returns the complete next value.
   * The result is validated once; an invalid value is refused with the failing field path.
   */
  const updateConfig = (patch: Partial<Config> | ((current: Config, raw: string) => unknown | Promise<unknown>)): Promise<Config> => {
    const next = configurationWrite.catch(() => {}).then(async () => {
      // A broken saved configuration is replaced rather than blocking its own repair.
      const raw = (await settings.get()).config; let current: Config; try { current = parseConfig(raw); } catch { current = defaultConfig(); }
      const value = checkConfig(typeof patch === "function" ? await patch(current, raw) : { ...current, ...patch });
      // Pretty-printed, so the JSON in BB's plugin settings stays readable.
      await settings.experimental_set({ config: JSON.stringify(value, null, 2) });
      values = await settings.get(); applyConfig();
      return value;
    });
    configurationWrite = next; return next;
  };

  /** Writes other settings (scheduling, test cases, the DAIR token) and reloads them before returning. */
  const setSettings = async (next: Parameters<typeof settings.experimental_set>[0]) => { await settings.experimental_set(next); values = await settings.get(); applyConfig(); };

  return {
    bb, store, settings, usage, nativeTasks, chats, services, research,
    get config() { return config; }, get values() { return values; }, get bbVersion() { return bbVersion; },
    get configurationError() { return configurationError; }, get exportError() { return exportError; },
    signal: stop.signal, privacy, clean, owns, changed, refreshExecution, updateConfig, setSettings,
  };
}
export type Context = Awaited<ReturnType<typeof createContext>>;
