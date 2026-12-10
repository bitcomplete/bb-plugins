# Contributing

## Local checks

From this plugin's directory:

```sh
npm ci
npm run typecheck
npm test -- --configLoader native test/ui test/improvements.test.ts   # or any subset
bb plugin build
```

Tests use SQLite, the SDK's fake host, React Testing Library and deterministic model and network fixtures; none need credentials. `migrations.test.ts` checks the storage migrations against `migrations.snapshot.json`.

## Running your working copy

```sh
bb plugin remove self-improve                # if it's installed from Git; data and settings are kept
bb plugin install ./plugins/self-improve     # from the repository root
bb plugin dev ./plugins/self-improve         # rebuild and reload on every change
```

When removing a stage, a setting or a stored record kind, keep earlier data loading: migrations are append-only (`migrations.test.ts`), retired configuration keys go in `RETIRED_KEYS` in `src/config.ts`, and queued work for a removed stage is retired at startup (`retireUnknownJobs`).

For an end-to-end check, install the plugin into a BB instance with its own data directory and a dedicated worker environment, and leave scheduling off until you have run a stage by hand.

## Where things are

`server.ts` is the entry point. `server/wiring.ts` builds the services, background work and settings; `server/rpc.ts` holds the dashboard RPCs, `server/agents.ts` the agent tools and `agents.configure` hook, `server/dashboard.ts` the dashboard data and diagnostics, and `server/cli.ts` the CLI. Stages live in `src/runtime.ts` and `src/build.ts`; applied improvements in `src/improvements.ts`; usage tracking in `src/usage.ts` (over BB's reports, read by `src/native-usage.ts`). The dashboard is in `src/ui/`.

## What to test

- Source collection: cursors, session selection, deduplication and excluding Self improve's own threads.
- Usage: the concurrency limit, late or missing reports, shared sessions and currencies.
- Model and research inputs: schemas, redaction and treating fetched text as data.
- Applying improvements: only passing fixes apply, disabled ones never reach turns, and the worker project is excluded.
- Dashboard: loading, empty, error and stale-version states, keyboard use, narrow screens and both colour schemes. Run browsers headless and close them in `finally`.

Keep CLI examples in the docs in sync with `server/cli.ts`.
