import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTIONS, COMPONENTS, type ComponentSpec } from "./core/catalog";
import { collectLoads, compile, dataKey, evaluate, formatDiagnostics, initialState, type LoadedData } from "./core";
import {
  AGENT_INSTRUCTIONS,
  AGENT_INSTRUCTIONS_TUFTE,
  AGENT_INSTRUCTIONS_TUFTE_WEB_OFF,
  AGENT_INSTRUCTIONS_WEB_OFF,
  CODE_WORK_INSTRUCTIONS,
  TUFTE_INSTRUCTIONS,
  TUFTE_SKILL_NOTE,
  TUFTE_SWAPS,
  UI_REFERENCE,
  UI_REFERENCE_MORE,
  WEB_LOOKUPS_OFF,
} from "./instructions";

describe("agent instructions", () => {
  it("keeps the opt-in /ui skill in sync with instructions.ts", () => {
    const skill = readFileSync(new URL("./skills/ui/SKILL.md", import.meta.url), "utf8");
    expect(skill).toMatch(/^---\nname: ui\ndescription: Use only when/);
    expect(skill).toContain(`${UI_REFERENCE}\n\n${UI_REFERENCE_MORE}\n\n${CODE_WORK_INSTRUCTIONS}\n\n${AGENT_INSTRUCTIONS}\n`);
    // The skill can't read the Tufte style setting: it carries the section behind the condition.
    expect(skill).toContain(`${AGENT_INSTRUCTIONS}\n\n${TUFTE_SKILL_NOTE}\n\n${TUFTE_INSTRUCTIONS}\n`);
    expect(skill).toContain("bb plugin config genui");
  });

  // Keep each section bounded (<= 4096 chars) and the combined reference
  // contributed in server.ts well within BB's 32768-character cap.
  it("fit BB's instruction caps", () => {
    expect(AGENT_INSTRUCTIONS.length).toBeLessThanOrEqual(4096);
    expect(AGENT_INSTRUCTIONS_WEB_OFF.length).toBeLessThanOrEqual(4096);
    expect(AGENT_INSTRUCTIONS_TUFTE.length).toBeLessThanOrEqual(4096);
    expect(AGENT_INSTRUCTIONS_TUFTE_WEB_OFF.length).toBeLessThanOrEqual(4096);
    // Paid on every session with Tufte style on: kept well under a cap.
    expect(TUFTE_INSTRUCTIONS.length).toBeLessThanOrEqual(2800);
    expect(CODE_WORK_INSTRUCTIONS.length).toBeLessThanOrEqual(4096);
    expect(UI_REFERENCE.length).toBeLessThanOrEqual(4096);
    expect(UI_REFERENCE_MORE.length).toBeLessThanOrEqual(4096);
    expect(`${UI_REFERENCE}\n\n${UI_REFERENCE_MORE}\n\n${CODE_WORK_INSTRUCTIONS}\n\n${TUFTE_INSTRUCTIONS}`.length).toBeLessThanOrEqual(32768);
  });

  // A replace that silently matches nothing would keep teaching Map while lookups are off.
  it("swap the Map example for the off note while web lookups are off", () => {
    expect(AGENT_INSTRUCTIONS_WEB_OFF).toContain(WEB_LOOKUPS_OFF);
    expect(AGENT_INSTRUCTIONS_WEB_OFF).not.toContain("Map(");
  });

  // A swap that silently matches nothing would leave a rule the Tufte section contradicts.
  it("swap each line the Tufte style section refines, in both web variants", () => {
    for (const [from, to] of TUFTE_SWAPS) {
      for (const [rules, tufte] of [
        [AGENT_INSTRUCTIONS, AGENT_INSTRUCTIONS_TUFTE],
        [AGENT_INSTRUCTIONS_WEB_OFF, AGENT_INSTRUCTIONS_TUFTE_WEB_OFF],
      ]) {
        expect(rules.split(from), from).toHaveLength(2);
        expect(tufte, from).not.toContain(from);
        expect(tufte, from).toContain(to);
      }
    }
  });

  // The Evidence group's signatures ride on the code-work section, which every session that gets the references also gets.
  // Tufte components are the exception: sessions with Tufte style off must not pay for them.
  it("list every component and action the parser accepts, except the Tufte components", () => {
    const reference = `${UI_REFERENCE}\n${UI_REFERENCE_MORE}\n${CODE_WORK_INSTRUCTIONS}`;
    const components = Object.entries(COMPONENTS) as [string, ComponentSpec][];
    for (const name of [...components.filter(([, spec]) => spec.tufte !== true).map(([name]) => name), ...Object.keys(ACTIONS)]) {
      expect(reference, name).toContain(`${name}(`);
    }
    // They are taught by the Tufte style section, which only sessions with it on get.
    for (const [name] of components.filter(([, spec]) => spec.tufte === true)) {
      expect(`${reference}\n${AGENT_INSTRUCTIONS}`, name).not.toContain(name);
      expect(TUFTE_INSTRUCTIONS, name).toContain(`${name}(`);
    }
    for (const param of ["trend", "vs", "notes"]) expect(TUFTE_INSTRUCTIONS, param).toContain(`${param}`);
  });

  it("carry examples that compile and render without errors", () => {
    const examples = [...`${AGENT_INSTRUCTIONS}\n${CODE_WORK_INSTRUCTIONS}\n${TUFTE_INSTRUCTIONS}`.matchAll(/```ui\n([\s\S]*?)\n```/g)].map((match) => match[1]);
    expect(examples.length).toBeGreaterThan(3);
    for (const example of examples) {
      const compiled = compile(example);
      expect(formatDiagnostics(compiled.diagnostics), example).toBe("");
      const program = compiled.program!;
      // Example paths are illustrative: each Load reads as an empty report.
      const data = new Map<string, LoadedData>(collectLoads(program).map((request) => [dataKey(request), { ok: true, value: [] }]));
      const { diagnostics } = evaluate(program, initialState(program, data), data);
      expect(diagnostics, example).toEqual([]);
    }
  });
});
