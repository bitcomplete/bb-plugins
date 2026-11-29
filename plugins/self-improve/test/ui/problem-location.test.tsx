// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProblemLocationSection } from "../../src/ui/problem-location.js";
import type { DashboardApi } from "../../src/ui/types.js";
import { problem } from "../domain/fixtures.js";

afterEach(cleanup);
it("offers a report and an issue link when the cause is in a plugin", async () => {
  const problemReport = vi.fn(async () => ({ title: "Watch never fires", body: "## What happens\n- Watch never fires", issueUrl: "https://github.com/org/repo/issues/new?title=x" }));
  render(<ProblemLocationSection api={{ problemReport } as unknown as DashboardApi} problem={{ ...problem(), location: { kind: "plugin", name: "github-watcher" } }}/>);
  expect(screen.getByText("A plugin: github-watcher")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Draft a report to send" }));
  expect(await screen.findByText(/Watch never fires/, { selector: "pre" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open an issue" }).getAttribute("href")).toBe("https://github.com/org/repo/issues/new?title=x");
  expect(problemReport).toHaveBeenCalledWith({ problemId: "p-a" });
});
it("shows the location without a report when the agent's own behaviour is the cause", () => {
  render(<ProblemLocationSection api={{ problemReport: vi.fn() } as unknown as DashboardApi} problem={{ ...problem(), location: { kind: "agent", name: null } }}/>);
  expect(screen.getByText("How the agent worked")).toBeTruthy(); expect(screen.queryByRole("button", { name: "Draft a report to send" })).toBeNull();
});
it("offers Fork and fix for a built-in plugin and starts it", async () => {
  const problemReport = vi.fn(async () => ({ title: "t", body: "b", issueUrl: null, builtin: { id: "bb--drafts", name: "drafts" } }));
  const forkPlugin = vi.fn(async () => ({ forkId: "f", threadId: "thr" }));
  render(<ProblemLocationSection api={{ problemReport, forkPlugin } as unknown as DashboardApi} problem={{ ...problem(), location: { kind: "plugin", name: "bb--drafts" } }}/>);
  fireEvent.click(await screen.findByRole("button", { name: "Fork and fix" }));
  expect(forkPlugin).toHaveBeenCalledWith({ problemId: "p-a" });
  expect(screen.getByText(/\(built into BB\)/)).toBeTruthy();
});
it("shows a passing fork with the choice between a pull request upstream and keeping it", async () => {
  const chooseForkOutcome = vi.fn(async () => ({})), onOpenThread = vi.fn();
  const fork = { id: "f", problemId: "p-a", plugin: { id: "bb--drafts", name: "drafts" }, bbVersion: "0.50.1", bbCommit: null, path: "forks/drafts", absolutePath: "/w/forks/drafts", threadId: "thr", state: "passed" as const,
    attempts: [{ atMs: 1, outcome: "passed" as const, summary: "Kept drafts on reload", checks: "npm test: 12 passed", diffStat: "1 file changed", commit: null }], choice: null, createdAtMs: 1, updatedAtMs: 1,
    commands: { use: ["bb plugin remove bb--drafts", "bb plugin install /w/forks/drafts"], switchBack: ["bb plugin remove bb--drafts", "bb plugin install builtin:drafts"], note: "n" }, builtinChanged: true };
  const problemReport = vi.fn(async () => ({ title: "t", body: "b", issueUrl: null, builtin: { id: "bb--drafts", name: "drafts" } }));
  const view = render(<ProblemLocationSection api={{ problemReport, chooseForkOutcome } as unknown as DashboardApi} problem={{ ...problem(), location: { kind: "plugin", name: "bb--drafts" } }} forks={[fork]} onOpenThread={onOpenThread}/>);
  expect(screen.getByText("Kept drafts on reload")).toBeTruthy();
  expect(screen.getByText(/BB has updated since this fork was taken/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open the fork's thread" })); expect(onOpenThread).toHaveBeenCalledWith("thr");
  fireEvent.click(screen.getByRole("button", { name: "Prepare a pull request upstream" }));
  expect(chooseForkOutcome).toHaveBeenCalledWith({ forkId: "f", choice: "upstream-pr" });
  view.rerender(<ProblemLocationSection api={{ problemReport, chooseForkOutcome } as unknown as DashboardApi} problem={{ ...problem(), location: { kind: "plugin", name: "bb--drafts" } }} forks={[{ ...fork, choice: "keep" }]}/>);
  expect(screen.getByText(/bb plugin install \/w\/forks\/drafts/)).toBeTruthy();
  expect(screen.getByText(/bb plugin install builtin:drafts/)).toBeTruthy();
});
