import { expect, it } from "vitest";
import { IMPACT_KINDS, IMPACT_LABELS, NATIVE_MINER_INSTRUCTION } from "../src/miner-instructions.js";

it("asks for problems in the owner's terms, with worked examples", () => {
  for (const part of ["title", "impact.kind", "impact.detail", "Examples of good entries", "written badly", "Not failures"]) expect(NATIVE_MINER_INSTRUCTION).toContain(part);
  for (const kind of IMPACT_KINDS) { expect(NATIVE_MINER_INSTRUCTION).toContain(kind); expect(IMPACT_LABELS[kind]).toBeTruthy(); }
});

it("gives example entries that match the answer format", () => {
  const examples = NATIVE_MINER_INSTRUCTION.split("\n").filter(line => line.startsWith("{\"title\"")).map(line => JSON.parse(line));
  expect(examples.length).toBeGreaterThanOrEqual(5);
  for (const example of examples.slice(0, -1)) {
    expect(IMPACT_KINDS).toContain(example.impact.kind);
    expect(example.title.length).toBeLessThan(90);
    expect(example.symptom).toBeTruthy(); expect(example.rootCauseHypothesis).toBeTruthy();
  }
});

it("keeps stock assistant phrasing out of the examples", () => {
  const examples = NATIVE_MINER_INSTRUCTION.slice(NATIVE_MINER_INSTRUCTION.indexOf("Examples of good entries"), NATIVE_MINER_INSTRUCTION.indexOf("The same problem written badly"));
  for (const phrase of ["ensure", "leverage", "robust", "seamless", "crucial", "delve", "\u2014"]) expect(examples).not.toContain(phrase);
});
