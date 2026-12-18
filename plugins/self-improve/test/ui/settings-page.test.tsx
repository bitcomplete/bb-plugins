// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { defaultConfig } from "../../src/config.js";
import { SettingsPage } from "../../src/ui/settings-page.js";
import type { SettingsView } from "../../server/settings.js";

afterEach(cleanup);
const view = (extra: Partial<SettingsView> = {}): SettingsView => ({ revision: "r1", config: defaultConfig(), defaults: defaultConfig(), scheduled: false, dairTokenSet: false, testCases: { cases: [], error: null }, ...extra });
function api(initial = view()) {
  let current = initial;
  const respond = (next: Partial<SettingsView>) => { current = { ...current, ...next, revision: `${current.revision}+` }; return current; };
  return {
    getSettings: vi.fn(async () => current),
    saveSettings: vi.fn(async ({ patch }: { patch: Record<string, unknown> }) => respond({ config: { ...current.config, ...patch } as SettingsView["config"] })),
    setScheduled: vi.fn(async ({ enabled }: { enabled: boolean }) => respond({ scheduled: enabled })),
    saveTestCases: vi.fn(async ({ cases }: { cases: SettingsView["testCases"]["cases"] }) => respond({ testCases: { cases: cases.map((c, i) => ({ ...c, group: c.group || `case-${i + 1}` })), error: null } })),
    setDairToken: vi.fn(async ({ token }: { token: string | null }) => respond({ dairTokenSet: !!token })),
    workerOptions: vi.fn(async () => ({ projects: [{ id: "p1", name: "Website" }, { id: "p2", name: "API" }], environments: [] })),
  };
}

it("saves one section with the revision it loaded, and only when something changed", async () => {
  const a = api(); render(<SettingsPage api={a} refreshKey={0}/>);
  const section = await screen.findByRole("region", { name: "Agent sessions" });
  const save = within(section).getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(within(section).getByLabelText(/How many run at once/), { target: { value: "5" } });
  fireEvent.change(within(section).getByLabelText(/Time limit per session/), { target: { value: "5" } });
  fireEvent.click(save);
  await waitFor(() => expect(a.saveSettings).toHaveBeenCalledWith({ expectedRevision: "r1", patch: { concurrency: 5, taskTimeoutMs: 300000 } }));
  expect(await within(section).findByText("Saved")).toBeTruthy();
});

it("shows a save that was refused, naming the problem", async () => {
  const a = api(); a.saveSettings.mockRejectedValueOnce(new Error("Invalid configuration at concurrency: Too big"));
  render(<SettingsPage api={a} refreshKey={0}/>);
  const section = await screen.findByRole("region", { name: "Agent sessions" });
  fireEvent.change(within(section).getByLabelText(/How many run at once/), { target: { value: "50" } });
  fireEvent.click(within(section).getByRole("button", { name: "Save" }));
  expect(await within(section).findByRole("alert")).toHaveProperty("textContent", "Invalid configuration at concurrency: Too big");
});

it("turns scheduling on straight away and limits improvements to chosen projects", async () => {
  const a = api(); render(<SettingsPage api={a} refreshKey={0}/>);
  fireEvent.click(await screen.findByLabelText("Run scheduled improvements"));
  await waitFor(() => expect(a.setScheduled).toHaveBeenCalledWith({ enabled: true }));
  const section = screen.getByRole("region", { name: "Improvements" });
  await waitFor(() => expect((within(section).getByLabelText("Only these projects") as HTMLInputElement).disabled).toBe(false));
  fireEvent.click(within(section).getByLabelText("Only these projects"));
  fireEvent.click(within(section).getByLabelText("API"));
  fireEvent.click(within(section).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(a.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ patch: { autoApply: true, scopeProjectIds: ["p1", "p2"] } })));
});

it("edits test cases as a table and imports them from JSON", async () => {
  const a = api(); render(<SettingsPage api={a} refreshKey={0}/>);
  const section = await screen.findByRole("region", { name: "Test cases" });
  fireEvent.click(within(section).getByRole("button", { name: "Add a case" }));
  fireEvent.change(within(section).getByLabelText("Case 1 input"), { target: { value: "Retry it" } });
  fireEvent.change(within(section).getByLabelText("Case 1 expected answer"), { target: { value: "Retried" } });
  fireEvent.click(within(section).getByRole("button", { name: "Import JSON" }));
  fireEvent.change(within(section).getByLabelText("Test cases as JSON"), { target: { value: '[{"input":"A","expected":"B","group":"g"},{"input":"C","expected":"D"}]' } });
  fireEvent.click(within(section).getByRole("button", { name: "Use these cases" }));
  expect((within(section).getByLabelText("Case 2 input") as HTMLTextAreaElement).value).toBe("C");
  fireEvent.click(within(section).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(a.saveTestCases).toHaveBeenCalledWith({ cases: [{ input: "A", expected: "B", group: "g" }, { input: "C", expected: "D", group: "" }] }));
});

it("never shows a saved DAIR token and validates JSON before saving", async () => {
  const a = api(view({ dairTokenSet: true })); render(<SettingsPage api={a} refreshKey={0}/>);
  fireEvent.click(await screen.findByText("Advanced"));
  expect(screen.getByText(/A token is saved/)).toBeTruthy();
  expect((screen.getByLabelText("DAIR token") as HTMLInputElement).value).toBe("");
  const json = screen.getByRole("region", { name: "Edit as JSON" });
  expect((within(json).getByLabelText("Settings as JSON") as HTMLTextAreaElement).value).toContain('\n  "concurrency": 3');
  fireEvent.change(within(json).getByLabelText("Settings as JSON"), { target: { value: "{" } });
  fireEvent.click(within(json).getByRole("button", { name: "Save" }));
  expect(await within(json).findByRole("alert")).toHaveProperty("textContent", "That isn't valid JSON.");
  expect(a.saveSettings).not.toHaveBeenCalled();
});
