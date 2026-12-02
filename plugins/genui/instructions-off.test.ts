import { describe, expect, it } from "vitest";
import { AGENT_INSTRUCTIONS, AGENT_INSTRUCTIONS_WEB_OFF, CODE_WORK_INSTRUCTIONS, UI_REFERENCE, UI_REFERENCE_MORE } from "./instructions";

// Sessions with Tufte style off pay for no Tufte component: they get, byte
// for byte, the text they got before those components existed. The files
// under __snapshots__/instructions-off were written from that text.
describe("instructions with Tufte style off", () => {
  it.each([
    ["UI_REFERENCE", UI_REFERENCE],
    ["UI_REFERENCE_MORE", UI_REFERENCE_MORE],
    ["CODE_WORK_INSTRUCTIONS", CODE_WORK_INSTRUCTIONS],
    ["AGENT_INSTRUCTIONS", AGENT_INSTRUCTIONS],
    ["AGENT_INSTRUCTIONS_WEB_OFF", AGENT_INSTRUCTIONS_WEB_OFF],
  ])("are unchanged: %s", async (name, text) => {
    await expect(text).toMatchFileSnapshot(`./__snapshots__/instructions-off/${name}.md`);
  });
});
